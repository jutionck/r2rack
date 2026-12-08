//! Secret Access Keys live only in the OS keychain (macOS Keychain,
//! Windows Credential Manager, Secret Service on Linux), as does the optional
//! analytics API token (user `<account uuid>:analytics`).

use keyring::Entry;

use crate::error::{AppError, AppResult};

const SERVICE: &str = "dev.r2rack.app";

/// Keychain user for an account's optional Cloudflare analytics token.
pub fn analytics_key(id: &str) -> String {
    format!("{id}:analytics")
}

fn entry(id: &str) -> AppResult<Entry> {
    Ok(Entry::new(SERVICE, id)?)
}

pub fn set(id: &str, secret: &str) -> AppResult<()> {
    entry(id)?.set_password(secret)?;
    Ok(())
}

pub fn get(id: &str) -> AppResult<String> {
    match entry(id)?.get_password() {
        Ok(s) => Ok(s),
        Err(keyring::Error::NoEntry) => Err(AppError::MissingSecret),
        Err(e) => Err(e.into()),
    }
}

pub fn delete(id: &str) -> AppResult<()> {
    match entry(id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.into()),
    }
}

#[cfg(test)]
mod tests {
    /// Touches the real OS keychain; run with `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn keychain_roundtrip() {
        let id = "r2rack-test-entry";
        super::set(id, "value-1").unwrap();
        assert_eq!(super::get(id).unwrap(), "value-1");
        super::set(id, "value-2").unwrap();
        assert_eq!(super::get(id).unwrap(), "value-2");
        super::delete(id).unwrap();
        assert!(matches!(super::get(id), Err(crate::error::AppError::MissingSecret)));
        super::delete(id).unwrap(); // idempotent
    }
}
