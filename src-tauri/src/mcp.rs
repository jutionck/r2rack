//! Read-only MCP server: `r2rack mcp` speaks the Model Context Protocol over stdio so AI
//! assistants (Claude, Cursor, …) can look at the accounts saved in r2rack.
//!
//! - Off until the user turns it on in the app (setting `mcp_enabled`, checked per call).
//! - Read-only: no tool writes, moves or deletes anything in R2, and the database is
//!   opened read-only so it can run next to the app.
//! - Secrets stay in the keychain; no tool returns a key or token.
//! - Listing is a billed Class A operation, so each process gets a small list budget.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use aws_sdk_s3::Client;
use rmcp::handler::server::router::prompt::PromptRouter;
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{PromptMessage, Role};
use rmcp::{
    ServerHandler, ServiceExt, prompt, prompt_handler, prompt_router, schemars, tool, tool_handler, tool_router,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::accounts::{self, Account, AppState};
use crate::error::{AppError, AppResult};
use crate::{browse, db, objects, time, usage};

/// Same as `identifier` in tauri.conf.json; Tauri's app data dir is `data_dir()/<identifier>`.
const IDENTIFIER: &str = "dev.r2rack.app";
/// ListBuckets + ListObjectsV2 calls allowed per MCP process.
const LIST_BUDGET: u32 = 50;
const DEFAULT_LIMIT: i32 = 200;
const MAX_LIMIT: i32 = 1000;
const LINK_DEFAULT_MINUTES: u64 = 60;
const LINK_MAX_MINUTES: u64 = 24 * 60;
/// Each account's own free tier (never summed across accounts).
const FREE_BYTES: u64 = 10 * 1024 * 1024 * 1024;
const FREE_CLASS_A: u64 = 1_000_000;
const FREE_CLASS_B: u64 = 10_000_000;

const OFF: &str = "AI assistant access is off. Turn it on in r2rack under About → AI assistants (MCP), then try again.";


pub fn data_dir() -> Option<PathBuf> {
    dirs::data_dir().map(|d| d.join(IDENTIFIER))
}

/// Entry point for `r2rack mcp`. Returns the process exit code.
pub fn run() -> i32 {
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("r2rack mcp: {e}");
            return 1;
        }
    };
    match rt.block_on(serve()) {
        Ok(()) => 0,
        Err(e) => {
            // stdout belongs to the protocol; diagnostics go to stderr.
            eprintln!("r2rack mcp: {e}");
            1
        }
    }
}

async fn serve() -> Result<(), String> {
    let path = data_dir()
        .map(|d| d.join("r2rack.db"))
        .filter(|p| p.exists())
        .ok_or("No r2rack data found. Open the r2rack app and add an account first.")?;
    let conn = db::open_read_only(&path).map_err(|e| e.to_string())?;
    let server = R2Server::new(AppState { db: Mutex::new(conn), clients: Default::default(), usage: Default::default() });
    let service = server.serve(rmcp::transport::stdio()).await.map_err(|e| e.to_string())?;
    service.waiting().await.map_err(|e| e.to_string())?;
    Ok(())
}

// ---------- app commands ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpSettings {
    pub enabled: bool,
    /// Absolute path of this executable; assistants run it with the argument `mcp`.
    pub command: String,
}

/// Absolute path assistants should run (with the argument `mcp`).
pub fn command_path() -> AppResult<String> {
    // An AppImage runs from a temporary mount; the stable path is the .AppImage file itself.
    let path = match std::env::var_os("APPIMAGE") {
        Some(p) => PathBuf::from(p),
        None => std::env::current_exe()
            .map_err(|e| AppError::Other(format!("Could not find the r2rack executable: {e}")))?,
    };
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn get_mcp_settings(state: tauri::State<'_, AppState>) -> AppResult<McpSettings> {
    let enabled = db::get_setting(&state.db.lock().unwrap(), db::MCP_ENABLED)?.as_deref() == Some("1");
    let command = command_path()?;
    Ok(McpSettings { enabled, command })
}

#[tauri::command]
pub async fn set_mcp_enabled(state: tauri::State<'_, AppState>, enabled: bool) -> AppResult<()> {
    db::set_setting(&state.db.lock().unwrap(), db::MCP_ENABLED, if enabled { "1" } else { "0" })
}

// ---------- parameters ----------

#[derive(Deserialize, schemars::JsonSchema)]
pub struct AccountParam {
    /// Account name or id from list_accounts.
    pub account: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub struct ListObjectsParam {
    /// Account name or id from list_accounts.
    pub account: String,
    pub bucket: String,
    /// Folder to list, ending in "/" (for example "photos/2024/"). Empty or omitted for the bucket root.
    #[serde(default)]
    pub prefix: Option<String>,
    /// nextCursor from the previous page of the same folder.
    #[serde(default)]
    pub cursor: Option<String>,
    /// Max entries per page, 1 to 1000. Defaults to 200.
    #[serde(default)]
    pub limit: Option<i32>,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub struct ObjectParam {
    /// Account name or id from list_accounts.
    pub account: String,
    pub bucket: String,
    /// Full object key, for example "photos/2024/cat.jpg".
    pub key: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub struct LinkParam {
    /// Account name or id from list_accounts.
    pub account: String,
    pub bucket: String,
    /// Full object key.
    pub key: String,
    /// How long the link works, 1 to 1440 minutes. Defaults to 60.
    #[serde(default)]
    pub expires_minutes: Option<u64>,
}

// ---------- server ----------

#[derive(Clone)]
pub struct R2Server {
    state: Arc<AppState>,
    lists: Arc<AtomicU32>,
    tool_router: ToolRouter<Self>,
    prompt_router: PromptRouter<Self>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountSummary {
    id: String,
    name: String,
    cloudflare_account_id: String,
    /// Bucket names entered by hand (bucket-scoped tokens).
    saved_buckets: Vec<String>,
    usage_available: bool,
}

fn json(v: &impl Serialize) -> Result<String, String> {
    serde_json::to_string_pretty(v).map_err(|e| e.to_string())
}

/// Accept an id, or a name (case-insensitive) that matches exactly one account.
fn resolve(list: &[Account], needle: &str) -> AppResult<String> {
    let needle = needle.trim();
    if let Some(a) = list.iter().find(|a| a.id == needle) {
        return Ok(a.id.clone());
    }
    let hits: Vec<&Account> = list.iter().filter(|a| a.name.eq_ignore_ascii_case(needle)).collect();
    match hits.as_slice() {
        [one] => Ok(one.id.clone()),
        [] => Err(AppError::Invalid(format!("No account named \"{needle}\". Use list_accounts to see the names."))),
        _ => Err(AppError::Invalid(format!("Several accounts are named \"{needle}\". Use the id from list_accounts."))),
    }
}

fn iso_opt(ms: Option<i64>) -> Value {
    ms.map_or(Value::Null, |m| Value::String(time::iso(m)))
}

#[tool_router(router = tool_router)]
impl R2Server {
    pub fn new(state: AppState) -> Self {
        Self {
            state: Arc::new(state),
            lists: Arc::new(AtomicU32::new(0)),
            tool_router: Self::tool_router(),
            prompt_router: Self::prompt_router(),
        }
    }

    fn ensure_enabled(&self) -> Result<(), String> {
        let conn = self.state.db.lock().unwrap();
        match db::get_setting(&conn, db::MCP_ENABLED) {
            Ok(Some(v)) if v == "1" => Ok(()),
            Ok(_) => Err(OFF.into()),
            Err(e) => Err(e.to_string()),
        }
    }

    fn take_list(&self) -> Result<u32, String> {
        let used = self.lists.fetch_add(1, Ordering::SeqCst) + 1;
        if used > LIST_BUDGET {
            return Err(format!(
                "Stopped after {LIST_BUDGET} listings in this session to keep R2 Class A operations low. \
                 Ask the user before listing more; restarting the assistant resets the limit."
            ));
        }
        Ok(LIST_BUDGET - used)
    }

    fn account_id(&self, needle: &str) -> Result<String, String> {
        let list = accounts::db_list(&self.state.db.lock().unwrap()).map_err(|e| e.to_string())?;
        resolve(&list, needle).map_err(|e| e.to_string())
    }

    /// Blocking SQLite + keychain lookups run off the async thread.
    async fn client(&self, account: &str) -> Result<(Account, Client), String> {
        self.ensure_enabled()?;
        let id = self.account_id(account)?;
        let state = self.state.clone();
        tokio::task::spawn_blocking(move || accounts::load_client(&state, &id))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }

    #[tool(
        description = "List the Cloudflare R2 accounts saved in r2rack (names and ids, never keys).",
        annotations(read_only_hint = true)
    )]
    async fn list_accounts(&self) -> Result<String, String> {
        self.ensure_enabled()?;
        let list = accounts::db_list(&self.state.db.lock().unwrap()).map_err(|e| e.to_string())?;
        let out: Vec<AccountSummary> = list
            .into_iter()
            .map(|a| AccountSummary {
                id: a.id,
                name: a.name,
                cloudflare_account_id: a.account_id,
                saved_buckets: a.buckets,
                usage_available: a.has_analytics,
            })
            .collect();
        json(&out)
    }

    #[tool(
        description = "List the buckets of one account. One R2 Class A operation.",
        annotations(read_only_hint = true, open_world_hint = true)
    )]
    async fn list_buckets(&self, Parameters(p): Parameters<AccountParam>) -> Result<String, String> {
        let (acc, client) = self.client(&p.account).await?;
        let left = self.take_list()?;
        let list = browse::buckets(&acc, &client).await.map_err(|e| e.to_string())?;
        let buckets: Vec<Value> = list
            .buckets
            .iter()
            .map(|b| json!({ "name": b.name, "created": iso_opt(b.created) }))
            .collect();
        json(&json!({
            "account": acc.name,
            "buckets": buckets,
            "source": if list.source == "manual" { "saved names (token is limited to some buckets)" } else { "all buckets" },
            "listCallsLeft": left,
        }))
    }

    #[tool(
        description = "List one folder of a bucket: subfolders and files with size, last modified and ETag. \
                       One R2 Class A operation per call; use nextCursor for the next page.",
        annotations(read_only_hint = true, open_world_hint = true)
    )]
    async fn list_objects(&self, Parameters(p): Parameters<ListObjectsParam>) -> Result<String, String> {
        let (_, client) = self.client(&p.account).await?;
        let limit = p.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        let prefix = p.prefix.unwrap_or_default();
        let left = self.take_list()?;
        let page = browse::objects(&client, &p.bucket, &prefix, p.cursor, limit)
            .await
            .map_err(|e| e.to_string())?;
        let files: Vec<Value> = page
            .objects
            .iter()
            .map(|o| json!({ "key": o.key, "size": o.size, "lastModified": iso_opt(o.last_modified), "etag": o.etag }))
            .collect();
        let folders: Vec<&str> = page.folders.iter().map(|f| f.prefix.as_str()).collect();
        json(&json!({
            "bucket": p.bucket,
            "prefix": prefix,
            "folders": folders,
            "files": files,
            "nextCursor": page.next_token,
            "listCallsLeft": left,
        }))
    }

    #[tool(
        description = "Size, content type, last modified, ETag and custom metadata of one file. Class B operation.",
        annotations(read_only_hint = true, open_world_hint = true)
    )]
    async fn get_object_info(&self, Parameters(p): Parameters<ObjectParam>) -> Result<String, String> {
        let (_, client) = self.client(&p.account).await?;
        let m = objects::head(&client, &p.bucket, p.key).await.map_err(|e| e.to_string())?;
        json(&json!({
            "key": m.key,
            "size": m.size,
            "contentType": m.content_type,
            "lastModified": iso_opt(m.last_modified),
            "etag": m.etag,
            "metadata": m.metadata,
        }))
    }

    #[tool(
        description = "Read the first 256 KB of a text file (logs, JSON, CSV, Markdown, config). Refuses binary files.",
        annotations(read_only_hint = true, open_world_hint = true)
    )]
    async fn read_text_file(&self, Parameters(p): Parameters<ObjectParam>) -> Result<String, String> {
        let (_, client) = self.client(&p.account).await?;
        let t = objects::text(&client, &p.bucket, &p.key).await.map_err(|e| e.to_string())?;
        json(&json!({ "key": p.key, "truncated": t.truncated, "text": t.text }))
    }

    #[tool(
        description = "Create a temporary download link (presigned URL) for one file. Anyone with the link can \
                       download the file until it expires, so only share it where the user asked.",
        annotations(read_only_hint = true, open_world_hint = true)
    )]
    async fn create_download_link(&self, Parameters(p): Parameters<LinkParam>) -> Result<String, String> {
        let (_, client) = self.client(&p.account).await?;
        let minutes = p.expires_minutes.unwrap_or(LINK_DEFAULT_MINUTES).clamp(1, LINK_MAX_MINUTES);
        let url = objects::presign_get(&client, &p.bucket, &p.key, minutes * 60)
            .await
            .map_err(|e| e.to_string())?;
        let expires = time::iso(time::now_ms() + (minutes as i64) * 60_000);
        json(&json!({ "url": url, "expiresAt": expires }))
    }

    #[tool(
        description = "Storage and operations this month for one account, next to that account's own free tier. \
                       Needs an analytics token on the account (see usageAvailable in list_accounts).",
        annotations(read_only_hint = true, open_world_hint = true)
    )]
    async fn get_usage(&self, Parameters(p): Parameters<AccountParam>) -> Result<String, String> {
        self.ensure_enabled()?;
        let id = self.account_id(&p.account)?;
        let u = usage::usage_for(&self.state, id, false).await.map_err(|e| e.to_string())?;
        json(&json!({
            "storageBytes": u.bytes,
            "objects": u.objects,
            "classAOperations": u.class_a,
            "classBOperations": u.class_b,
            "freeOperations": u.free_ops,
            "buckets": u.buckets,
            "monthStart": u.month_start,
            "storageMeasuredAt": u.storage_at,
            "freeTier": { "storageBytes": FREE_BYTES, "classAOperations": FREE_CLASS_A, "classBOperations": FREE_CLASS_B },
        }))
    }
}

// ---------- prompts (slash commands in clients that support them) ----------

#[derive(Deserialize, schemars::JsonSchema)]
pub struct UsagePrompt {
    /// Account name; leave empty for every account.
    #[serde(default)]
    pub account: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub struct BrowsePrompt {
    /// Account name.
    pub account: String,
    /// Bucket; leave empty to list the buckets.
    #[serde(default)]
    pub bucket: Option<String>,
    /// Folder inside the bucket, for example "photos/2024/".
    #[serde(default)]
    pub folder: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub struct FindPrompt {
    /// Account name.
    pub account: String,
    pub bucket: String,
    /// Any part of a file or folder name, without the extension if you like.
    pub name: String,
    /// Folder to start in; empty for the bucket root.
    #[serde(default)]
    pub folder: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
pub struct FilePrompt {
    /// Account name.
    pub account: String,
    pub bucket: String,
    /// Full file key, for example "config/app.json".
    pub key: String,
}

fn ask(text: String) -> Vec<PromptMessage> {
    vec![PromptMessage::new_text(Role::User, text)]
}

fn given(v: &Option<String>) -> Option<&str> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

/// `the folder "x/"`, or `the root` when no folder was given.
fn folder_phrase(v: &Option<String>) -> String {
    given(v).map_or_else(|| "the root".to_string(), |f| format!("the folder \"{f}\""))
}

#[prompt_router]
impl R2Server {
    #[prompt(name = "usage", description = "Storage and operations this month, per account, against each account's own free tier")]
    async fn usage_prompt(&self, Parameters(p): Parameters<UsagePrompt>) -> Vec<PromptMessage> {
        let which = match given(&p.account) {
            Some(a) => format!("the r2rack account \"{a}\""),
            None => "every r2rack account (call list_accounts first)".into(),
        };
        ask(format!(
            "Use the r2rack tools to show R2 usage for {which}. For each account call get_usage and give storage, \
             Class A and Class B operations as a share of that account's own free tier, plus its largest buckets. \
             Keep accounts separate and never add them up. If an account has no analytics token, say so in one line."
        ))
    }

    #[prompt(name = "browse", description = "Show the buckets of an account, or one folder of a bucket")]
    async fn browse_prompt(&self, Parameters(p): Parameters<BrowsePrompt>) -> Vec<PromptMessage> {
        let text = match given(&p.bucket) {
            None => format!("Use the r2rack tools to list the buckets in the account \"{}\".", p.account),
            Some(b) => format!(
                "Use the r2rack tools to show {} of bucket \"{b}\" in the account \"{}\": \
                 subfolders first, then files with size and date. List only this one folder and don't open subfolders \
                 unless I ask; if there's a next page, say so instead of loading it.",
                folder_phrase(&p.folder),
                p.account
            ),
        };
        ask(text)
    }

    #[prompt(name = "find", description = "Look for files or folders by any part of the name (no file type needed), in one folder and a few levels below it")]
    async fn find_prompt(&self, Parameters(p): Parameters<FindPrompt>) -> Vec<PromptMessage> {
        ask(format!(
            "Use the r2rack tools to find files and folders whose name contains \"{}\" (case-insensitive, any file type) in bucket \"{}\" of the account \"{}\", \
             starting in {}. Every listing is a billed Class A operation, so use at most 10 list_objects \
             calls: prefer folders whose names look related, and stop as soon as you find matches. Report the full keys \
             (folders end in \"/\") with size and date for files, and say which folders you didn't check.",
            p.name,
            p.bucket,
            p.account,
            folder_phrase(&p.folder)
        ))
    }

    #[prompt(name = "read", description = "Read a text file (config, log, CSV, JSON) and summarize it")]
    async fn read_prompt(&self, Parameters(p): Parameters<FilePrompt>) -> Vec<PromptMessage> {
        ask(format!(
            "Use the r2rack tools to read \"{}\" in bucket \"{}\" of the account \"{}\" with read_text_file, then \
             summarize what it contains. Mention if the file was cut off.",
            p.key, p.bucket, p.account
        ))
    }

    #[prompt(name = "link", description = "Create a temporary download link for a file (1 hour)")]
    async fn link_prompt(&self, Parameters(p): Parameters<FilePrompt>) -> Vec<PromptMessage> {
        ask(format!(
            "Use the r2rack tools to create a download link for \"{}\" in bucket \"{}\" of the account \"{}\", \
             valid for 60 minutes. Show the link and when it expires.",
            p.key, p.bucket, p.account
        ))
    }
}

#[tool_handler(router = self.tool_router, name = "r2rack", instructions = "Read-only access to the Cloudflare R2 accounts saved in the r2rack desktop app. \
Start with list_accounts. Every listing (list_buckets, list_objects) is a billed R2 Class A operation: \
browse one folder at a time, follow nextCursor only when needed, and never crawl a whole bucket. \
Usage numbers belong to one account and are compared with that account's own free tier; don't add accounts together. \
Nothing here can upload, change or delete files; point the user to the r2rack app for that.")]
#[prompt_handler(router = self.prompt_router)]
impl ServerHandler for R2Server {}

#[cfg(test)]
mod tests {
    use super::*;

    fn acc(id: &str, name: &str) -> Account {
        Account {
            id: id.into(),
            name: name.into(),
            account_id: "0".repeat(32),
            access_key_id: "k".into(),
            color: "#000000".into(),
            buckets: vec![],
            has_analytics: false,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn resolves_by_id_or_unique_name() {
        let list = vec![acc("a1", "Personal"), acc("b2", "Work"), acc("c3", "work")];
        assert_eq!(resolve(&list, "a1").unwrap(), "a1");
        assert_eq!(resolve(&list, " personal ").unwrap(), "a1");
        assert!(resolve(&list, "work").unwrap_err().to_string().contains("Several"));
        assert!(resolve(&list, "nope").unwrap_err().to_string().contains("list_accounts"));
    }

    #[test]
    fn off_by_default_and_list_budget() {
        let server = R2Server::new(AppState {
            db: Mutex::new(db::open_in_memory()),
            clients: Default::default(),
            usage: Default::default(),
        });
        assert_eq!(server.ensure_enabled().unwrap_err(), OFF);
        db::set_setting(&server.state.db.lock().unwrap(), db::MCP_ENABLED, "1").unwrap();
        assert!(server.ensure_enabled().is_ok());

        for i in 1..=LIST_BUDGET {
            assert_eq!(server.take_list().unwrap(), LIST_BUDGET - i);
        }
        assert!(server.take_list().unwrap_err().contains("Class A"));
    }
}
