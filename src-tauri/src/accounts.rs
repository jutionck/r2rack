//! Account CRUD. Metadata in SQLite, Secret Access Key in the OS keychain.

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use aws_sdk_s3::Client;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::error::{AppError, AppResult};
use crate::r2_client::{self, ClientCache};
use crate::secrets;

pub struct AppState {
    pub db: Mutex<Connection>,
    pub clients: ClientCache,
    pub usage: crate::usage::UsageCache,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub name: String,
    pub account_id: String,
    pub access_key_id: String,
    pub color: String,
    /// Manually entered bucket names (fallback for bucket-scoped tokens).
    pub buckets: Vec<String>,
    /// An analytics token is stored in the keychain (usage dashboard).
    pub has_analytics: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Form payload. Deliberately no `Debug` derive so the secret can't end up in logs.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInput {
    pub name: String,
    pub account_id: String,
    pub access_key_id: String,
    /// Required on create; on update `None`/empty keeps the stored secret.
    pub secret_access_key: Option<String>,
    pub color: String,
    #[serde(default)]
    pub buckets: Vec<String>,
    /// Optional Cloudflare API token for usage analytics; empty keeps the stored one.
    #[serde(default)]
    pub analytics_token: Option<String>,
    /// Remove the stored analytics token.
    #[serde(default)]
    pub clear_analytics: bool,
}

enum AnalyticsChange {
    Keep,
    Set(String),
    Clear,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub ok: bool,
    /// "all" = token can list every bucket; "scoped" = only the manually entered buckets.
    pub mode: Option<&'static str>,
    pub buckets: Vec<String>,
    pub message: String,
}

// ---------- validation ----------

struct Clean {
    name: String,
    account_id: String,
    access_key_id: String,
    secret: Option<String>,
    color: String,
    buckets: Vec<String>,
    analytics: AnalyticsChange,
}

fn is_hex(s: &str) -> bool {
    s.chars().all(|c| c.is_ascii_hexdigit())
}

fn valid_bucket(b: &str) -> bool {
    (3..=63).contains(&b.len())
        && b.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !b.starts_with('-')
        && !b.ends_with('-')
}

fn clean(input: AccountInput) -> AppResult<Clean> {
    let name = input.name.trim().to_string();
    let account_id = input.account_id.trim().to_ascii_lowercase();
    let access_key_id = input.access_key_id.trim().to_string();
    let secret = input
        .secret_access_key
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let color = input.color.trim().to_string();

    if name.is_empty() || name.chars().count() > 64 {
        return Err(AppError::Invalid("Account name is required, up to 64 characters".into()));
    }
    if account_id.len() != 32 || !is_hex(&account_id) {
        return Err(AppError::Invalid(
            "Account ID must be 32 hex characters, see the Cloudflare dashboard under R2".into(),
        ));
    }
    if access_key_id.is_empty() || access_key_id.len() > 128 {
        return Err(AppError::Invalid("Access Key ID is required".into()));
    }
    if !(color.len() == 7 && color.starts_with('#') && is_hex(&color[1..])) {
        return Err(AppError::Invalid("Invalid color".into()));
    }

    let mut buckets: Vec<String> = Vec::new();
    for b in input.buckets {
        let b = b.trim().to_ascii_lowercase();
        if b.is_empty() || buckets.contains(&b) {
            continue;
        }
        if !valid_bucket(&b) {
            return Err(AppError::Invalid(format!("Invalid bucket name: {b}")));
        }
        buckets.push(b);
    }

    let analytics = match input.analytics_token.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => AnalyticsChange::Set(crate::usage::clean_token(t)?),
        None if input.clear_analytics => AnalyticsChange::Clear,
        None => AnalyticsChange::Keep,
    };

    Ok(Clean { name, account_id, access_key_id, secret, color, buckets, analytics })
}

// ---------- storage (pure, testable) ----------

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn from_row(r: &Row) -> rusqlite::Result<Account> {
    let buckets: String = r.get("buckets")?;
    Ok(Account {
        id: r.get("id")?,
        name: r.get("name")?,
        account_id: r.get("account_id")?,
        access_key_id: r.get("access_key_id")?,
        color: r.get("color")?,
        buckets: serde_json::from_str(&buckets).unwrap_or_default(),
        has_analytics: r.get::<_, i64>("has_analytics")? != 0,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
    })
}

pub fn db_list(conn: &Connection) -> AppResult<Vec<Account>> {
    let mut stmt = conn.prepare("SELECT * FROM accounts ORDER BY created_at, name")?;
    let rows = stmt.query_map([], from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn db_get(conn: &Connection, id: &str) -> AppResult<Account> {
    conn.query_row("SELECT * FROM accounts WHERE id = ?1", [id], from_row)
        .optional()?
        .ok_or(AppError::NotFound)
}

fn db_insert(conn: &Connection, id: &str, c: &Clean) -> AppResult<()> {
    let t = now();
    conn.execute(
        "INSERT INTO accounts (id, name, account_id, access_key_id, color, buckets, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![
            id,
            c.name,
            c.account_id,
            c.access_key_id,
            c.color,
            serde_json::to_string(&c.buckets).unwrap(),
            t
        ],
    )?;
    Ok(())
}

fn db_update(conn: &Connection, id: &str, c: &Clean) -> AppResult<()> {
    let n = conn.execute(
        "UPDATE accounts SET name = ?2, account_id = ?3, access_key_id = ?4, color = ?5,
         buckets = ?6, updated_at = ?7 WHERE id = ?1",
        params![
            id,
            c.name,
            c.account_id,
            c.access_key_id,
            c.color,
            serde_json::to_string(&c.buckets).unwrap(),
            now()
        ],
    )?;
    if n == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

fn db_set_analytics(conn: &Connection, id: &str, on: bool) -> AppResult<()> {
    conn.execute("UPDATE accounts SET has_analytics = ?2 WHERE id = ?1", params![id, on as i64])?;
    Ok(())
}

/// Store or remove the analytics token after the account row exists.
fn apply_analytics(conn: &Connection, id: &str, change: &AnalyticsChange) -> AppResult<()> {
    match change {
        AnalyticsChange::Keep => Ok(()),
        AnalyticsChange::Set(token) => {
            secrets::set(&secrets::analytics_key(id), token)?;
            db_set_analytics(conn, id, true)
        }
        AnalyticsChange::Clear => {
            secrets::delete(&secrets::analytics_key(id))?;
            db_set_analytics(conn, id, false)
        }
    }
}

/// A new analytics token must work before it is saved.
async fn check_analytics(c: &Clean) -> AppResult<()> {
    if let AnalyticsChange::Set(token) = &c.analytics {
        crate::usage::fetch(&c.account_id, token)
            .await
            .map_err(|e| AppError::Invalid(format!("Analytics token: {e}")))?;
    }
    Ok(())
}

fn db_delete(conn: &Connection, id: &str) -> AppResult<()> {
    if conn.execute("DELETE FROM accounts WHERE id = ?1", [id])? == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

// ---------- connection test ----------

async fn run_test(client: &Client, manual_buckets: &[String]) -> TestResult {
    match client.list_buckets().send().await {
        Ok(out) => {
            let buckets: Vec<String> = out
                .buckets()
                .iter()
                .filter_map(|b| b.name().map(str::to_string))
                .collect();
            TestResult {
                ok: true,
                mode: Some("all"),
                message: format!("Connected, {} found", crate::error::count(buckets.len() as u64, "bucket")),
                buckets,
            }
        }
        Err(e) => {
            let f = r2_client::classify(&e);
            if !f.is_access_denied() {
                return TestResult { ok: false, mode: None, buckets: vec![], message: f.message };
            }
            if manual_buckets.is_empty() {
                return TestResult {
                    ok: false,
                    mode: None,
                    buckets: vec![],
                    message: "Credentials are valid, but this token can't list buckets \
                              (bucket-scoped token). Use an \"Admin Read\" or \"Admin Read & Write\" token, \
                              or enter the bucket names manually."
                        .into(),
                };
            }
            // Bucket-scoped token: verify each manually entered bucket instead.
            let mut failures = Vec::new();
            for b in manual_buckets {
                if let Err(e) = client.list_objects_v2().bucket(b).max_keys(1).send().await {
                    failures.push(format!("{b}: {}", r2_client::classify(&e).message));
                }
            }
            if failures.is_empty() {
                TestResult {
                    ok: true,
                    mode: Some("scoped"),
                    buckets: manual_buckets.to_vec(),
                    message: format!(
                        "Connected with a bucket-scoped token, {} accessible",
                        crate::error::count(manual_buckets.len() as u64, "bucket")
                    ),
                }
            } else {
                TestResult { ok: false, mode: None, buckets: vec![], message: failures.join("\n") }
            }
        }
    }
}

// ---------- commands ----------

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn list_accounts(state: State<'_, AppState>) -> AppResult<Vec<Account>> {
    db_list(&state.db.lock().unwrap())
}

#[tauri::command]
pub async fn create_account(app: AppHandle, input: AccountInput) -> AppResult<Account> {
    let c = clean(input)?;
    check_analytics(&c).await?;
    blocking(move || {
        let secret = c
            .secret
            .as_deref()
            .ok_or_else(|| AppError::Invalid("Secret Access Key is required".into()))?;
        let id = uuid::Uuid::new_v4().to_string();
        secrets::set(&id, secret)?;
        let state = app.state::<AppState>();
        let conn = state.db.lock().unwrap();
        if let Err(e) = db_insert(&conn, &id, &c) {
            let _ = secrets::delete(&id);
            return Err(e);
        }
        if let Err(e) = apply_analytics(&conn, &id, &c.analytics) {
            // The account itself is saved; report the token problem.
            return Err(AppError::Other(format!("The account was saved, but the analytics token wasn't: {e}")));
        }
        db_get(&conn, &id)
    })
    .await
}

#[tauri::command]
pub async fn update_account(app: AppHandle, id: String, input: AccountInput) -> AppResult<Account> {
    let c = clean(input)?;
    check_analytics(&c).await?;
    blocking(move || {
        let state = app.state::<AppState>();
        db_get(&state.db.lock().unwrap(), &id)?; // ensure it exists before touching keychain
        if let Some(secret) = &c.secret {
            secrets::set(&id, secret)?;
        }
        let conn = state.db.lock().unwrap();
        db_update(&conn, &id, &c)?;
        apply_analytics(&conn, &id, &c.analytics)?;
        state.clients.invalidate(&id);
        state.usage.forget(&id);
        db_get(&conn, &id)
    })
    .await
}

#[tauri::command]
pub async fn delete_account(app: AppHandle, id: String) -> AppResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        db_delete(&state.db.lock().unwrap(), &id)?;
        state.clients.invalidate(&id);
        state.usage.forget(&id);
        secrets::delete(&secrets::analytics_key(&id))?;
        secrets::delete(&id)
    })
    .await
}

/// Test credentials from the add/edit form (not yet saved). When editing and the
/// secret field is left blank, `id` is used to read the stored secret.
#[tauri::command]
pub async fn test_connection(
    id: Option<String>,
    input: AccountInput,
) -> AppResult<TestResult> {
    let c = clean(input)?;
    let secret = match (c.secret.clone(), id) {
        (Some(s), _) => s,
        (None, Some(id)) => blocking(move || secrets::get(&id)).await?,
        (None, None) => return Err(AppError::Invalid("Secret Access Key is required".into())),
    };
    let client = r2_client::build(&c.account_id, &c.access_key_id, &secret);
    Ok(run_test(&client, &c.buckets).await)
}

/// Load a saved account together with its (cached) S3 client.
pub(crate) async fn account_client(app: AppHandle, id: String) -> AppResult<(Account, Client)> {
    blocking(move || load_client(&app.state::<AppState>(), &id)).await
}

/// Blocking: reads SQLite and, on a client-cache miss, the keychain. Shared by the
/// Tauri commands and the MCP server.
pub(crate) fn load_client(state: &AppState, id: &str) -> AppResult<(Account, Client)> {
    let acc = db_get(&state.db.lock().unwrap(), id)?;
    // The keychain is slow and may prompt; only read it when no client is cached.
    if let Some(client) = state.clients.get(&acc.id) {
        return Ok((acc, client));
    }
    let secret = secrets::get(&acc.id)?;
    let client = state
        .clients
        .get_or_insert(&acc.id, || r2_client::build(&acc.account_id, &acc.access_key_id, &secret));
    Ok((acc, client))
}

/// Test a saved account (uses the cached client).
#[tauri::command]
pub async fn test_account(app: AppHandle, id: String) -> AppResult<TestResult> {
    let (acc, client) = account_client(app, id).await?;
    Ok(run_test(&client, &acc.buckets).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(secret: Option<&str>) -> AccountInput {
        AccountInput {
            name: "  Main Account ".into(),
            account_id: "0123456789ABCDEF0123456789abcdef".into(),
            access_key_id: "AKID".into(),
            secret_access_key: secret.map(Into::into),
            color: "#f6821f".into(),
            buckets: vec!["media".into(), " Media ".into(), "".into(), "backup-01".into()],
            analytics_token: None,
            clear_analytics: false,
        }
    }

    #[test]
    fn clean_normalizes() {
        let c = clean(input(Some(" s3cr3t "))).unwrap();
        assert_eq!(c.name, "Main Account");
        assert_eq!(c.account_id, "0123456789abcdef0123456789abcdef");
        assert_eq!(c.secret.as_deref(), Some("s3cr3t"));
        assert_eq!(c.buckets, vec!["media", "backup-01"]);
        assert!(clean(input(Some(""))).unwrap().secret.is_none());
    }

    #[test]
    fn clean_rejects_bad_input() {
        let mut i = input(None);
        i.account_id = "abc".into();
        assert!(clean(i).is_err());
        let mut i = input(None);
        i.buckets = vec!["Bad_Bucket!".into()];
        assert!(clean(i).is_err());
        let mut i = input(None);
        i.color = "red".into();
        assert!(clean(i).is_err());
    }

    #[test]
    fn crud_roundtrip_without_secret_column() {
        let conn = crate::db::open_in_memory();
        let c = clean(input(Some("topsecret"))).unwrap();
        db_insert(&conn, "a1", &c).unwrap();
        let acc = db_get(&conn, "a1").unwrap();
        assert_eq!(acc.buckets, vec!["media", "backup-01"]);

        let mut c2 = clean(input(None)).unwrap();
        c2.name = "Renamed".into();
        db_update(&conn, "a1", &c2).unwrap();
        assert_eq!(db_list(&conn).unwrap()[0].name, "Renamed");

        // The secret must never be persisted in SQLite.
        let dump: String = conn
            .query_row("SELECT group_concat(name || account_id || access_key_id || buckets) FROM accounts", [], |r| r.get(0))
            .unwrap();
        assert!(!dump.contains("topsecret"));

        assert!(!acc.has_analytics);
        db_set_analytics(&conn, "a1", true).unwrap();
        assert!(db_get(&conn, "a1").unwrap().has_analytics);

        db_delete(&conn, "a1").unwrap();
        assert!(matches!(db_get(&conn, "a1"), Err(AppError::NotFound)));
        assert!(matches!(db_delete(&conn, "a1"), Err(AppError::NotFound)));
    }
}
