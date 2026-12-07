use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use aws_credential_types::Credentials;
use aws_sdk_s3::Client;
use aws_sdk_s3::config::timeout::TimeoutConfig;
use aws_sdk_s3::config::{BehaviorVersion, Region};
use aws_sdk_s3::error::{DisplayErrorContext, ProvideErrorMetadata, SdkError};

pub fn endpoint(account_id: &str) -> String {
    format!("https://{account_id}.r2.cloudflarestorage.com")
}

pub fn build(account_id: &str, access_key_id: &str, secret: &str) -> Client {
    let creds = Credentials::new(access_key_id, secret, None, None, "r2rack");
    let conf = aws_sdk_s3::Config::builder()
        .behavior_version(BehaviorVersion::latest())
        .region(Region::new("auto"))
        .endpoint_url(endpoint(account_id))
        .credentials_provider(creds)
        .force_path_style(true)
        .timeout_config(
            TimeoutConfig::builder()
                .connect_timeout(Duration::from_secs(10))
                // Waiting for response headers; body stalls are handled per chunk in transfer.
                .read_timeout(Duration::from_secs(30))
                .build(),
        )
        .build();
    Client::from_conf(conf)
}

/// Per-account client cache (keyed by local account id). Invalidate on edit/delete.
#[derive(Default)]
pub struct ClientCache(Mutex<HashMap<String, Client>>);

impl ClientCache {
    pub fn get(&self, id: &str) -> Option<Client> {
        self.0.lock().unwrap().get(id).cloned()
    }

    pub fn get_or_insert(&self, id: &str, make: impl FnOnce() -> Client) -> Client {
        let mut map = self.0.lock().unwrap();
        map.entry(id.to_string()).or_insert_with(make).clone()
    }

    pub fn invalidate(&self, id: &str) {
        self.0.lock().unwrap().remove(id);
    }
}

/// Classified S3 failure, with a user-facing (Indonesian) explanation.
pub struct S3Failure {
    pub code: Option<String>,
    pub message: String,
}

impl S3Failure {
    pub fn is_access_denied(&self) -> bool {
        self.code.as_deref() == Some("AccessDenied")
    }
}

pub fn classify<E, R>(err: &SdkError<E, R>) -> S3Failure
where
    E: ProvideErrorMetadata + std::error::Error + 'static,
    R: std::fmt::Debug,
{
    let code = err.code().map(str::to_string);
    let message = match code.as_deref() {
        Some("InvalidAccessKeyId") => "Access Key ID tidak dikenal oleh akun ini".into(),
        Some("SignatureDoesNotMatch") => "Secret Access Key salah".into(),
        Some("AccessDenied") => "Akses ditolak, token tidak punya izin untuk operasi ini".into(),
        Some("NoSuchBucket") => "Bucket tidak ditemukan".into(),
        Some("InvalidArgument") | Some("Unauthorized") => {
            "Kredensial ditolak. Periksa Account ID, Access Key ID, dan Secret.".into()
        }
        Some(c) => format!("{c}: {}", err.message().unwrap_or("")),
        None => match err {
            SdkError::TimeoutError(_) => "Koneksi timeout. Periksa koneksi internet dan Account ID.".into(),
            SdkError::DispatchFailure(_) => {
                "Gagal terhubung ke endpoint R2. Periksa koneksi internet dan Account ID.".into()
            }
            _ => format!("{}", DisplayErrorContext(err)),
        },
    };
    S3Failure { code, message }
}
