//! Single-object operations: metadata, preview, download.
//! HeadObject / GetObject are R2 Class B operations (cheap).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use aws_sdk_s3::presigning::PresigningConfig;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;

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
    pub last_modified: Option<i64>,
    pub etag: Option<String>,
    pub metadata: HashMap<String, String>,
}

#[tauri::command]
pub async fn head_object(app: AppHandle, id: String, bucket: String, key: String) -> AppResult<ObjectMeta> {
    let (_, client) = account_client(app, id).await?;
    let out = client
        .head_object()
        .bucket(&bucket)
        .key(&key)
        .send()
        .await
        .map_err(|e| AppError::Other(classify(&e).message))?;
    Ok(ObjectMeta {
        key,
        size: out.content_length().unwrap_or(0),
        content_type: out.content_type().map(str::to_string),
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
pub async fn presign_object(app: AppHandle, id: String, bucket: String, key: String) -> AppResult<String> {
    let (_, client) = account_client(app, id).await?;
    let cfg = PresigningConfig::expires_in(Duration::from_secs(PRESIGN_SECS))
        .map_err(|e| AppError::Other(e.to_string()))?;
    let req = client
        .get_object()
        .bucket(&bucket)
        .key(&key)
        .response_content_disposition("inline")
        .presigned(cfg)
        .await
        .map_err(|e| AppError::Other(classify(&e).message))?;
    Ok(req.uri().to_string())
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
    let out = client
        .get_object()
        .bucket(&bucket)
        .key(&key)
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
        .map_err(|e| AppError::Other(format!("Gagal membaca isi file: {e}")))?
        .into_bytes();
    if bytes.iter().take(8192).any(|&b| b == 0) {
        return Err(AppError::Other("File biner — tidak bisa ditampilkan sebagai teks.".into()));
    }
    Ok(TextPreview {
        text: String::from_utf8_lossy(&bytes).into_owned(),
        truncated: total.is_some_and(|t| t > bytes.len() as i64),
    })
}

// ---------- download ----------

/// Cancellation flags for running downloads, keyed by transfer id.
#[derive(Default)]
pub struct Downloads(Mutex<HashMap<String, Arc<AtomicBool>>>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    transfer_id: String,
    received: u64,
    total: u64,
}

/// Stream an object straight to `dest` (via `dest.part`, renamed on success).
/// Emits `download-progress` events (throttled) while running.
#[tauri::command]
pub async fn download_object(
    app: AppHandle,
    downloads: State<'_, Downloads>,
    transfer_id: String,
    id: String,
    bucket: String,
    key: String,
    dest: PathBuf,
) -> AppResult<()> {
    let cancel = Arc::new(AtomicBool::new(false));
    downloads.0.lock().unwrap().insert(transfer_id.clone(), cancel.clone());
    let result = run_download(&app, &transfer_id, &cancel, id, bucket, key, &dest).await;
    downloads.0.lock().unwrap().remove(&transfer_id);
    result
}

#[tauri::command]
pub fn cancel_download(downloads: State<'_, Downloads>, transfer_id: String) {
    if let Some(flag) = downloads.0.lock().unwrap().get(&transfer_id) {
        flag.store(true, Ordering::Relaxed);
    }
}

async fn run_download(
    app: &AppHandle,
    transfer_id: &str,
    cancel: &AtomicBool,
    id: String,
    bucket: String,
    key: String,
    dest: &PathBuf,
) -> AppResult<()> {
    let (_, client) = account_client(app.clone(), id).await?;
    let mut out = client
        .get_object()
        .bucket(&bucket)
        .key(&key)
        .send()
        .await
        .map_err(|e| AppError::Other(classify(&e).message))?;
    let total = out.content_length().unwrap_or(0).max(0) as u64;

    let mut part = dest.clone().into_os_string();
    part.push(".part");
    let part = PathBuf::from(part);

    let io = |e: std::io::Error| AppError::Other(format!("Gagal menulis file: {e}"));
    let mut file = tokio::fs::File::create(&part).await.map_err(io)?;

    let emit = |received: u64| {
        let _ = app.emit(
            "download-progress",
            Progress { transfer_id: transfer_id.to_string(), received, total },
        );
    };

    let mut received = 0u64;
    let mut last_emit = Instant::now();
    let streamed: AppResult<()> = async {
        while let Some(chunk) = out
            .body
            .try_next()
            .await
            .map_err(|e| AppError::Other(format!("Koneksi terputus: {e}")))?
        {
            if cancel.load(Ordering::Relaxed) {
                return Err(AppError::Other("Dibatalkan.".into()));
            }
            file.write_all(&chunk).await.map_err(io)?;
            received += chunk.len() as u64;
            if last_emit.elapsed() >= Duration::from_millis(100) {
                emit(received);
                last_emit = Instant::now();
            }
        }
        file.flush().await.map_err(io)?;
        Ok(())
    }
    .await;

    drop(file);
    if let Err(e) = streamed {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(e);
    }
    tokio::fs::rename(&part, dest).await.map_err(io)?;
    emit(received);
    Ok(())
}
