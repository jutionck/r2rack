//! Your own servers over SSH (SFTP): browse folders, preview files, download them.
//!
//! Server settings live in SQLite; a password or a key passphrase only in the OS
//! keychain (user `server:<uuid>`). Host keys are checked against `~/.ssh/known_hosts`
//! first, then against the fingerprint the user trusted in r2rack (stored in the DB:
//! it's public). A changed key is always refused.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use russh::client;
use russh::keys::{HashAlg, PrivateKeyWithHashAlg, PublicKey, PublicKeyOrCertificate};
use russh_sftp::client::SftpSession;
use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use crate::accounts::AppState;
use crate::error::{AppError, AppResult};
use crate::objects::TextPreview;
use crate::secrets;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const TEXT_PREVIEW_BYTES: usize = 256 * 1024;
/// Whole-file previews (images, PDF) above this are refused; video uses ranges.
const PREVIEW_MAX_BYTES: u64 = 64 * 1024 * 1024;
/// Largest piece of a ranged preview response.
const RANGE_CHUNK: u64 = 2 * 1024 * 1024;
const PREVIEW_LINK_TTL: Duration = Duration::from_secs(60 * 60);
/// URL scheme serving previews of server files (registered in `lib.rs`).
pub const PREVIEW_SCHEME: &str = "srv";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Auth {
    /// A private key file, optionally with a passphrase (in the keychain).
    Key,
    /// The running ssh-agent (or Pageant / the Windows OpenSSH agent).
    Agent,
    /// Password, or keyboard-interactive with the same password.
    Password,
}

impl Auth {
    fn as_str(self) -> &'static str {
        match self {
            Auth::Key => "key",
            Auth::Agent => "agent",
            Auth::Password => "password",
        }
    }
    fn parse(s: &str) -> Auth {
        match s {
            "key" => Auth::Key,
            "password" => Auth::Password,
            _ => Auth::Agent,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: Auth,
    pub key_path: Option<String>,
    pub color: String,
    /// Folder to open first; empty = the login's home folder.
    pub start_dir: String,
    /// Trusted host key fingerprint (`SHA256:…`), unless known_hosts has it.
    pub host_key: Option<String>,
    /// A password or passphrase is in the keychain.
    pub has_secret: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Form payload. No `Debug`, so the secret can't end up in logs.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInput {
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: Auth,
    #[serde(default)]
    pub key_path: Option<String>,
    /// Password (auth password) or key passphrase (auth key). Empty keeps the stored one.
    #[serde(default)]
    pub secret: Option<String>,
    /// Remove the stored passphrase (a key without one).
    #[serde(default)]
    pub clear_secret: bool,
    pub color: String,
    #[serde(default)]
    pub start_dir: String,
    /// Fingerprint the user chose to trust after a test.
    #[serde(default)]
    pub host_key: Option<String>,
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn secret_key(id: &str) -> String {
    format!("server:{id}")
}

fn from_row(r: &Row) -> rusqlite::Result<Server> {
    Ok(Server {
        id: r.get(0)?,
        name: r.get(1)?,
        host: r.get(2)?,
        port: r.get::<_, i64>(3)? as u16,
        username: r.get(4)?,
        auth: Auth::parse(&r.get::<_, String>(5)?),
        key_path: r.get(6)?,
        color: r.get(7)?,
        start_dir: r.get(8)?,
        host_key: r.get(9)?,
        has_secret: r.get::<_, i64>(10)? != 0,
        created_at: r.get(11)?,
        updated_at: r.get(12)?,
    })
}

const COLUMNS: &str =
    "id, name, host, port, username, auth, key_path, color, start_dir, host_key, has_secret, created_at, updated_at";

fn load(app: &AppHandle, id: &str) -> AppResult<Server> {
    let state = app.state::<AppState>();
    let db = state.db.lock().unwrap();
    db.query_row(&format!("SELECT {COLUMNS} FROM servers WHERE id = ?1"), [id], from_row)
        .optional()?
        .ok_or_else(|| AppError::Invalid("Server not found".into()))
}

/// Transfer jobs show a server like an account: id `server:<id>`, its name.
pub fn pseudo_account(app: &AppHandle, id: &str) -> AppResult<crate::accounts::Account> {
    let s = load(app, id)?;
    Ok(crate::accounts::Account {
        id: format!("server:{}", s.id),
        name: s.name,
        account_id: String::new(),
        access_key_id: String::new(),
        color: s.color,
        buckets: Vec::new(),
        has_analytics: false,
        created_at: 0,
        updated_at: 0,
    })
}

fn validate(input: &ServerInput) -> AppResult<()> {
    if input.name.trim().is_empty() {
        return Err(AppError::Invalid("Enter a name".into()));
    }
    let host = input.host.trim();
    if host.is_empty() || host.contains(char::is_whitespace) || host.contains('/') {
        return Err(AppError::Invalid("Enter a host name or IP address, like vps.example.com".into()));
    }
    if input.port == 0 {
        return Err(AppError::Invalid("Enter a port between 1 and 65535".into()));
    }
    if input.username.trim().is_empty() {
        return Err(AppError::Invalid("Enter the user name to log in with".into()));
    }
    if input.auth == Auth::Key && input.key_path.as_deref().is_none_or(|p| p.trim().is_empty()) {
        return Err(AppError::Invalid("Choose a private key file".into()));
    }
    Ok(())
}

fn given_secret(input: &ServerInput) -> Option<String> {
    input.secret.as_deref().filter(|s| !s.is_empty()).map(str::to_string)
}

#[tauri::command]
pub async fn list_servers(state: State<'_, AppState>) -> AppResult<Vec<Server>> {
    let db = state.db.lock().unwrap();
    let mut stmt = db.prepare(&format!("SELECT {COLUMNS} FROM servers ORDER BY created_at"))?;
    let rows = stmt.query_map([], from_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn create_server(app: AppHandle, input: ServerInput) -> AppResult<Server> {
    validate(&input)?;
    let secret = given_secret(&input);
    if input.auth == Auth::Password && secret.is_none() {
        return Err(AppError::Invalid("Enter the password".into()));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let has_secret = secret.is_some() && input.auth != Auth::Agent;
    if has_secret {
        secrets::set(&secret_key(&id), secret.as_deref().unwrap_or_default())?;
    }
    let t = now();
    {
        let state = app.state::<AppState>();
        let db = state.db.lock().unwrap();
        db.execute(
            &format!("INSERT INTO servers ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)"),
            params![
                id,
                input.name.trim(),
                input.host.trim(),
                input.port as i64,
                input.username.trim(),
                input.auth.as_str(),
                key_path_of(&input),
                input.color,
                input.start_dir.trim(),
                input.host_key,
                has_secret as i64,
                t
            ],
        )?;
    }
    load(&app, &id)
}

fn key_path_of(input: &ServerInput) -> Option<String> {
    (input.auth == Auth::Key).then(|| input.key_path.clone().unwrap_or_default().trim().to_string())
}

#[tauri::command]
pub async fn update_server(app: AppHandle, servers: State<'_, Servers>, id: String, input: ServerInput) -> AppResult<Server> {
    validate(&input)?;
    let old = load(&app, &id)?;
    let secret = given_secret(&input);
    let keeps_secret = old.has_secret && old.auth == input.auth && !input.clear_secret;
    if input.auth == Auth::Password && secret.is_none() && !keeps_secret {
        return Err(AppError::Invalid("Enter the password".into()));
    }
    let has_secret = match (&secret, input.auth) {
        (_, Auth::Agent) => false,
        (Some(s), _) => {
            secrets::set(&secret_key(&id), s)?;
            true
        }
        (None, _) => keeps_secret,
    };
    if !has_secret {
        secrets::delete(&secret_key(&id))?;
    }
    {
        let state = app.state::<AppState>();
        let db = state.db.lock().unwrap();
        db.execute(
            "UPDATE servers SET name = ?2, host = ?3, port = ?4, username = ?5, auth = ?6, key_path = ?7,
             color = ?8, start_dir = ?9, host_key = ?10, has_secret = ?11, updated_at = ?12 WHERE id = ?1",
            params![
                id,
                input.name.trim(),
                input.host.trim(),
                input.port as i64,
                input.username.trim(),
                input.auth.as_str(),
                key_path_of(&input),
                input.color,
                input.start_dir.trim(),
                input.host_key,
                has_secret as i64,
                now()
            ],
        )?;
    }
    servers.forget(&id).await;
    load(&app, &id)
}

#[tauri::command]
pub async fn delete_server(app: AppHandle, servers: State<'_, Servers>, id: String) -> AppResult<()> {
    {
        let state = app.state::<AppState>();
        let db = state.db.lock().unwrap();
        db.execute("DELETE FROM servers WHERE id = ?1", [&id])?;
    }
    secrets::delete(&secret_key(&id))?;
    servers.forget(&id).await;
    Ok(())
}

// --- Connecting ----------------------------------------------------------------

/// What a connection needs; built from a saved server or an unsaved form.
struct Target {
    host: String,
    port: u16,
    username: String,
    auth: Auth,
    key_path: Option<String>,
    secret: Option<String>,
    host_key: Option<String>,
}

impl Target {
    fn of(s: &Server) -> AppResult<Target> {
        let secret = if s.has_secret {
            match secrets::get(&secret_key(&s.id)) {
                Ok(v) => Some(v),
                Err(AppError::MissingSecret) => None,
                Err(e) => return Err(e),
            }
        } else {
            None
        };
        Ok(Target {
            host: s.host.clone(),
            port: s.port,
            username: s.username.clone(),
            auth: s.auth,
            key_path: s.key_path.clone(),
            secret,
            host_key: s.host_key.clone(),
        })
    }
}

#[derive(Debug)]
enum HostCheck {
    /// Neither known_hosts nor r2rack knows this server yet.
    Unknown(String),
    /// The key differs from the one recorded before.
    Changed(String),
}

struct Handler {
    host: String,
    port: u16,
    trusted: Option<String>,
    check: Arc<Mutex<Option<HostCheck>>>,
}

fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256).to_string()
}

impl client::Handler for Handler {
    type Error = russh::Error;

    async fn check_server_key(&mut self, server_key: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        let key = match server_key {
            PublicKeyOrCertificate::PublicKey { key, .. } => key.clone(),
            PublicKeyOrCertificate::Certificate(c) => PublicKey::from(c.public_key().clone()),
        };
        let fp = fingerprint(&key);
        match russh::keys::check_known_hosts(&self.host, self.port, &key) {
            Ok(true) => return Ok(true),
            Err(russh::keys::Error::KeyChanged { .. }) => {
                *self.check.lock().unwrap() = Some(HostCheck::Changed(fp));
                return Ok(false);
            }
            _ => {}
        }
        match &self.trusted {
            Some(t) if *t == fp => Ok(true),
            Some(_) => {
                *self.check.lock().unwrap() = Some(HostCheck::Changed(fp));
                Ok(false)
            }
            None => {
                *self.check.lock().unwrap() = Some(HostCheck::Unknown(fp));
                Ok(false)
            }
        }
    }
}

pub struct Conn {
    handle: client::Handle<Handler>,
    pub sftp: SftpSession,
}

impl Conn {
    fn alive(&self) -> bool {
        !self.handle.is_closed()
    }
}

enum ConnectError {
    Host(HostCheck),
    Other(String),
}

impl From<ConnectError> for AppError {
    fn from(e: ConnectError) -> Self {
        match e {
            ConnectError::Host(HostCheck::Unknown(fp)) => AppError::Invalid(format!(
                "This server isn't trusted yet (host key {fp}). Edit the server and test the connection to trust it."
            )),
            ConnectError::Host(HostCheck::Changed(fp)) => AppError::Invalid(format!(
                "The server's host key changed (now {fp}). If you reinstalled the server, edit it and trust the new key; otherwise don't connect."
            )),
            ConnectError::Other(m) => AppError::Other(m),
        }
    }
}

fn ssh_message(e: &russh::Error) -> String {
    let s = e.to_string();
    let low = s.to_lowercase();
    if low.contains("connection refused") {
        "The server refused the connection. Check the host and port, and that SSH is running".into()
    } else if low.contains("timed out") || low.contains("timeout") {
        "The server didn't answer in time. Check the host, port and firewall".into()
    } else if low.contains("failed to lookup") || low.contains("nodename nor servname") || low.contains("name or service not known") {
        "Couldn't find that host name".into()
    } else {
        format!("SSH error: {s}")
    }
}

async fn connect(t: &Target) -> Result<Conn, ConnectError> {
    let check = Arc::new(Mutex::new(None));
    let handler = Handler { host: t.host.clone(), port: t.port, trusted: t.host_key.clone(), check: check.clone() };
    let config = Arc::new(client::Config {
        inactivity_timeout: Some(Duration::from_secs(300)),
        keepalive_interval: Some(Duration::from_secs(30)),
        window_size: 8 * 1024 * 1024,
        ..Default::default()
    });
    let addr = (t.host.as_str(), t.port);
    let connected = tokio::time::timeout(CONNECT_TIMEOUT, client::connect(config, addr, handler)).await;
    let mut handle = match connected {
        Err(_) => return Err(ConnectError::Other("The server didn't answer in time. Check the host, port and firewall".into())),
        Ok(Err(e)) => {
            if let Some(c) = check.lock().unwrap().take() {
                return Err(ConnectError::Host(c));
            }
            return Err(ConnectError::Other(ssh_message(&e)));
        }
        Ok(Ok(h)) => h,
    };
    authenticate(&mut handle, t).await.map_err(ConnectError::Other)?;
    let channel = handle.channel_open_session().await.map_err(|e| ConnectError::Other(ssh_message(&e)))?;
    channel
        .request_subsystem(true, "sftp")
        .await
        .map_err(|e| ConnectError::Other(ssh_message(&e)))?;
    let sftp = SftpSession::new(channel.into_stream())
        .await
        .map_err(|e| ConnectError::Other(format!("The server doesn't offer SFTP: {e}")))?;
    sftp.set_timeout(30);
    Ok(Conn { handle, sftp })
}

const DENIED: &str = "The server refused the login. Check the user name and";

async fn authenticate(handle: &mut client::Handle<Handler>, t: &Target) -> Result<(), String> {
    let user = t.username.clone();
    match t.auth {
        Auth::Password => {
            let password = t.secret.clone().ok_or("The password is missing from the keychain. Edit the server and enter it again")?;
            let r = handle.authenticate_password(user.clone(), password.clone()).await.map_err(|e| ssh_message(&e))?;
            if r.success() {
                return Ok(());
            }
            // Many servers only offer keyboard-interactive for passwords.
            let mut reply = handle
                .authenticate_keyboard_interactive_start(user, None::<String>)
                .await
                .map_err(|e| ssh_message(&e))?;
            for _ in 0..3 {
                match reply {
                    client::KeyboardInteractiveAuthResponse::Success => return Ok(()),
                    client::KeyboardInteractiveAuthResponse::Failure { .. } => break,
                    client::KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                        let answers = prompts.iter().map(|_| password.clone()).collect();
                        reply = handle
                            .authenticate_keyboard_interactive_respond(answers)
                            .await
                            .map_err(|e| ssh_message(&e))?;
                    }
                }
            }
            Err(format!("{DENIED} password"))
        }
        Auth::Key => {
            let path = expand(t.key_path.as_deref().unwrap_or_default());
            let key = russh::keys::load_secret_key(&path, t.secret.as_deref()).map_err(|e| match e {
                russh::keys::Error::KeyIsEncrypted => "This key has a passphrase. Enter it in the server settings".to_string(),
                russh::keys::Error::IO(_) => format!("Couldn't read the key file {}", path.display()),
                other => format!("Couldn't use the key file: {other}"),
            })?;
            let hash = handle.best_supported_rsa_hash().await.map_err(|e| ssh_message(&e))?.flatten();
            let r = handle
                .authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
                .await
                .map_err(|e| ssh_message(&e))?;
            if r.success() { Ok(()) } else { Err(format!("{DENIED} that the key is in ~/.ssh/authorized_keys on the server")) }
        }
        Auth::Agent => agent_auth(handle, user).await,
    }
}

#[cfg(unix)]
async fn agent_auth(handle: &mut client::Handle<Handler>, user: String) -> Result<(), String> {
    let agent = russh::keys::agent::client::AgentClient::connect_env()
        .await
        .map_err(|_| "No SSH agent is running. Start one with your key added, or choose a key file instead".to_string())?;
    agent_try(handle, user, agent).await
}

#[cfg(windows)]
async fn agent_auth(handle: &mut client::Handle<Handler>, user: String) -> Result<(), String> {
    match russh::keys::agent::client::AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await {
        Ok(agent) => agent_try(handle, user, agent).await,
        Err(_) => {
            let agent = russh::keys::agent::client::AgentClient::connect_pageant()
                .await
                .map_err(|_| "No SSH agent is running (OpenSSH agent or Pageant). Choose a key file instead".to_string())?;
            agent_try(handle, user, agent).await
        }
    }
}

async fn agent_try<S>(
    handle: &mut client::Handle<Handler>,
    user: String,
    mut agent: russh::keys::agent::client::AgentClient<S>,
) -> Result<(), String>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let ids = agent.request_identities().await.map_err(|e| format!("The SSH agent didn't answer: {e}"))?;
    if ids.is_empty() {
        return Err("The SSH agent has no keys. Add one with ssh-add".into());
    }
    let hash = handle.best_supported_rsa_hash().await.map_err(|e| ssh_message(&e))?.flatten();
    for id in ids {
        let key = id.public_key().into_owned();
        if let Ok(r) = handle.authenticate_publickey_with(user.clone(), key, hash, &mut agent).await
            && r.success()
        {
            return Ok(());
        }
    }
    Err(format!("{DENIED} that one of the agent's keys is in ~/.ssh/authorized_keys on the server"))
}

/// `~/.ssh/id_ed25519` → absolute path.
fn expand(p: &str) -> PathBuf {
    match p.strip_prefix("~/") {
        Some(rest) => dirs::home_dir().map(|h| h.join(rest)).unwrap_or_else(|| PathBuf::from(p)),
        None => PathBuf::from(p),
    }
}

/// Open connections, one per saved server, plus preview links.
#[derive(Default)]
pub struct Servers {
    conns: tokio::sync::Mutex<HashMap<String, Arc<Conn>>>,
    previews: Mutex<HashMap<String, (String, String, Instant)>>,
}

impl Servers {
    /// The open connection to a saved server, connecting (again) when needed.
    pub async fn get(&self, app: &AppHandle, id: &str) -> AppResult<Arc<Conn>> {
        let mut conns = self.conns.lock().await;
        if let Some(c) = conns.get(id)
            && c.alive()
        {
            return Ok(c.clone());
        }
        let server = load(app, id)?;
        let conn = Arc::new(connect(&Target::of(&server)?).await?);
        conns.insert(id.to_string(), conn.clone());
        Ok(conn)
    }

    pub async fn forget(&self, id: &str) {
        if let Some(c) = self.conns.lock().await.remove(id) {
            let _ = c.handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
        }
    }

    /// Drop a connection that failed, so the next call reconnects.
    pub async fn drop_if_dead(&self, id: &str) {
        let mut conns = self.conns.lock().await;
        if conns.get(id).is_some_and(|c| !c.alive()) {
            conns.remove(id);
        }
    }
}

fn sftp_err(path: &str, e: russh_sftp::client::error::Error) -> AppError {
    let s = e.to_string();
    let low = s.to_lowercase();
    if low.contains("no such file") || low.contains("not found") {
        AppError::Invalid(format!("{path} doesn't exist on the server"))
    } else if low.contains("permission denied") {
        AppError::Invalid(format!("No permission to read {path}"))
    } else {
        AppError::Other(format!("{path}: {s}"))
    }
}

// --- Testing ---------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerTest {
    /// "ok", "unknownHost" (ask to trust `fingerprint`) or "changedHost".
    pub status: &'static str,
    pub fingerprint: Option<String>,
    /// The folder a login starts in.
    pub home: Option<String>,
}

/// Test an unsaved form (or a saved server being edited: `id` supplies the stored secret).
#[tauri::command]
pub async fn test_server(app: AppHandle, input: ServerInput, id: Option<String>) -> AppResult<ServerTest> {
    validate(&input)?;
    let mut secret = given_secret(&input);
    if secret.is_none()
        && !input.clear_secret
        && let Some(id) = &id
        && let Ok(old) = load(&app, id)
        && old.has_secret
        && old.auth == input.auth
    {
        secret = secrets::get(&secret_key(id)).ok();
    }
    let t = Target {
        host: input.host.trim().to_string(),
        port: input.port,
        username: input.username.trim().to_string(),
        auth: input.auth,
        key_path: key_path_of(&input),
        secret,
        host_key: input.host_key.clone(),
    };
    match connect(&t).await {
        Ok(conn) => {
            let start = if input.start_dir.trim().is_empty() { "." } else { input.start_dir.trim() };
            let home = conn.sftp.canonicalize(start).await.map_err(|e| sftp_err(start, e))?;
            let _ = conn.handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
            Ok(ServerTest { status: "ok", fingerprint: input.host_key, home: Some(home.to_string()) })
        }
        Err(ConnectError::Host(HostCheck::Unknown(fp))) => {
            Ok(ServerTest { status: "unknownHost", fingerprint: Some(fp), home: None })
        }
        Err(ConnectError::Host(HostCheck::Changed(fp))) => {
            Ok(ServerTest { status: "changedHost", fingerprint: Some(fp), home: None })
        }
        Err(e) => Err(e.into()),
    }
}

/// Private keys found in `~/.ssh` (files with a matching `.pub`, or `id_*`), as `~/.ssh/…`.
#[tauri::command]
pub async fn list_ssh_keys() -> AppResult<Vec<String>> {
    let Some(dir) = dirs::home_dir().map(|h| h.join(".ssh")) else { return Ok(vec![]) };
    let Ok(read) = std::fs::read_dir(&dir) else { return Ok(vec![]) };
    let mut keys: Vec<String> = read
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let is_file = e.file_type().is_ok_and(|t| t.is_file());
            let skip = name.ends_with(".pub") || name.starts_with("known_hosts") || name == "config" || name == "authorized_keys";
            (is_file && !skip && (name.starts_with("id_") || dir.join(format!("{name}.pub")).exists()))
                .then(|| format!("~/.ssh/{name}"))
        })
        .collect();
    keys.sort();
    Ok(keys)
}

/// Native file dialog for a private key that isn't in `~/.ssh`.
#[tauri::command]
pub async fn pick_ssh_key(app: AppHandle) -> AppResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut d = app.dialog().file().set_title("Choose a private key");
        if let Some(ssh) = dirs::home_dir().map(|h| h.join(".ssh")) {
            d = d.set_directory(ssh);
        }
        d.blocking_pick_file()
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(picked.and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().into_owned()))
}

// --- Browsing ----------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerEntry {
    pub name: String,
    pub path: String,
    pub size: u64,
    /// Milliseconds since the epoch.
    pub modified: Option<i64>,
    /// A symbolic link (to a folder, for entries in `folders`).
    pub link: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerDir {
    /// Absolute path of the folder shown.
    pub path: String,
    pub folders: Vec<ServerEntry>,
    pub files: Vec<ServerEntry>,
}

fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') { format!("{dir}{name}") } else { format!("{dir}/{name}") }
}

fn mtime_ms(m: &russh_sftp::client::fs::Metadata) -> Option<i64> {
    m.mtime.map(|t| t as i64 * 1000)
}

/// One folder on the server. `path` empty = the start folder (or home).
#[tauri::command]
pub async fn list_server_dir(app: AppHandle, servers: State<'_, Servers>, id: String, path: String) -> AppResult<ServerDir> {
    let result = list_dir(&app, &servers, &id, &path).await;
    if result.is_err() {
        servers.drop_if_dead(&id).await;
    }
    result
}

async fn list_dir(app: &AppHandle, servers: &Servers, id: &str, path: &str) -> AppResult<ServerDir> {
    let conn = servers.get(app, id).await?;
    let start = if path.is_empty() {
        let s = load(app, id)?.start_dir;
        if s.is_empty() { ".".to_string() } else { s }
    } else {
        path.to_string()
    };
    read_folder(&conn, &start).await
}

async fn read_folder(conn: &Conn, start: &str) -> AppResult<ServerDir> {
    let abs = conn.sftp.canonicalize(start).await.map_err(|e| sftp_err(start, e))?.to_string();
    let read = conn.sftp.read_dir(abs.as_str()).await.map_err(|e| sftp_err(&abs, e))?;
    let (mut folders, mut files) = (Vec::new(), Vec::new());
    for entry in read {
        let name = entry.file_name().to_string();
        if name == "." || name == ".." {
            continue;
        }
        let full = join(&abs, &name);
        let meta = entry.metadata();
        let ty = entry.file_type();
        if ty.is_dir() {
            folders.push(ServerEntry { name, path: full, size: 0, modified: mtime_ms(&meta), link: false });
        } else if ty.is_symlink() {
            // Follow the link to see what it points at; a broken link is skipped.
            match conn.sftp.metadata(full.as_str()).await {
                Ok(m) if m.is_dir() => folders.push(ServerEntry { name, path: full, size: 0, modified: mtime_ms(&m), link: true }),
                Ok(m) if m.is_regular() => {
                    files.push(ServerEntry { name, path: full, size: m.len(), modified: mtime_ms(&m), link: true })
                }
                _ => {}
            }
        } else if ty.is_file() {
            files.push(ServerEntry { name, path: full, size: meta.len(), modified: mtime_ms(&meta), link: false });
        }
    }
    let by_name = |a: &ServerEntry, b: &ServerEntry| a.name.to_lowercase().cmp(&b.name.to_lowercase());
    folders.sort_by(by_name);
    files.sort_by(by_name);
    Ok(ServerDir { path: abs, folders, files })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerFileInfo {
    pub path: String,
    pub size: u64,
    pub modified: Option<i64>,
    /// Like `-rw-r--r--`.
    pub permissions: Option<String>,
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    /// Guessed from the name.
    pub content_type: Option<String>,
}

fn mode_string(mode: u32) -> String {
    let kind = match mode & 0o170000 {
        0o040000 => 'd',
        0o120000 => 'l',
        _ => '-',
    };
    let bits = ['r', 'w', 'x'];
    let mut s = String::from(kind);
    for i in (0..9).rev() {
        s.push(if mode & (1 << i) != 0 { bits[(8 - i) % 3] } else { '-' });
    }
    s
}

fn guess_type(path: &str) -> Option<String> {
    mime_guess::from_path(path).first().map(|m| m.essence_str().to_string())
}

#[tauri::command]
pub async fn server_file_info(app: AppHandle, servers: State<'_, Servers>, id: String, path: String) -> AppResult<ServerFileInfo> {
    let conn = servers.get(&app, &id).await?;
    let m = conn.sftp.metadata(path.as_str()).await.map_err(|e| sftp_err(&path, e))?;
    Ok(ServerFileInfo {
        size: m.len(),
        modified: mtime_ms(&m),
        permissions: m.permissions.map(mode_string),
        uid: m.uid,
        gid: m.gid,
        content_type: guess_type(&path),
        path,
    })
}

/// The first 256 KB of a text file.
#[tauri::command]
pub async fn server_text(app: AppHandle, servers: State<'_, Servers>, id: String, path: String) -> AppResult<TextPreview> {
    let conn = servers.get(&app, &id).await?;
    let file = conn.sftp.open(path.as_str()).await.map_err(|e| sftp_err(&path, e))?;
    let mut bytes = Vec::with_capacity(16 * 1024);
    let mut limited = file.take(TEXT_PREVIEW_BYTES as u64 + 1);
    limited.read_to_end(&mut bytes).await.map_err(|e| AppError::Other(format!("{path}: {e}")))?;
    let truncated = bytes.len() > TEXT_PREVIEW_BYTES;
    bytes.truncate(TEXT_PREVIEW_BYTES);
    Ok(TextPreview { text: String::from_utf8_lossy(&bytes).into_owned(), truncated })
}

/// A link the webview can load (img, video, PDF frame) for one hour. Only this app's
/// scheme serves it, and only for a path the user opened.
#[tauri::command]
pub async fn server_preview_link(servers: State<'_, Servers>, id: String, path: String) -> AppResult<String> {
    let token = uuid::Uuid::new_v4().simple().to_string();
    let mut previews = servers.previews.lock().unwrap();
    previews.retain(|_, (_, _, at)| at.elapsed() < PREVIEW_LINK_TTL);
    previews.insert(token.clone(), (id, path, Instant::now()));
    Ok(if cfg!(windows) {
        format!("http://{PREVIEW_SCHEME}.localhost/{token}")
    } else {
        format!("{PREVIEW_SCHEME}://localhost/{token}")
    })
}

/// Serve `srv://localhost/<token>` with Range support (video seeks in pieces).
pub async fn serve_preview(app: AppHandle, request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{Response, StatusCode, header};
    let fail = |status: StatusCode, msg: &str| {
        Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "text/plain")
            .body(msg.as_bytes().to_vec())
            .unwrap()
    };
    let token = request.uri().path().trim_start_matches('/').to_string();
    let servers = app.state::<Servers>();
    let found = {
        let previews = servers.previews.lock().unwrap();
        previews.get(&token).filter(|(_, _, at)| at.elapsed() < PREVIEW_LINK_TTL).map(|(id, p, _)| (id.clone(), p.clone()))
    };
    let Some((id, path)) = found else { return fail(StatusCode::NOT_FOUND, "Preview link expired") };
    let conn = match servers.get(&app, &id).await {
        Ok(c) => c,
        Err(e) => return fail(StatusCode::BAD_GATEWAY, &e.to_string()),
    };
    let mut file = match conn.sftp.open(path.as_str()).await {
        Ok(f) => f,
        Err(e) => return fail(StatusCode::NOT_FOUND, &sftp_err(&path, e).to_string()),
    };
    let size = match file.metadata().await {
        Ok(m) => m.len(),
        Err(e) => return fail(StatusCode::BAD_GATEWAY, &e.to_string()),
    };
    let content_type = guess_type(&path).unwrap_or_else(|| "application/octet-stream".into());
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| parse_range(v, size));
    let (start, end) = match range {
        Some(r) => r,
        None if size > PREVIEW_MAX_BYTES => return fail(StatusCode::PAYLOAD_TOO_LARGE, "Too large to preview. Download it instead"),
        None => (0, size.saturating_sub(1)),
    };
    let end = if range.is_some() { end.min(start + RANGE_CHUNK - 1) } else { end };
    let len = if size == 0 { 0 } else { end - start + 1 };
    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return fail(StatusCode::BAD_GATEWAY, "Couldn't read the file");
    }
    let mut body = Vec::with_capacity(len as usize);
    if let Err(e) = (&mut file).take(len).read_to_end(&mut body).await {
        return fail(StatusCode::BAD_GATEWAY, &e.to_string());
    }
    let mut res = Response::builder()
        .header(header::CONTENT_TYPE, content_type)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store");
    if range.is_some() {
        res = res
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{}/{size}", start + body.len() as u64 - 1));
    }
    res.body(body).unwrap()
}

/// `bytes=a-b`, `bytes=a-` or `bytes=-n` → inclusive (start, end) within `size`.
fn parse_range(v: &str, size: u64) -> Option<(u64, u64)> {
    let spec = v.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    if size == 0 {
        return None;
    }
    let last = size - 1;
    let (start, end) = match (a.trim(), b.trim()) {
        ("", n) => {
            let n: u64 = n.parse().ok()?;
            (size.saturating_sub(n), last)
        }
        (a, "") => (a.parse().ok()?, last),
        (a, b) => (a.parse().ok()?, b.parse::<u64>().ok()?.min(last)),
    };
    (start <= end).then_some((start, end))
}

/// A connection to the test server (see the tests below), for other modules' tests.
#[cfg(test)]
pub async fn test_connect(dir: &std::path::Path) -> Conn {
    let key = russh::keys::load_public_key(dir.join("host_key.pub")).unwrap();
    let t = Target {
        host: "127.0.0.1".into(),
        port: 2222,
        username: std::env::var("USER").unwrap(),
        auth: Auth::Key,
        key_path: Some(dir.join("client_key").to_string_lossy().into_owned()),
        secret: None,
        host_key: Some(fingerprint(&key)),
    };
    match connect(&t).await {
        Ok(c) => c,
        Err(_) => panic!("couldn't connect to the test server"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=900-", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=0-5000", 1000), Some((0, 999)));
        assert_eq!(parse_range("bytes=1200-", 1000), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
    }

    #[test]
    fn modes() {
        assert_eq!(mode_string(0o100644), "-rw-r--r--");
        assert_eq!(mode_string(0o040755), "drwxr-xr-x");
        assert_eq!(mode_string(0o120777), "lrwxrwxrwx");
    }

    /// Against a real SSH server: `R2RACK_SSH_TEST=<dir>` holding `host_key.pub`,
    /// `client_key`, `client_key_pw` (passphrase `secret-pass`) and a `data/` folder,
    /// served on 127.0.0.1:2222 for the current user. Run with `--ignored`.
    fn test_dir() -> Option<PathBuf> {
        std::env::var("R2RACK_SSH_TEST").ok().map(PathBuf::from)
    }

    fn target(dir: &std::path::Path, key: &str, secret: Option<&str>, host_key: Option<String>) -> Target {
        Target {
            host: "127.0.0.1".into(),
            port: 2222,
            username: std::env::var("USER").unwrap(),
            auth: Auth::Key,
            key_path: Some(dir.join(key).to_string_lossy().into_owned()),
            secret: secret.map(str::to_string),
            host_key,
        }
    }

    fn host_fingerprint(dir: &std::path::Path) -> String {
        let key = russh::keys::load_public_key(dir.join("host_key.pub")).unwrap();
        fingerprint(&key)
    }

    #[tokio::test]
    #[ignore]
    async fn real_server_host_keys_and_logins() {
        let Some(dir) = test_dir() else { return };
        let fp = host_fingerprint(&dir);
        // Not trusted yet: the fingerprint comes back to be confirmed.
        match connect(&target(&dir, "client_key", None, None)).await {
            Err(ConnectError::Host(HostCheck::Unknown(seen))) => assert_eq!(seen, fp),
            _ => panic!("expected an unknown host"),
        }
        // A different trusted key is a changed host.
        let wrong = Some("SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".to_string());
        assert!(matches!(
            connect(&target(&dir, "client_key", None, wrong)).await,
            Err(ConnectError::Host(HostCheck::Changed(_)))
        ));
        // Encrypted key: refused without the passphrase, accepted with it.
        match connect(&target(&dir, "client_key_pw", None, Some(fp.clone()))).await {
            Err(ConnectError::Other(m)) => assert!(m.contains("passphrase"), "{m}"),
            _ => panic!("expected a passphrase error"),
        }
        assert!(connect(&target(&dir, "client_key_pw", Some("secret-pass"), Some(fp.clone()))).await.is_ok());
        // Password login is off on the test server.
        let mut pw = target(&dir, "client_key", Some("nope"), Some(fp.clone()));
        pw.auth = Auth::Password;
        match connect(&pw).await {
            Err(ConnectError::Other(m)) => assert!(m.contains("refused the login"), "{m}"),
            _ => panic!("expected a refused login"),
        }
    }

    #[tokio::test]
    #[ignore]
    async fn real_server_agent_login() {
        // Needs SSH_AUTH_SOCK pointing at an agent that holds `client_key`.
        let Some(dir) = test_dir() else { return };
        if std::env::var("R2RACK_SSH_AGENT").is_err() {
            return;
        }
        let mut t = target(&dir, "client_key", None, Some(host_fingerprint(&dir)));
        t.auth = Auth::Agent;
        t.key_path = None;
        assert!(connect(&t).await.is_ok());
    }

    #[tokio::test]
    #[ignore]
    async fn real_server_lists_and_reads() {
        let Some(dir) = test_dir() else { return };
        let Ok(conn) = connect(&target(&dir, "client_key", None, Some(host_fingerprint(&dir)))).await else { panic!("connect") };
        let data = dir.join("data").to_string_lossy().into_owned();
        let root = read_folder(&conn, &data).await.unwrap();
        let names: Vec<_> = root.folders.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["logs", "site"]);
        let logs = read_folder(&conn, &format!("{data}/logs")).await.unwrap();
        // The link to a folder is listed as a folder, marked as a link.
        assert!(logs.folders.iter().any(|f| f.name == "site-link" && f.link));
        assert_eq!(logs.files.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["app.log"]);
        let site = read_folder(&conn, &format!("{data}/site")).await.unwrap();
        assert_eq!(site.files[0].name, "readme.txt");
        assert_eq!(site.files[0].size, 26);
        assert!(site.files[0].modified.is_some());
        assert!(matches!(read_folder(&conn, &format!("{data}/missing")).await, Err(AppError::Invalid(m)) if m.contains("doesn't exist")));
    }

    #[test]
    fn paths_join() {
        assert_eq!(join("/", "etc"), "/etc");
        assert_eq!(join("/home/ana", "site"), "/home/ana/site");
    }
}
