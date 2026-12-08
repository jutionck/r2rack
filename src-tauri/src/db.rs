use std::path::Path;

use rusqlite::Connection;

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
];

pub fn open(path: &Path) -> AppResult<Connection> {
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&mut conn)?;
    Ok(conn)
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
