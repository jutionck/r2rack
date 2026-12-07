//! Download jobs: single file, folder sync, and streaming ZIP (STORE).

use std::collections::HashSet;
use std::future::Future;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use async_zip::tokio::write::ZipFileWriter;
use async_zip::{Compression, ZipDateTime, ZipDateTimeBuilder, ZipEntryBuilder};
use aws_sdk_s3::Client;
use aws_sdk_s3::error::{ProvideErrorMetadata, SdkError};
use futures_lite::io::AsyncWriteExt as _;
use tokio::io::AsyncWriteExt as _;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::paths;
use super::{DownloadRequest, JobCtx, Mode, Status};
use crate::error::{AppError, AppResult};
use crate::r2_client::classify;

const ATTEMPTS: u32 = 3;

pub struct Entry {
    key: String,
    parts: Vec<String>,
    size: u64,
    etag: Option<String>,
    modified: Option<i64>,
}

enum Fail {
    Canceled,
    Retryable(String),
    Fatal(String),
}

fn sdk_fail<E, R>(e: &SdkError<E, R>) -> Fail
where
    E: ProvideErrorMetadata + std::error::Error + 'static,
    R: std::fmt::Debug,
{
    let f = classify(e);
    match f.code.as_deref() {
        None | Some("InternalError" | "SlowDown" | "ServiceUnavailable" | "RequestTimeout") => {
            Fail::Retryable(f.message)
        }
        _ => Fail::Fatal(f.message),
    }
}

fn io_fail(e: std::io::Error) -> Fail {
    Fail::Fatal(format!("Gagal menulis file: {e}"))
}

fn io_err(e: std::io::Error) -> AppError {
    AppError::Other(format!("Gagal menulis file: {e}"))
}

fn part_path(p: &Path) -> PathBuf {
    let mut s = p.as_os_str().to_owned();
    s.push(".part");
    PathBuf::from(s)
}

fn millis(dt: &aws_sdk_s3::primitives::DateTime) -> i64 {
    dt.secs() * 1000 + i64::from(dt.subsec_nanos() / 1_000_000)
}

pub async fn run(
    ctx: &Arc<JobCtx>,
    client: &Client,
    file_slots: Arc<Semaphore>,
    req: &DownloadRequest,
) -> AppResult<()> {
    ctx.update(|j| j.status = Status::Listing);
    let entries = enumerate(ctx, client, req).await?;
    if ctx.canceled() {
        return Ok(());
    }
    if entries.is_empty() {
        return Err(AppError::Other("Tidak ada file untuk diunduh.".into()));
    }
    ctx.update(|j| j.status = Status::Running);
    let dest = Path::new(&req.dest);
    match req.mode {
        Mode::File => run_file(ctx, client, file_slots, &req.bucket, &entries[0], dest).await,
        Mode::Folder => run_folder(ctx, client, file_slots, &req.bucket, entries, dest).await,
        Mode::Zip => run_zip(ctx, client, file_slots, &req.bucket, entries, dest).await,
    }
}

/// Expand selections (keys and recursive prefixes) into a flat, de-duplicated file list.
async fn enumerate(ctx: &JobCtx, client: &Client, req: &DownloadRequest) -> AppResult<Vec<Entry>> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut push = |key: &str, size: i64, etag: Option<&str>, modified: Option<i64>| {
        if !seen.insert(key.to_string()) {
            return;
        }
        let parts = if req.mode == Mode::File {
            Vec::new()
        } else {
            match paths::relative(key, &req.base_prefix, req.wrap.as_deref()) {
                Some(p) => p,
                None => return,
            }
        };
        let size = size.max(0) as u64;
        ctx.update(|j| {
            j.files_total += 1;
            j.bytes_total += size;
        });
        out.push(Entry {
            key: key.to_string(),
            parts,
            size,
            etag: etag.map(|e| e.trim_matches('"').to_ascii_lowercase()),
            modified,
        });
    };

    for sel in &req.selections {
        if sel.is_empty() || sel.ends_with('/') {
            let mut token: Option<String> = None;
            loop {
                if ctx.canceled() {
                    return Ok(out);
                }
                let page = client
                    .list_objects_v2()
                    .bucket(&req.bucket)
                    .prefix(sel)
                    .set_continuation_token(token.take())
                    .send()
                    .await
                    .map_err(|e| AppError::Other(classify(&e).message))?;
                for o in page.contents() {
                    let Some(key) = o.key() else { continue };
                    if key.ends_with('/') {
                        continue; // folder marker
                    }
                    push(key, o.size().unwrap_or(0), o.e_tag(), o.last_modified().map(millis));
                }
                match page.next_continuation_token() {
                    Some(t) if page.is_truncated() == Some(true) => token = Some(t.to_string()),
                    _ => break,
                }
            }
        } else {
            let h = client
                .head_object()
                .bucket(&req.bucket)
                .key(sel)
                .send()
                .await
                .map_err(|e| AppError::Other(format!("{sel}: {}", classify(&e).message)))?;
            push(sel, h.content_length().unwrap_or(0), h.e_tag(), h.last_modified().map(millis));
        }
    }
    Ok(out)
}

/// One attempt: stream object to `path` via `path.part`. Progress is rolled back on failure.
async fn fetch_to_file(ctx: &JobCtx, client: &Client, bucket: &str, key: &str, path: &Path) -> Result<(), Fail> {
    let mut out = client
        .get_object()
        .bucket(bucket)
        .key(key)
        .send()
        .await
        .map_err(|e| sdk_fail(&e))?;
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(io_fail)?;
    }
    let part = part_path(path);
    let mut file = tokio::fs::File::create(&part).await.map_err(io_fail)?;
    let mut written: i64 = 0;
    let streamed: Result<(), Fail> = async {
        while let Some(chunk) = out
            .body
            .try_next()
            .await
            .map_err(|e| Fail::Retryable(format!("Koneksi terputus: {e}")))?
        {
            if ctx.canceled() {
                return Err(Fail::Canceled);
            }
            file.write_all(&chunk).await.map_err(io_fail)?;
            written += chunk.len() as i64;
            ctx.add_bytes(chunk.len() as i64);
        }
        file.flush().await.map_err(io_fail)
    }
    .await;
    drop(file);
    match streamed {
        Ok(()) => tokio::fs::rename(&part, path).await.map_err(io_fail),
        Err(e) => {
            ctx.add_bytes(-written);
            let _ = tokio::fs::remove_file(&part).await;
            Err(e)
        }
    }
}

async fn with_retry<F, Fut>(ctx: &JobCtx, mut attempt_fn: F) -> Result<(), Fail>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<(), Fail>>,
{
    let mut attempt = 0;
    loop {
        attempt += 1;
        match attempt_fn().await {
            Err(Fail::Retryable(_)) if attempt < ATTEMPTS && !ctx.canceled() => {
                tokio::time::sleep(Duration::from_secs(1 << attempt)).await; // 2s, 4s
            }
            r => return r,
        }
    }
}

async fn run_file(
    ctx: &Arc<JobCtx>,
    client: &Client,
    file_slots: Arc<Semaphore>,
    bucket: &str,
    e: &Entry,
    dest: &Path,
) -> AppResult<()> {
    let _permit = file_slots.acquire_owned().await;
    match with_retry(ctx, || fetch_to_file(ctx, client, bucket, &e.key, dest)).await {
        Ok(()) => {
            ctx.update(|j| j.files_done += 1);
            Ok(())
        }
        Err(Fail::Canceled) => Ok(()),
        Err(Fail::Retryable(m) | Fail::Fatal(m)) => Err(AppError::Other(m)),
    }
}

/// True if the local file already matches the object (size + MD5 for simple ETags;
/// size only for multipart ETags, which can't be recomputed locally).
async fn already_synced(path: &Path, e: &Entry) -> bool {
    let Ok(meta) = tokio::fs::metadata(path).await else { return false };
    if !meta.is_file() || meta.len() != e.size {
        return false;
    }
    match e.etag.clone() {
        Some(tag) if tag.len() == 32 && tag.chars().all(|c| c.is_ascii_hexdigit()) => {
            let path = path.to_path_buf();
            tokio::task::spawn_blocking(move || md5_file(&path).is_ok_and(|h| h == tag))
                .await
                .unwrap_or(false)
        }
        _ => true,
    }
}

fn md5_file(p: &Path) -> std::io::Result<String> {
    use md5::{Digest, Md5};
    let mut f = std::fs::File::open(p)?;
    let mut h = Md5::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

async fn run_folder(
    ctx: &Arc<JobCtx>,
    client: &Client,
    file_slots: Arc<Semaphore>,
    bucket: &str,
    entries: Vec<Entry>,
    dest: &Path,
) -> AppResult<()> {
    let mut set = JoinSet::new();
    for e in entries {
        if ctx.canceled() {
            break;
        }
        let permit = file_slots.clone().acquire_owned().await;
        let (ctx, client, bucket) = (ctx.clone(), client.clone(), bucket.to_string());
        let path = paths::local_path(dest, &e.parts);
        set.spawn(async move {
            let _permit = permit;
            if ctx.canceled() {
                return;
            }
            if already_synced(&path, &e).await {
                ctx.update(|j| {
                    j.files_skipped += 1;
                    j.bytes_done += e.size;
                });
                return;
            }
            match with_retry(&ctx, || fetch_to_file(&ctx, &client, &bucket, &e.key, &path)).await {
                Ok(()) => ctx.update(|j| j.files_done += 1),
                Err(Fail::Canceled) => {}
                Err(Fail::Retryable(m) | Fail::Fatal(m)) => ctx.fail(format!("{}: {m}", e.key)),
            }
        });
        while set.try_join_next().is_some() {}
    }
    while set.join_next().await.is_some() {}
    Ok(())
}

async fn run_zip(
    ctx: &Arc<JobCtx>,
    client: &Client,
    file_slots: Arc<Semaphore>,
    bucket: &str,
    entries: Vec<Entry>,
    dest: &Path,
) -> AppResult<()> {
    let part = part_path(dest);
    let file = tokio::fs::File::create(&part).await.map_err(io_err)?;
    let mut zip = ZipFileWriter::with_tokio(file);
    let zip_err = |e: async_zip::error::ZipError| AppError::Other(format!("Gagal menulis ZIP: {e}"));

    let written: AppResult<()> = async {
        for e in &entries {
            if ctx.canceled() {
                return Ok(());
            }
            let _permit = file_slots.clone().acquire_owned().await;

            // Retry only while opening the stream: once bytes are in the archive we can't rewind.
            let mut attempt = 0;
            let opened = loop {
                attempt += 1;
                match client.get_object().bucket(bucket).key(&e.key).send().await {
                    Ok(o) => break Ok(o),
                    Err(err) => match sdk_fail(&err) {
                        Fail::Retryable(_) if attempt < ATTEMPTS && !ctx.canceled() => {
                            tokio::time::sleep(Duration::from_secs(1 << attempt)).await;
                        }
                        Fail::Retryable(m) | Fail::Fatal(m) => break Err(m),
                        Fail::Canceled => break Err(String::new()),
                    },
                }
            };
            let mut out = match opened {
                Ok(o) => o,
                Err(m) => {
                    ctx.fail(format!("{}: {m}", e.key));
                    continue;
                }
            };

            let mut builder = ZipEntryBuilder::new(e.parts.join("/").into(), Compression::Stored);
            if let Some(ms) = e.modified {
                builder = builder.last_modification_date(zip_date(ms));
            }
            let mut w = zip.write_entry_stream(builder).await.map_err(zip_err)?;
            while let Some(chunk) = out.body.try_next().await.map_err(|err| {
                AppError::Other(format!("Koneksi terputus saat mengunduh {}: {err}", e.key))
            })? {
                if ctx.canceled() {
                    return Ok(());
                }
                w.write_all(&chunk)
                    .await
                    .map_err(|err| AppError::Other(format!("Gagal menulis ZIP: {err}")))?;
                ctx.add_bytes(chunk.len() as i64);
            }
            w.close().await.map_err(zip_err)?;
            ctx.update(|j| j.files_done += 1);
        }
        Ok(())
    }
    .await;

    let finished = match written {
        Ok(()) if !ctx.canceled() => async {
            let mut f = zip.close().await.map_err(zip_err)?.into_inner();
            f.flush().await.map_err(io_err)?;
            drop(f);
            tokio::fs::rename(&part, dest).await.map_err(io_err)
        }
        .await,
        Ok(()) => Ok(()),
        Err(e) => Err(e),
    };
    if finished.is_err() || ctx.canceled() {
        let _ = tokio::fs::remove_file(&part).await;
    }
    finished
}

/// Civil (UTC) date-time from epoch millis.
fn civil(ms: i64) -> (i64, u32, u32, u32, u32, u32) {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d, (sod / 3600) as u32, (sod % 3600 / 60) as u32, (sod % 60) as u32)
}

fn zip_date(ms: i64) -> ZipDateTime {
    let (y, mo, d, h, mi, s) = civil(ms);
    ZipDateTimeBuilder::new()
        .year(y as i32)
        .month(mo)
        .day(d)
        .hour(h)
        .minute(mi)
        .second(s)
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_dates() {
        assert_eq!(civil(0), (1970, 1, 1, 0, 0, 0));
        // 2024-02-29T13:45:30Z
        assert_eq!(civil(1_709_214_330_000), (2024, 2, 29, 13, 45, 30));
        // 2000-03-01T00:00:00Z
        assert_eq!(civil(951_868_800_000), (2000, 3, 1, 0, 0, 0));
    }

    #[test]
    fn md5_matches_known_value() {
        let dir = std::env::temp_dir().join(format!("r2desk-md5-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("hello.txt");
        std::fs::write(&p, b"hello").unwrap();
        assert_eq!(md5_file(&p).unwrap(), "5d41402abc4b2a76b9719d911017c592");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Same writer usage as `run_zip`; the archive must pass `unzip -t`.
    #[tokio::test]
    async fn streamed_store_zip_is_valid() {
        let dir = std::env::temp_dir().join(format!("r2desk-zip-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("out.zip");
        let file = tokio::fs::File::create(&path).await.unwrap();
        let mut zip = ZipFileWriter::with_tokio(file);
        for (name, data) in [("a.txt", &b"hello"[..]), ("folder/sub/b.bin", &[7u8; 70_000][..]), ("kosong.txt", &b""[..])] {
            let entry = ZipEntryBuilder::new(name.to_string().into(), Compression::Stored)
                .last_modification_date(zip_date(1_709_214_330_000));
            let mut w = zip.write_entry_stream(entry).await.unwrap();
            for chunk in data.chunks(8192) {
                w.write_all(chunk).await.unwrap();
            }
            w.close().await.unwrap();
        }
        let mut f = zip.close().await.unwrap().into_inner();
        f.flush().await.unwrap();
        drop(f);

        let out = std::process::Command::new("unzip").arg("-t").arg(&path).output();
        if let Ok(out) = out {
            let log = String::from_utf8_lossy(&out.stdout);
            assert!(out.status.success(), "{log}");
            assert!(log.contains("folder/sub/b.bin"), "{log}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
