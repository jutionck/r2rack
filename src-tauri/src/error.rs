use serde::{Serialize, Serializer};

/// Error returned to the frontend. Messages must never contain secrets.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Kesalahan database: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("Kesalahan keychain: {0}")]
    Keyring(#[from] keyring::Error),
    #[error("{0}")]
    Invalid(String),
    #[error("Akun tidak ditemukan")]
    NotFound,
    #[error("Secret untuk akun ini tidak ada di keychain. Edit akun dan isi ulang Secret Access Key.")]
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
