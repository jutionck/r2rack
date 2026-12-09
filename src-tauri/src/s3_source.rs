//! Other S3-compatible services (Amazon S3, MinIO, Wasabi, Backblaze B2, …) as a
//! migration source. Nothing about them goes into the accounts table.
//!
//! The Secret Access Key stays in memory after "Check connection". Only when a
//! migration starts is it written to the keychain (user `source:<id>`), so a paused
//! job can resume after a restart; the journal deletes it when the job is done,
//! canceled or cleared. The non-secret `SourceInfo` travels inside the job's spec.

use std::collections::HashMap;
use std::sync::Mutex;

use aws_sdk_s3::Client;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::accounts::Account;
use crate::error::{AppError, AppResult};
use crate::r2_client::{build_s3, classify};
use crate::secrets;

/// Where to read from; no secret, so it can be saved with a job.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub id: String,
    /// Empty means Amazon S3.
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    pub access_key_id: String,
    pub path_style: bool,
}

impl SourceInfo {
    /// Keychain user while a job needs it.
    pub fn secret_key(&self) -> String {
        format!("source:{}", self.id)
    }

    /// Short name for job rows: the endpoint's host, or "Amazon S3".
    pub fn display(&self) -> String {
        let host = self
            .endpoint
            .split("://")
            .last()
            .unwrap_or_default()
            .split('/')
            .next()
            .unwrap_or_default();
        if host.is_empty() { "Amazon S3".into() } else { host.to_string() }
    }

    /// Stands in for an r2rack account in job rows; the id never matches a real one.
    pub fn pseudo_account(&self) -> Account {
        Account {
            id: format!("s3:{}", self.id),
            name: self.display(),
            account_id: String::new(),
            access_key_id: self.access_key_id.clone(),
            color: String::new(),
            buckets: Vec::new(),
            has_analytics: false,
            created_at: 0,
            updated_at: 0,
        }
    }

    fn client(&self, secret: &str) -> Client {
        let endpoint = Some(self.endpoint.as_str()).filter(|e| !e.is_empty());
        // Amazon S3 itself uses virtual-hosted addressing.
        build_s3(endpoint, &self.region, &self.access_key_id, secret, self.path_style && endpoint.is_some())
    }
}

/// Form payload. No `Debug`, so the secret can't end up in logs.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInput {
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub path_style: bool,
}

/// Checked sources of this session: info, secret and client.
#[derive(Default)]
pub struct S3Sources(Mutex<HashMap<String, (SourceInfo, String, Client)>>);

fn normalize_endpoint(raw: &str) -> AppResult<String> {
    let e = raw.trim().trim_end_matches('/');
    if e.is_empty() {
        return Ok(String::new());
    }
    let e = if e.contains("://") { e.to_string() } else { format!("https://{e}") };
    if !(e.starts_with("https://") || e.starts_with("http://")) {
        return Err(AppError::Invalid("The endpoint must start with https://".into()));
    }
    Ok(e)
}

/// Check the bucket can be listed, then keep the source for this session.
#[tauri::command]
pub async fn check_s3_source(sources: State<'_, S3Sources>, input: SourceInput) -> AppResult<SourceInfo> {
    let bucket = input.bucket.trim().to_string();
    if bucket.is_empty() || input.access_key_id.trim().is_empty() || input.secret_access_key.is_empty() {
        return Err(AppError::Invalid("Enter the bucket, Access Key ID and Secret Access Key".into()));
    }
    let region = match input.region.trim() {
        "" => "us-east-1".to_string(),
        r => r.to_string(),
    };
    let info = SourceInfo {
        id: uuid::Uuid::new_v4().to_string(),
        endpoint: normalize_endpoint(&input.endpoint)?,
        region,
        bucket,
        access_key_id: input.access_key_id.trim().to_string(),
        path_style: input.path_style,
    };
    let client = info.client(&input.secret_access_key);
    client
        .list_objects_v2()
        .bucket(&info.bucket)
        .max_keys(1)
        .send()
        .await
        .map_err(|e| AppError::Other(classify(&e).message))?;
    sources
        .0
        .lock()
        .unwrap()
        .insert(info.id.clone(), (info.clone(), input.secret_access_key, client));
    Ok(info)
}

/// Client for a source checked this session, or one saved with a job.
pub fn client(app: &AppHandle, info: &SourceInfo) -> AppResult<Client> {
    if let Some((known, _, c)) = app.state::<S3Sources>().0.lock().unwrap().get(&info.id)
        && known == info
    {
        return Ok(c.clone());
    }
    let secret = secrets::get(&info.secret_key()).map_err(|_| {
        AppError::Invalid("The source's credentials are gone. Start the migration again from Migrate".into())
    })?;
    Ok(info.client(&secret))
}

/// A migration from this source starts: keep its secret in the keychain until the job ends.
pub fn persist(app: &AppHandle, info: &SourceInfo) -> AppResult<()> {
    let secret = app.state::<S3Sources>().0.lock().unwrap().get(&info.id).map(|(_, s, _)| s.clone());
    match secret {
        Some(s) => secrets::set(&info.secret_key(), &s),
        None => Err(AppError::Invalid("Check the source connection again".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoints_and_names() {
        assert_eq!(normalize_endpoint("").unwrap(), "");
        assert_eq!(normalize_endpoint("s3.wasabisys.com/").unwrap(), "https://s3.wasabisys.com");
        assert_eq!(normalize_endpoint("http://localhost:9000").unwrap(), "http://localhost:9000");
        assert!(normalize_endpoint("ftp://x").is_err());
        let mut info = SourceInfo {
            id: "1".into(),
            endpoint: "http://localhost:9000".into(),
            region: "us-east-1".into(),
            bucket: "b".into(),
            access_key_id: "k".into(),
            path_style: true,
        };
        assert_eq!(info.display(), "localhost:9000");
        info.endpoint.clear();
        assert_eq!(info.display(), "Amazon S3");
        assert_eq!(info.secret_key(), "source:1");
    }
}
