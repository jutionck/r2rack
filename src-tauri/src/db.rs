use std::path::Path;

use rusqlite::{Connection, OpenFlags, OptionalExtension};

use crate::error::AppResult;

/// Ordered schema migrations; index + 1 == `user_version` after applying.
const MIGRATIONS: &[&str] = &[
    // v1: account metadata. Secrets are NOT stored here (they live in the OS keychain).
    "CREATE TABLE accounts (
        id            TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        account_id    TEXT NOT NULL,
        access_key_id TEXT NOT NULL,
        color         TEXT NOT NULL,
        buckets       TEXT NOT NULL DEFAULT '[]',
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL
    );",
    // v2: whether an analytics token is in the keychain (the token itself never is here).
    "ALTER TABLE accounts ADD COLUMN has_analytics INTEGER NOT NULL DEFAULT 0;",
    // v3: app settings (e.g. whether AI assistants may use the MCP server). No secrets.
    "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    // v4: the transfer queue survives restarts. `job` is a JSON snapshot, `spec` the work
    // to resume (local paths and keys, never secrets); `job_done` lists finished items.
    "CREATE TABLE jobs (
        id         TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        job        TEXT NOT NULL,
        spec       TEXT
    );
    CREATE TABLE job_done (
        job_id TEXT NOT NULL,
        key    TEXT NOT NULL,
        PRIMARY KEY (job_id, key)
    ) WITHOUT ROWID;",
    // v5: your own servers over SSH. A password or key passphrase lives in the keychain
    // (user `server:<id>`); `host_key` is the trusted public fingerprint.
    "CREATE TABLE servers (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        host       TEXT NOT NULL,
        port       INTEGER NOT NULL DEFAULT 22,
        username   TEXT NOT NULL,
        auth       TEXT NOT NULL,
        key_path   TEXT,
        color      TEXT NOT NULL,
        start_dir  TEXT NOT NULL DEFAULT '',
        host_key   TEXT,
        has_secret INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );",
];

/// Setting key: AI assistants may read accounts through `r2rack mcp`.
pub const MCP_ENABLED: &str = "mcp_enabled";

pub fn open(path: &Path) -> AppResult<Connection> {
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&mut conn)?;
    Ok(conn)
}

/// For a second process (the MCP server) next to the running app: never writes or migrates.
pub fn open_read_only(path: &Path) -> AppResult<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.busy_timeout(std::time::Duration::from_secs(2))?;
    Ok(conn)
}

/// Missing key, or a database from before v3, reads as `None`.
pub fn get_setting(conn: &Connection, key: &str) -> AppResult<Option<String>> {
    match conn
        .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0))
        .optional()
    {
        Ok(v) => Ok(v),
        Err(rusqlite::Error::SqliteFailure(_, Some(msg))) if msg.contains("no such table") => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [key, value],
    )?;
    Ok(())
}

fn migrate(conn: &mut Connection) -> AppResult<()> {
    let current: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (i + 1) as i64)?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
pub fn open_in_memory() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    migrate(&mut conn).unwrap();
    conn
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_round_trip() {
        let conn = open_in_memory();
        assert_eq!(get_setting(&conn, MCP_ENABLED).unwrap(), None);
        set_setting(&conn, MCP_ENABLED, "1").unwrap();
        set_setting(&conn, MCP_ENABLED, "0").unwrap();
        assert_eq!(get_setting(&conn, MCP_ENABLED).unwrap().as_deref(), Some("0"));
    }

    #[test]
    fn settings_on_old_schema_read_as_unset() {
        let conn = Connection::open_in_memory().unwrap();
        assert_eq!(get_setting(&conn, MCP_ENABLED).unwrap(), None);
    }
}
