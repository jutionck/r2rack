//! One-click setup of `r2rack mcp` in AI clients (Claude Code, Codex, Cursor, …).
//!
//! The webview only passes a client id; every path is decided here. Connect adds or
//! replaces only the `r2rack` entry, keeps the client's other settings and key order,
//! saves the original file once as `<file>.r2rack-backup`, and writes atomically.
//! Claude Code is configured through its own CLI, because it rewrites ~/.claude.json
//! while it runs.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use serde_json::{Map, Value, json};
use toml_edit::{DocumentMut, Item, Table, value};

use crate::error::{AppError, AppResult};
use crate::mcp::command_path;

const NAME: &str = "r2rack";

#[derive(Clone, Copy, PartialEq, Debug)]
enum Format {
    /// `{ "<key>": { "r2rack": { "command": …, "args": ["mcp"] } } }`
    Standard(&'static str),
    /// VS Code: `{ "servers": { "r2rack": { "type": "stdio", … } } }`
    VsCode,
    /// OpenCode: `{ "mcp": { "r2rack": { "type": "local", "command": [cmd, "mcp"] } } }`
    OpenCode,
    /// Codex: `[mcp_servers.r2rack]` in TOML.
    Codex,
    /// Claude Code: `claude mcp add/remove --scope user`.
    ClaudeCli,
}

struct Client {
    id: &'static str,
    name: &'static str,
    /// Present when the client is installed.
    marker: Option<PathBuf>,
    file: Option<PathBuf>,
    format: Format,
    /// What to do after connecting.
    restart: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientStatus {
    pub id: &'static str,
    pub name: &'static str,
    /// "connected" | "outdated" (points at another r2rack path) | "available" | "missing" | "error"
    pub state: &'static str,
    pub detail: Option<String>,
    pub config_path: Option<String>,
    pub restart: &'static str,
}

fn home() -> Option<PathBuf> {
    dirs::home_dir()
}

fn clients() -> Vec<Client> {
    let home = home();
    let h = |p: &str| home.as_ref().map(|h| h.join(p));
    let cfg = |p: &str| dirs::config_dir().map(|c| c.join(p));
    vec![
        Client {
            id: "claude-code",
            name: "Claude Code",
            marker: claude_cli(),
            file: h(".claude.json"),
            format: Format::ClaudeCli,
            restart: "Start a new Claude Code session",
        },
        Client {
            id: "claude-desktop",
            name: "Claude Desktop",
            marker: cfg("Claude"),
            file: cfg("Claude/claude_desktop_config.json"),
            format: Format::Standard("mcpServers"),
            restart: "Quit and reopen Claude Desktop",
        },
        Client {
            id: "codex",
            name: "Codex",
            marker: h(".codex"),
            file: h(".codex/config.toml"),
            format: Format::Codex,
            restart: "Start a new Codex session",
        },
        Client {
            id: "opencode",
            name: "OpenCode",
            marker: h(".config/opencode"),
            file: h(".config/opencode/opencode.json"),
            format: Format::OpenCode,
            restart: "Restart OpenCode",
        },
        Client {
            id: "cursor",
            name: "Cursor",
            marker: h(".cursor"),
            file: h(".cursor/mcp.json"),
            format: Format::Standard("mcpServers"),
            restart: "Restart Cursor",
        },
        Client {
            id: "gemini",
            name: "Gemini CLI",
            marker: h(".gemini"),
            file: h(".gemini/settings.json"),
            format: Format::Standard("mcpServers"),
            restart: "Start a new Gemini CLI session",
        },
        Client {
            id: "windsurf",
            name: "Windsurf",
            marker: h(".codeium/windsurf"),
            file: h(".codeium/windsurf/mcp_config.json"),
            format: Format::Standard("mcpServers"),
            restart: "Restart Windsurf",
        },
        Client {
            id: "vscode",
            name: "VS Code",
            marker: cfg("Code/User"),
            file: cfg("Code/User/mcp.json"),
            format: Format::VsCode,
            restart: "Reload VS Code",
        },
    ]
}

/// GUI apps don't get the shell's PATH on macOS, so look in the usual places first.
fn claude_cli() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "claude.exe" } else { "claude" };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(h) = home() {
        candidates.push(h.join(".local/bin").join(exe));
        candidates.push(h.join(".claude/local").join(exe));
        candidates.push(h.join(".npm-global/bin").join(exe));
        candidates.push(h.join(".bun/bin").join(exe));
        if cfg!(windows) {
            candidates.push(h.join("AppData/Roaming/npm/claude.cmd"));
        }
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin").join(exe));
    candidates.push(PathBuf::from("/usr/local/bin").join(exe));
    if let Some(p) = candidates.into_iter().find(|p| p.is_file()) {
        return Some(p);
    }
    #[cfg(unix)]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
        let out = Command::new(shell).args(["-lc", "command -v claude"]).output().ok()?;
        let p = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
        if out.status.success() && p.is_file() {
            return Some(p);
        }
    }
    None
}

fn find(id: &str) -> AppResult<Client> {
    clients()
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| AppError::Invalid("Unknown client".into()))
}

// ---------- reading ----------

/// The command currently set for r2rack in this config text, if any.
fn current_command(format: Format, text: &str) -> Result<Option<String>, String> {
    if text.trim().is_empty() {
        return Ok(None);
    }
    if format == Format::Codex {
        let doc: DocumentMut = text.parse().map_err(|_| "config.toml couldn't be read".to_string())?;
        return Ok(doc
            .get("mcp_servers")
            .and_then(|t| t.get(NAME))
            .and_then(|t| t.get("command"))
            .and_then(|c| c.as_str())
            .map(str::to_string));
    }
    let root: Value = serde_json::from_str(text)
        .map_err(|_| "The file has comments or isn't plain JSON, so add r2rack by hand".to_string())?;
    let key = match format {
        Format::Standard(k) => k,
        Format::VsCode => "servers",
        Format::OpenCode => "mcp",
        Format::ClaudeCli => "mcpServers",
        Format::Codex => unreachable!(),
    };
    let entry = match root.get(key).and_then(|s| s.get(NAME)) {
        Some(e) => e,
        None => return Ok(None),
    };
    let command = match format {
        Format::OpenCode => entry.get("command").and_then(|c| c.get(0)),
        _ => entry.get("command"),
    };
    Ok(Some(command.and_then(Value::as_str).unwrap_or_default().to_string()))
}

fn status(c: &Client, command: &str) -> ClientStatus {
    let mut s = ClientStatus {
        id: c.id,
        name: c.name,
        state: "available",
        detail: None,
        config_path: c.file.as_ref().map(|f| f.to_string_lossy().into_owned()),
        restart: c.restart,
    };
    if !c.marker.as_ref().is_some_and(|m| m.exists()) {
        s.state = "missing";
        return s;
    }
    if c.format == Format::OpenCode
        && let Some(f) = &c.file
        && !f.exists()
        && f.with_extension("jsonc").exists()
    {
        s.state = "error";
        s.detail = Some("OpenCode uses opencode.jsonc here, so add r2rack by hand".into());
        return s;
    }
    let text = c.file.as_ref().and_then(|f| fs::read_to_string(f).ok()).unwrap_or_default();
    match current_command(c.format, &text) {
        Ok(None) => {}
        Ok(Some(cmd)) if cmd == command => s.state = "connected",
        Ok(Some(_)) => {
            s.state = "outdated";
            s.detail = Some("Set up with another copy of r2rack".into());
        }
        Err(e) => {
            s.state = "error";
            s.detail = Some(e);
        }
    }
    s
}

// ---------- writing ----------

fn entry(format: Format, command: &str) -> Value {
    match format {
        Format::VsCode => json!({ "type": "stdio", "command": command, "args": ["mcp"] }),
        Format::OpenCode => json!({ "type": "local", "command": [command, "mcp"], "enabled": true }),
        _ => json!({ "command": command, "args": ["mcp"] }),
    }
}

/// New config text with r2rack set (`Some`) or removed (`None`). Other content is kept.
fn edit(format: Format, text: &str, command: Option<&str>) -> AppResult<String> {
    if format == Format::Codex {
        let mut doc: DocumentMut = if text.trim().is_empty() {
            DocumentMut::new()
        } else {
            text.parse().map_err(|_| AppError::Other("config.toml couldn't be read".into()))?
        };
        if !doc.contains_key("mcp_servers") {
            let mut t = Table::new();
            t.set_implicit(true);
            doc.insert("mcp_servers", Item::Table(t));
        }
        let servers = doc["mcp_servers"]
            .as_table_mut()
            .ok_or_else(|| AppError::Other("mcp_servers in config.toml isn't a table".into()))?;
        match command {
            Some(cmd) => {
                let mut t = Table::new();
                t.insert("command", value(cmd));
                let mut args = toml_edit::Array::new();
                args.push("mcp");
                t.insert("args", value(args));
                servers.insert(NAME, Item::Table(t));
            }
            None => {
                servers.remove(NAME);
            }
        }
        return Ok(doc.to_string());
    }

    let mut root: Value = if text.trim().is_empty() {
        Value::Object(Map::new())
    } else {
        serde_json::from_str(text).map_err(|_| {
            AppError::Other("The file has comments or isn't plain JSON, so add r2rack by hand".into())
        })?
    };
    let obj = root
        .as_object_mut()
        .ok_or_else(|| AppError::Other("The config file isn't a JSON object".into()))?;
    let key = match format {
        Format::Standard(k) => k,
        Format::VsCode => "servers",
        Format::OpenCode => "mcp",
        Format::Codex | Format::ClaudeCli => unreachable!(),
    };
    match command {
        Some(cmd) => {
            let servers = obj.entry(key).or_insert_with(|| Value::Object(Map::new()));
            let servers = servers
                .as_object_mut()
                .ok_or_else(|| AppError::Other(format!("\"{key}\" in the config isn't an object")))?;
            servers.insert(NAME.into(), entry(format, cmd));
        }
        None => {
            if let Some(servers) = obj.get_mut(key).and_then(Value::as_object_mut) {
                servers.remove(NAME);
            }
        }
    }
    let mut out = serde_json::to_string_pretty(&root).map_err(|e| AppError::Other(e.to_string()))?;
    out.push('\n');
    Ok(out)
}

fn write_atomic(path: &Path, text: &str) -> AppResult<()> {
    let io = |e: std::io::Error| AppError::Other(format!("Could not write {}: {e}", path.display()));
    if path.exists() {
        let backup = PathBuf::from(format!("{}.r2rack-backup", path.display()));
        if !backup.exists() {
            fs::copy(path, &backup).map_err(io)?;
        }
    } else if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(io)?;
    }
    let tmp = PathBuf::from(format!("{}.r2rack-tmp", path.display()));
    fs::write(&tmp, text).map_err(io)?;
    fs::rename(&tmp, path).map_err(io)
}

fn run_claude(cli: &Path, args: &[&str]) -> AppResult<()> {
    let out = Command::new(cli)
        .args(args)
        .output()
        .map_err(|e| AppError::Other(format!("Could not run Claude Code: {e}")))?;
    if out.status.success() {
        return Ok(());
    }
    let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Err(AppError::Other(if msg.is_empty() { "Claude Code refused the change".into() } else { msg }))
}

fn apply(c: &Client, command: Option<&str>) -> AppResult<()> {
    if !c.marker.as_ref().is_some_and(|m| m.exists()) {
        return Err(AppError::Invalid(format!("{} isn't installed", c.name)));
    }
    if c.format == Format::ClaudeCli {
        let cli = c.marker.as_ref().unwrap();
        // Remove first so a changed path is replaced; it fails harmlessly when absent.
        let _ = run_claude(cli, &["mcp", "remove", "--scope", "user", NAME]);
        if let Some(cmd) = command {
            run_claude(cli, &["mcp", "add", "--scope", "user", NAME, "--", cmd, "mcp"])?;
        }
        return Ok(());
    }
    let file = c.file.as_ref().ok_or_else(|| AppError::Other("No config location".into()))?;
    let text = fs::read_to_string(file).unwrap_or_default();
    if command.is_none() && text.trim().is_empty() {
        return Ok(());
    }
    write_atomic(file, &edit(c.format, &text, command)?)
}

/// After the app moved or was reinstalled elsewhere, point clients that were already
/// connected at this copy. Release builds only, so a dev build never takes them over.
pub fn refresh_outdated() {
    if cfg!(debug_assertions) {
        return;
    }
    let Ok(command) = command_path() else { return };
    for c in clients() {
        // Claude Code needs its CLI; leave it to the Update button.
        if c.format != Format::ClaudeCli && status(&c, &command).state == "outdated" {
            let _ = apply(&c, Some(&command));
        }
    }
}

// ---------- commands ----------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| AppError::Other(e.to_string()))?
}

#[tauri::command]
pub async fn list_mcp_clients() -> AppResult<Vec<ClientStatus>> {
    blocking(|| {
        let command = command_path()?;
        Ok(clients().iter().map(|c| status(c, &command)).collect())
    })
    .await
}

#[tauri::command]
pub async fn connect_mcp_client(id: String) -> AppResult<ClientStatus> {
    blocking(move || {
        let command = command_path()?;
        let c = find(&id)?;
        apply(&c, Some(&command))?;
        Ok(status(&c, &command))
    })
    .await
}

#[tauri::command]
pub async fn disconnect_mcp_client(id: String) -> AppResult<ClientStatus> {
    blocking(move || {
        let command = command_path()?;
        let c = find(&id)?;
        apply(&c, None)?;
        Ok(status(&c, &command))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const CMD: &str = "/Applications/r2rack.app/Contents/MacOS/r2rack";

    #[test]
    fn json_keeps_other_servers_and_order() {
        let text = r#"{"theme":"dark","mcpServers":{"other":{"command":"x"}},"z":1}"#;
        let out = edit(Format::Standard("mcpServers"), text, Some(CMD)).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["mcpServers"]["other"]["command"], "x");
        assert_eq!(v["mcpServers"]["r2rack"]["args"][0], "mcp");
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["theme", "mcpServers", "z"]);
        assert_eq!(current_command(Format::Standard("mcpServers"), &out).unwrap().as_deref(), Some(CMD));

        let removed = edit(Format::Standard("mcpServers"), &out, None).unwrap();
        assert_eq!(current_command(Format::Standard("mcpServers"), &removed).unwrap(), None);
        assert!(removed.contains("\"other\""));
    }

    #[test]
    fn json_from_empty_and_formats() {
        let out = edit(Format::OpenCode, "", Some(CMD)).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["mcp"]["r2rack"]["command"][0], CMD);
        assert_eq!(current_command(Format::OpenCode, &out).unwrap().as_deref(), Some(CMD));

        let out = edit(Format::VsCode, "{}", Some(CMD)).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["servers"]["r2rack"]["type"], "stdio");
    }

    #[test]
    fn json_with_comments_is_refused() {
        let text = "{ // my config\n \"mcpServers\": {} }";
        assert!(edit(Format::Standard("mcpServers"), text, Some(CMD)).is_err());
        assert!(current_command(Format::Standard("mcpServers"), text).is_err());
    }

    #[test]
    fn toml_keeps_comments_and_other_tables() {
        let text = "# my codex config\nmodel = \"gpt\"\n\n[mcp_servers.node]\ncommand = \"node\"\n";
        let out = edit(Format::Codex, text, Some(CMD)).unwrap();
        assert!(out.starts_with("# my codex config\nmodel = \"gpt\""));
        assert!(out.contains("[mcp_servers.node]"));
        assert!(out.contains("[mcp_servers.r2rack]"));
        assert_eq!(current_command(Format::Codex, &out).unwrap().as_deref(), Some(CMD));

        let removed = edit(Format::Codex, &out, None).unwrap();
        assert!(!removed.contains("r2rack"));
        assert!(removed.contains("[mcp_servers.node]"));

        let fresh = edit(Format::Codex, "", Some(CMD)).unwrap();
        assert!(fresh.contains("[mcp_servers.r2rack]"), "{fresh}");
    }

    /// Read-only look at this machine: `cargo test detects_local_clients -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn detects_local_clients() {
        for c in clients() {
            let s = status(&c, CMD);
            println!("{:15} {:10} {:?} {:?}", s.name, s.state, s.detail, c.marker);
        }
    }

    #[test]
    fn atomic_write_keeps_one_backup() {
        let dir = std::env::temp_dir().join(format!("r2rack-mcp-{}", uuid::Uuid::new_v4()));
        let file = dir.join("sub/config.json");
        write_atomic(&file, "{}\n").unwrap();
        assert!(!dir.join("sub/config.json.r2rack-backup").exists());
        write_atomic(&file, "{\"a\":1}\n").unwrap();
        write_atomic(&file, "{\"a\":2}\n").unwrap();
        assert_eq!(fs::read_to_string(dir.join("sub/config.json.r2rack-backup")).unwrap(), "{}\n");
        assert_eq!(fs::read_to_string(&file).unwrap(), "{\"a\":2}\n");
        fs::remove_dir_all(dir).unwrap();
    }
}
