//! Single-object operations: metadata and preview. Downloads go through `transfer`.
//! HeadObject / GetObject are R2 Class B operations (cheap).

use std::collections::HashMap;
use std::time::Duration;

use aws_sdk_s3::presigning::PresigningConfig;
use serde::Serialize;
use tauri::AppHandle;

use aws_sdk_s3::Client;

use crate::accounts::account_client;
use crate::error::{AppError, AppResult};
use crate::r2_client::classify;

/// Max bytes fetched for a text preview.
const TEXT_PREVIEW_BYTES: i64 = 256 * 1024;
/// Presigned preview URLs are short-lived.
const PRESIGN_SECS: u64 = 15 * 60;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectMeta {
    pub key: String,
    pub size: i64,
    pub content_type: Option<String>,
    pub cache_control: Option<String>,
    pub content_disposition: Option<String>,
    pub content_encoding: Option<String>,
    pub content_language: Option<String>,
    pub last_modified: Option<i64>,
    pub etag: Option<String>,
    pub metadata: HashMap<String, String>,
}

#[tauri::command]
pub async fn head_object(app: AppHandle, id: String, bucket: String, key: String) -> AppResult<ObjectMeta> {
    let (_, client) = account_client(app, id).await?;
    head(&client, &bucket, key).await
}

pub async fn head(client: &Client, bucket: &str, key: String) -> AppResult<ObjectMeta> {
    let out = client
        .head_object()
        .bucket(bucket)
        .key(&key)
        .send()
        .await
        .map_err(|e| AppError::Other(classify(&e).message))?;
    Ok(ObjectMeta {
        key,
        size: out.content_length().unwrap_or(0),
        content_type: out.content_type().map(str::to_string),
        cache_control: out.cache_control().map(str::to_string),
        content_disposition: out.content_disposition().map(str::to_string),
        content_encoding: out.content_encoding().map(str::to_string),
        content_language: out.content_language().map(str::to_string),
        last_modified: out
            .last_modified()
            .map(|d| d.secs() * 1000 + i64::from(d.subsec_nanos() / 1_000_000)),
        etag: out.e_tag().map(|e| e.trim_matches('"').to_string()),
        metadata: out.metadata().cloned().unwrap_or_default(),
    })
}

/// Short-lived signed GET URL, used by <img>/<video>/<iframe> for previews.
/// Contains a signature, not the secret itself.
#[tauri::command]
pub async fn presign_object(
    app: AppHandle,
    id: String,
    bucket: String,
    key: String,
    content_type: Option<String>,
) -> AppResult<String> {
    let (_, client) = account_client(app, id).await?;
    let req = client
        .get_object()
        .bucket(&bucket)
        .key(&key)
        .response_content_disposition("inline")
        // The preview decides the type (e.g. a PDF shown in an iframe), so an uploader's
        // stored Content-Type can't turn it into active content.
        .set_response_content_type(content_type)
        .presigned(presign_config(PRESIGN_SECS)?)
        .await
        .map_err(|e| AppError::Other(classify(&e).message))?;
    Ok(req.uri().to_string())
}

fn presign_config(secs: u64) -> AppResult<PresigningConfig> {
    PresigningConfig::expires_in(Duration::from_secs(secs)).map_err(|e| AppError::Other(e.to_string()))
}

/// Signed GET URL with the object's own headers, for sharing.
pub async fn presign_get(client: &Client, bucket: &str, key: &str, secs: u64) -> AppResult<String> {
    let req = client
        .get_object()
        .bucket(bucket)
        .key(key)
        .presigned(presign_config(secs)?)
        .await
        .map_err(|e| AppError::Other(classify(&e).message))?;
    Ok(req.uri().to_string())
}

/// Longest a share link can work: SigV4 presigned URLs are limited to 7 days.
const SHARE_MAX_SECS: u64 = 7 * 24 * 3600;

/// A download link anyone can use until it expires (signed locally, no request to R2).
#[tauri::command]
pub async fn create_share_link(app: AppHandle, id: String, bucket: String, key: String, secs: u64) -> AppResult<String> {
    let (_, client) = account_client(app, id).await?;
    presign_get(&client, &bucket, &key, secs.clamp(60, SHARE_MAX_SECS)).await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextPreview {
    pub text: String,
    pub truncated: bool,
}

#[tauri::command]
pub async fn preview_text(app: AppHandle, id: String, bucket: String, key: String) -> AppResult<TextPreview> {
    let (_, client) = account_client(app, id).await?;
    text(&client, &bucket, &key).await
}

/// First 256 KB of an object as text; refuses binary content.
pub async fn text(client: &Client, bucket: &str, key: &str) -> AppResult<TextPreview> {
    let out = client
        .get_object()
        .bucket(bucket)
        .key(key)
        .range(format!("bytes=0-{}", TEXT_PREVIEW_BYTES - 1))
        .send()
        .await
        .map_err(|e| AppError::Other(classify(&e).message))?;
    // "bytes 0-262143/12345678" → total size after '/'.
    let total = out
        .content_range()
        .and_then(|r| r.rsplit('/').next())
        .and_then(|t| t.parse::<i64>().ok());
    let bytes = out
        .body
        .collect()
        .await
        .map_err(|e| AppError::Other(format!("Could not read the file: {e}")))?
        .into_bytes();
    if bytes.iter().take(8192).any(|&b| b == 0) {
        return Err(AppError::Other("Binary file, can't be shown as text".into()));
    }
    Ok(TextPreview {
        text: String::from_utf8_lossy(&bytes).into_owned(),
        truncated: total.is_some_and(|t| t > bytes.len() as i64),
    })
}
