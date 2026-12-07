use serde::{Serialize, Serializer};

/// Error returned to the frontend. Messages must never contain secrets.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("Keychain error: {0}")]
    Keyring(#[from] keyring::Error),
    #[error("{0}")]
    Invalid(String),
    #[error("Account not found")]
    NotFound,
    #[error("The secret for this account is missing from the keychain. Edit the account and enter the Secret Access Key again.")]
    MissingSecret,
    #[error("{0}")]
    Other(String),
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

/// "1 bucket", "3 buckets": counts in user-facing messages.
pub fn count(n: impl Into<u64>, noun: &str) -> String {
    let n = n.into();
    format!("{n} {noun}{}", if n == 1 { "" } else { "s" })
}

#[cfg(test)]
mod tests {
    #[test]
    fn counts_pluralize() {
        assert_eq!(super::count(1u32, "file"), "1 file");
        assert_eq!(super::count(0u32, "file"), "0 files");
        assert_eq!(super::count(12u64, "bucket"), "12 buckets");
    }
}
