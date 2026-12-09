//! Storage and operation counts per account from the Cloudflare GraphQL Analytics API.
//!
//! This needs a separate Cloudflare API token with "Account Analytics: Read". It is
//! optional, kept in the OS keychain next to the R2 secret, and never written to SQLite.
//! Analytics queries are not R2 operations, so they don't count against R2 billing; they
//! are still cached for a while to stay well inside the API rate limit.

use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Manager};

use crate::accounts::{self, AppState};
use crate::error::{AppError, AppResult};
use crate::secrets;
use crate::time;

const ENDPOINT: &str = "https://api.cloudflare.com/client/v4/graphql";
const CACHE_FOR: Duration = Duration::from_secs(10 * 60);
/// Storage is sampled periodically; the newest sample in this window is used.
const STORAGE_WINDOW_MS: i64 = 2 * 24 * 3600 * 1000;

const QUERY: &str = r#"query Usage($account: string!, $storageStart: Time!, $monthStart: Time!, $now: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      storage: r2StorageAdaptiveGroups(
        limit: 10000
        filter: { datetime_geq: $storageStart, datetime_leq: $now }
        orderBy: [datetime_DESC]
      ) {
        max { objectCount payloadSize metadataSize }
        dimensions { datetime bucketName }
      }
      operations: r2OperationsAdaptiveGroups(
        limit: 10000
        filter: { datetime_geq: $monthStart, datetime_leq: $now }
      ) {
        sum { requests }
        dimensions { actionType }
      }
    }
  }
}"#;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BucketUsage {
    pub name: String,
    pub bytes: u64,
    pub objects: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    /// Sum over buckets of the latest stored size (payload + metadata).
    pub bytes: u64,
    pub objects: u64,
    /// Largest first.
    pub buckets: Vec<BucketUsage>,
    /// Operations since the start of the month (UTC).
    pub class_a: u64,
    pub class_b: u64,
    pub free_ops: u64,
    /// Start of the billing month, RFC 3339.
    pub month_start: String,
    /// Newest storage sample, RFC 3339; `None` when Cloudflare has no data yet.
    pub storage_at: Option<String>,
    pub fetched_at: i64,
}

/// Cached results and tokens. Tokens are kept in memory so the keychain isn't read
/// on every refresh, same as the S3 client cache.
#[derive(Default)]
pub struct UsageCache {
    results: Mutex<HashMap<String, (Instant, Usage)>>,
    tokens: Mutex<HashMap<String, String>>,
}

impl UsageCache {
    pub fn forget(&self, id: &str) {
        self.results.lock().unwrap().remove(id);
        self.tokens.lock().unwrap().remove(id);
    }
}

// ---------- response parsing (pure, testable) ----------

#[derive(Deserialize)]
struct Response {
    data: Option<Data>,
    #[serde(default)]
    errors: Option<Vec<GqlError>>,
}

#[derive(Deserialize)]
struct GqlError {
    message: String,
}

#[derive(Deserialize)]
struct Data {
    viewer: Viewer,
}

#[derive(Deserialize)]
struct Viewer {
    accounts: Vec<AccountData>,
}

#[derive(Deserialize)]
struct AccountData {
    #[serde(default)]
    storage: Vec<StorageGroup>,
    #[serde(default)]
    operations: Vec<OpsGroup>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StorageGroup {
    max: StorageMax,
    dimensions: StorageDims,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StorageMax {
    #[serde(default)]
    object_count: u64,
    #[serde(default)]
    payload_size: u64,
    #[serde(default)]
    metadata_size: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StorageDims {
    datetime: String,
    bucket_name: String,
}

#[derive(Deserialize)]
struct OpsGroup {
    sum: OpsSum,
    dimensions: OpsDims,
}

#[derive(Deserialize)]
struct OpsSum {
    #[serde(default)]
    requests: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDims {
    action_type: String,
}

#[derive(Debug, PartialEq)]
enum OpClass {
    A,
    B,
    Free,
}

/// R2 pricing classes: https://developers.cloudflare.com/r2/pricing/
fn classify(action: &str) -> OpClass {
    const FREE: &[&str] = &["DeleteObject", "DeleteObjects", "DeleteBucket", "AbortMultipartUpload"];
    const B: &[&str] = &["HeadBucket", "HeadObject", "GetObject", "UsageSummary"];
    if FREE.contains(&action) {
        OpClass::Free
    } else if B.contains(&action) || action.starts_with("Get") || action.starts_with("Head") {
        OpClass::B
    } else {
        // List*, Put*, Copy*, multipart create/upload/complete, lifecycle transitions.
        // Anything unknown counts as Class A so the meter never under-reports.
        OpClass::A
    }
}

fn friendly_error(message: &str) -> String {
    let m = message.to_ascii_lowercase();
    if m.contains("not authorized") || m.contains("authentication") || m.contains("permission") {
        "The analytics token was rejected. It needs the Account Analytics Read permission for this account".into()
    } else {
        format!("Cloudflare analytics: {message}")
    }
}

fn parse(body: &str, month_start: String, fetched_at: i64) -> AppResult<Usage> {
    let resp: Response = serde_json::from_str(body)
        .map_err(|_| AppError::Other("Cloudflare analytics sent a response r2rack can't read".into()))?;
    if let Some(e) = resp.errors.as_ref().and_then(|e| e.first()) {
        return Err(AppError::Other(friendly_error(&e.message)));
    }
    let account = resp
        .data
        .and_then(|d| d.viewer.accounts.into_iter().next())
        .ok_or_else(|| {
            AppError::Other("No analytics found for this account. Check the account ID and the token's account".into())
        })?;

    // Rows are newest first, so the first row per bucket is its latest sample.
    let mut latest: BTreeMap<String, BucketUsage> = BTreeMap::new();
    let mut storage_at: Option<String> = None;
    for g in account.storage {
        if storage_at.is_none() {
            storage_at = Some(g.dimensions.datetime.clone());
        }
        latest.entry(g.dimensions.bucket_name.clone()).or_insert(BucketUsage {
            name: g.dimensions.bucket_name,
            bytes: g.max.payload_size + g.max.metadata_size,
            objects: g.max.object_count,
        });
    }
    let mut buckets: Vec<BucketUsage> = latest.into_values().collect();
    buckets.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.name.cmp(&b.name)));

    let (mut class_a, mut class_b, mut free_ops) = (0, 0, 0);
    for g in account.operations {
        match classify(&g.dimensions.action_type) {
            OpClass::A => class_a += g.sum.requests,
            OpClass::B => class_b += g.sum.requests,
            OpClass::Free => free_ops += g.sum.requests,
        }
    }

    Ok(Usage {
        bytes: buckets.iter().map(|b| b.bytes).sum(),
        objects: buckets.iter().map(|b| b.objects).sum(),
        buckets,
        class_a,
        class_b,
        free_ops,
        month_start,
        storage_at,
        fetched_at,
    })
}

// ---------- network ----------

/// Query usage for a Cloudflare account. Also used to check a token before saving it.
pub async fn fetch(account_tag: &str, token: &str) -> AppResult<Usage> {
    let now = time::now_ms();
    let month_start = time::month_start_iso(now);
    let body = json!({
        "query": QUERY,
        "variables": {
            "account": account_tag,
            "storageStart": time::iso(now - STORAGE_WINDOW_MS),
            "monthStart": month_start,
            "now": time::iso(now),
        }
    });
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("r2rack/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let resp = client
        .post(ENDPOINT)
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .map_err(|e| {
            // reqwest errors never include the Authorization header.
            if e.is_timeout() || e.is_connect() {
                AppError::Other("Can't reach Cloudflare. Check your connection".into())
            } else {
                AppError::Other(format!("Cloudflare analytics request failed: {e}"))
            }
        })?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| AppError::Other(e.to_string()))?;
    if status == 401 || status == 403 {
        return Err(AppError::Other(friendly_error("not authorized")));
    }
    if status == 429 {
        return Err(AppError::Other("Cloudflare is rate limiting analytics requests. Try again in a few minutes".into()));
    }
    if !status.is_success() && !text.trim_start().starts_with('{') {
        return Err(AppError::Other(format!("Cloudflare analytics returned HTTP {}", status.as_u16())));
    }
    parse(&text, month_start, now)
}

/// Basic shape check before a network round trip. Cloudflare API tokens are 40 URL-safe characters.
pub fn clean_token(token: &str) -> AppResult<String> {
    let t = token.trim();
    if t.len() < 20 || t.len() > 200 || !t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(AppError::Invalid("That doesn't look like a Cloudflare API token".into()));
    }
    Ok(t.to_string())
}

// ---------- command ----------

/// Usage for a saved account. Cached for 10 minutes unless `refresh` is set.
#[tauri::command]
pub async fn get_usage(app: AppHandle, id: String, refresh: bool) -> AppResult<Usage> {
    usage_for(&app.state::<AppState>(), id, refresh).await
}

/// Shared by the command and the MCP server.
pub async fn usage_for(state: &AppState, id: String, refresh: bool) -> AppResult<Usage> {
    if !refresh
        && let Some((at, usage)) = state.usage.results.lock().unwrap().get(&id)
        && at.elapsed() < CACHE_FOR
    {
        return Ok(usage.clone());
    }

    let acc = accounts::db_get(&state.db.lock().unwrap(), &id)?;
    if !acc.has_analytics {
        return Err(AppError::Invalid("Add an analytics token to this account to see its usage".into()));
    }
    let cached_token = state.usage.tokens.lock().unwrap().get(&id).cloned();
    let token = match cached_token {
        Some(t) => t,
        None => {
            let key = secrets::analytics_key(&id);
            let t = tokio::task::spawn_blocking(move || secrets::get(&key))
                .await
                .map_err(|e| AppError::Other(e.to_string()))?
                .map_err(|e| match e {
                    AppError::MissingSecret => AppError::Other(
                        "The analytics token is missing from the keychain. Edit the account and enter it again".into(),
                    ),
                    e => e,
                })?;
            state.usage.tokens.lock().unwrap().insert(id.clone(), t.clone());
            t
        }
    };

    let usage = fetch(&acc.account_id, &token).await?;
    state.usage.results.lock().unwrap().insert(id, (Instant::now(), usage.clone()));
    Ok(usage)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_operations() {
        for a in ["ListBuckets", "ListObjects", "PutObject", "CopyObject", "CreateMultipartUpload", "UploadPart", "CompleteMultipartUpload", "ListParts"] {
            assert_eq!(classify(a), OpClass::A, "{a}");
        }
        for a in ["GetObject", "HeadObject", "HeadBucket", "GetBucketLocation"] {
            assert_eq!(classify(a), OpClass::B, "{a}");
        }
        for a in ["DeleteObject", "AbortMultipartUpload"] {
            assert_eq!(classify(a), OpClass::Free, "{a}");
        }
        assert_eq!(classify("SomethingNew"), OpClass::A);
    }

    #[test]
    fn parses_latest_sample_per_bucket() {
        let body = r#"{"data":{"viewer":{"accounts":[{
            "storage":[
              {"max":{"objectCount":10,"payloadSize":1000,"metadataSize":24},"dimensions":{"datetime":"2026-12-07T08:00:00Z","bucketName":"media"}},
              {"max":{"objectCount":3,"payloadSize":5000,"metadataSize":0},"dimensions":{"datetime":"2026-12-07T08:00:00Z","bucketName":"backup"}},
              {"max":{"objectCount":9,"payloadSize":900,"metadataSize":20},"dimensions":{"datetime":"2026-12-07T07:00:00Z","bucketName":"media"}},
              {"max":{"objectCount":1,"payloadSize":7,"metadataSize":1},"dimensions":{"datetime":"2026-12-06T07:00:00Z","bucketName":"old"}}
            ],
            "operations":[
              {"sum":{"requests":120},"dimensions":{"actionType":"ListObjects"}},
              {"sum":{"requests":30},"dimensions":{"actionType":"PutObject"}},
              {"sum":{"requests":900},"dimensions":{"actionType":"GetObject"}},
              {"sum":{"requests":5},"dimensions":{"actionType":"DeleteObject"}}
            ]}]}},"errors":null}"#;
        let u = parse(body, "2026-12-01T00:00:00Z".into(), 1).unwrap();
        assert_eq!(
            u.buckets,
            vec![
                BucketUsage { name: "backup".into(), bytes: 5000, objects: 3 },
                BucketUsage { name: "media".into(), bytes: 1024, objects: 10 },
                BucketUsage { name: "old".into(), bytes: 8, objects: 1 },
            ]
        );
        assert_eq!(u.bytes, 6032);
        assert_eq!(u.objects, 14);
        assert_eq!((u.class_a, u.class_b, u.free_ops), (150, 900, 5));
        assert_eq!(u.storage_at.as_deref(), Some("2026-12-07T08:00:00Z"));
    }

    #[test]
    fn empty_account_and_errors() {
        let u = parse(r#"{"data":{"viewer":{"accounts":[{"storage":[],"operations":[]}]}},"errors":null}"#, "m".into(), 0).unwrap();
        assert_eq!((u.bytes, u.class_a, u.storage_at), (0, 0, None));

        let e = parse(r#"{"data":null,"errors":[{"message":"not authorized for that account"}]}"#, "m".into(), 0)
            .unwrap_err()
            .to_string();
        assert!(e.contains("Account Analytics Read"), "{e}");

        let e = parse(r#"{"data":{"viewer":{"accounts":[]}},"errors":null}"#, "m".into(), 0).unwrap_err().to_string();
        assert!(e.contains("No analytics"), "{e}");
    }

    #[test]
    fn token_shape() {
        assert!(clean_token("  abcdefghijklmnopqrstuvwxyz0123456789-_AB ").is_ok());
        assert!(clean_token("short").is_err());
        assert!(clean_token("has spaces inside the token value 123").is_err());
    }
}
