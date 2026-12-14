//! Download jobs: single file, folder sync, and streaming ZIP (STORE).

use std::collections::HashSet;
use std::future::Future;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_zip::tokio::write::ZipFileWriter;
use async_zip::{Compression, ZipDateTime, ZipDateTimeBuilder, ZipEntryBuilder};
use aws_sdk_s3::Client;
use aws_sdk_s3::error::{ProvideErrorMetadata, SdkError};
use aws_sdk_s3::primitives::ByteStream;
use bytes::Bytes;
use futures_lite::io::AsyncWriteExt as _;
use tokio::io::{AsyncWriteExt as _, BufWriter};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::paths;
use super::{DownloadRequest, JobCtx, Mode, Status};
use crate::error::{AppError, AppResult};
use crate::r2_client::classify;

pub(super) const ATTEMPTS: u32 = 3;
/// ZIP entries resume with a ranged GET, so a long archive can survive more drops.
const ZIP_RESUMES: u32 = 5;
/// A body that sends nothing for this long is treated as a dropped connection.
const STALL: Duration = Duration::from_secs(30);
/// How often blocked waits look at the cancel flag.
const POLL: Duration = Duration::from_millis(250);
/// Write buffer: fewer, larger writes to disk.
const WRITE_BUF: usize = 1 << 20;

pub struct Entry {
    key: String,
    parts: Vec<String>,
    size: u64,
    etag: Option<String>,
    modified: Option<i64>,
}

pub(super) enum Fail {
    Canceled,
    Retryable(String),
    Fatal(String),
}

pub(super) fn sdk_fail<E, R>(e: &SdkError<E, R>) -> Fail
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

pub(super) fn io_fail(e: std::io::Error) -> Fail {
    Fail::Fatal(format!("Could not write the file: {e}"))
}

fn io_err(e: std::io::Error) -> AppError {
    AppError::Other(format!("Could not write the file: {e}"))
}

/// Temp file next to the target. The random part keeps it from colliding with a real
/// object named `x.part` or with another task, and `create_new` refuses to follow a
/// symlink planted at that name.
pub(super) fn part_path(p: &Path) -> PathBuf {
    let mut s = p.as_os_str().to_owned();
    s.push(format!(".{}.part", &uuid::Uuid::new_v4().simple().to_string()[..8]));
    PathBuf::from(s)
}

pub(super) async fn create_part(part: &Path) -> std::io::Result<BufWriter<tokio::fs::File>> {
    let f = tokio::fs::OpenOptions::new().write(true).create_new(true).open(part).await?;
    Ok(BufWriter::with_capacity(WRITE_BUF, f))
}

/// Run `fut`, but give up (None) as soon as the job is canceled.
pub(super) async fn until_canceled<T>(ctx: &JobCtx, fut: impl Future<Output = T>) -> Option<T> {
    tokio::pin!(fut);
    loop {
        if ctx.canceled() {
            return None;
        }
        tokio::select! {
            r = &mut fut => return Some(r),
            _ = tokio::time::sleep(POLL) => {}
        }
    }
}

/// Sleep for a retry backoff; returns early when the job is canceled.
pub(super) async fn pause(ctx: &JobCtx, d: Duration) {
    let end = Instant::now() + d;
    while Instant::now() < end && !ctx.canceled() {
        tokio::time::sleep(POLL.min(end - Instant::now())).await;
    }
}

/// Next body chunk. Gives up after `STALL` without data (so a dead connection can't
/// hold a transfer slot forever) and returns at once when the job is canceled.
pub(super) async fn next_chunk(ctx: &JobCtx, body: &mut ByteStream) -> Result<Option<Bytes>, Fail> {
    let mut idle = Duration::ZERO;
    loop {
        if ctx.canceled() {
            return Err(Fail::Canceled);
        }
        match tokio::time::timeout(POLL, body.try_next()).await {
            Ok(r) => return r.map_err(|e| Fail::Retryable(format!("Connection lost: {e}"))),
            Err(_) => {
                idle += POLL;
                if idle >= STALL {
                    return Err(Fail::Retryable("Connection lost, no data for 30 seconds".into()));
                }
            }
        }
    }
}

pub(super) fn millis(dt: &aws_sdk_s3::primitives::DateTime) -> i64 {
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
        return Err(AppError::Other("No files to download".into()));
    }
    ctx.update(|j| j.status = Status::Running);
    let dest = Path::new(&req.dest);
    match req.mode {
        Mode::File => run_file(ctx, client, file_slots, &req.bucket, &entries[0], dest).await,
        Mode::Folder => run_folder(ctx, client, file_slots, &req.bucket, entries, dest).await,
        Mode::Zip => run_zip(ctx, client, file_slots, &req.bucket, entries, dest).await,
        Mode::Upload | Mode::Copy | Mode::Move | Mode::Rename | Mode::Delete | Mode::Metadata => {
            Err(AppError::Invalid("Not a download".into()))
        }
    }
}

/// Expand selections (keys and recursive prefixes) into a flat, de-duplicated file list.
async fn enumerate(ctx: &JobCtx, client: &Client, req: &DownloadRequest) -> AppResult<Vec<Entry>> {
    let mut seen = HashSet::new();
    let mut taken = HashSet::new();
    let mut out = Vec::new();
    let mut push = |key: &str, size: i64, etag: Option<&str>, modified: Option<i64>| {
        if !seen.insert(key.to_string()) {
            return;
        }
        let parts = if req.mode == Mode::File {
            Vec::new()
        } else {
            match paths::relative(key, &req.base_prefix, req.wrap.as_deref()) {
                Some(p) => paths::make_unique(p, &mut taken),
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
async fn fetch_to_file(ctx: &JobCtx, client: &Client, bucket: &str, key: &str, path: &paths::Destination) -> Result<(), Fail> {
    let mut out = until_canceled(ctx, client.get_object().bucket(bucket).key(key).send())
        .await
        .ok_or(Fail::Canceled)?
        .map_err(|e| sdk_fail(&e))?;
    let (part, file) = path.create_part().map_err(io_fail)?;
    let mut file = BufWriter::with_capacity(WRITE_BUF, file);
    let mut written: i64 = 0;
    let streamed: Result<(), Fail> = async {
        while let Some(chunk) = next_chunk(ctx, &mut out.body).await? {
            file.write_all(&chunk).await.map_err(io_fail)?;
            written += chunk.len() as i64;
            ctx.add_bytes(chunk.len() as i64);
        }
        file.flush().await.map_err(io_fail)
    }
    .await;
    drop(file);
    let streamed = match streamed {
        Ok(()) => path.commit(&part).map_err(io_fail),
        e => e,
    };
    match streamed {
        Ok(()) => Ok(()),
        Err(e) => {
            ctx.add_bytes(-written);
            path.discard(&part);
            Err(e)
        }
    }
}

pub(super) async fn with_retry<T, F, Fut>(ctx: &JobCtx, mut attempt_fn: F) -> Result<T, Fail>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, Fail>>,
{
    let mut attempt = 0;
    loop {
        attempt += 1;
        match attempt_fn().await {
            Err(_) if ctx.canceled() => return Err(Fail::Canceled),
            Err(Fail::Retryable(_)) if attempt < ATTEMPTS => {
                pause(ctx, Duration::from_secs(1 << attempt)).await; // 2s, 4s
                if ctx.canceled() {
                    return Err(Fail::Canceled);
                }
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
    let dest = paths::Destination::selected(dest).map_err(io_err)?;
    match with_retry(ctx, || fetch_to_file(ctx, client, bucket, &e.key, &dest)).await {
        Ok(()) => {
            ctx.update(|j| j.files_done += 1);
            Ok(())
        }
        Err(Fail::Canceled) => Ok(()),
        Err(Fail::Retryable(m) | Fail::Fatal(m)) => Err(AppError::Other(m)),
    }
}

/// Only skip a file when we can verify its contents.
async fn already_synced(path: &paths::Destination, e: &Entry) -> bool {
    let Some(tag) = e.etag.clone().filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())) else {
        return false;
    };
    let Ok(file) = path.existing() else { return false };
    if !file.metadata().is_ok_and(|meta| meta.is_file() && meta.len() == e.size) {
        return false;
    }
    tokio::task::spawn_blocking(move || md5_file(file).is_ok_and(|h| h == tag)).await.unwrap_or(false)
}

fn md5_file(mut f: std::fs::File) -> std::io::Result<String> {
    use md5::{Digest, Md5};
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
    let root = paths::open_root(dest).map_err(io_err)?;
    let mut set = JoinSet::new();
    for e in entries {
        if ctx.canceled() {
            break;
        }
        let permit = file_slots.clone().acquire_owned().await;
        let (ctx, client, bucket) = (ctx.clone(), client.clone(), bucket.to_string());
        let path = match paths::Destination::in_folder(&root, &e.parts) {
            Ok(path) => path,
            Err(err) => { ctx.fail(format!("{}: {err}", e.key)); continue; }
        };
        set.spawn(async move {
            let _permit = permit;
            if ctx.canceled() {
                return;
            }
            if already_synced(&path, &e).await {
                ctx.update(|j| {
                    j.files_skipped += 1;
                    j.bytes_done += e.size;
                    j.bytes_skipped += e.size;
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
    let file = create_part(&part).await.map_err(io_err)?;
    let mut zip = ZipFileWriter::with_tokio(file);
    let zip_err = |e: async_zip::error::ZipError| AppError::Other(format!("Could not write the ZIP: {e}"));

    let written: AppResult<()> = async {
        for e in &entries {
            if ctx.canceled() {
                return Ok(());
            }
            let _permit = file_slots.clone().acquire_owned().await;

            // Opening may be retried freely: nothing is in the archive yet.
            let mut attempt = 0;
            let opened = loop {
                attempt += 1;
                match until_canceled(ctx, client.get_object().bucket(bucket).key(&e.key).send()).await {
                    None => return Ok(()),
                    Some(Ok(o)) => break Ok(o),
                    Some(Err(err)) => match sdk_fail(&err) {
                        Fail::Retryable(_) if attempt < ATTEMPTS => {
                            pause(ctx, Duration::from_secs(1 << attempt)).await;
                        }
                        Fail::Retryable(m) | Fail::Fatal(m) => break Err(m),
                        Fail::Canceled => return Ok(()),
                    },
                }
            };
            let out = match opened {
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
            // Bytes already in the archive can't be rewound, so a dropped connection
            // resumes with a ranged GET from `written` (If-Match: the same object version).
            let mut body = Some(out.body);
            let mut written: u64 = 0;
            let mut resumes = 0;
            loop {
                let step = match body.as_mut() {
                    Some(b) => next_chunk(ctx, b).await,
                    None if written >= e.size => Ok(None),
                    None => {
                        let mut req = client
                            .get_object()
                            .bucket(bucket)
                            .key(&e.key)
                            .range(format!("bytes={written}-"));
                        if let Some(tag) = &e.etag {
                            req = req.if_match(format!("\"{tag}\""));
                        }
                        match until_canceled(ctx, req.send()).await {
                            None => Err(Fail::Canceled),
                            Some(Ok(o)) => {
                                body = Some(o.body);
                                continue;
                            }
                            Some(Err(err)) => Err(sdk_fail(&err)),
                        }
                    }
                };
                match step {
                    Ok(Some(chunk)) => {
                        w.write_all(&chunk)
                            .await
                            .map_err(|err| AppError::Other(format!("Could not write the ZIP: {err}")))?;
                        written += chunk.len() as u64;
                        ctx.add_bytes(chunk.len() as i64);
                    }
                    Ok(None) => break,
                    Err(Fail::Canceled) => return Ok(()),
                    Err(Fail::Retryable(_)) if resumes < ZIP_RESUMES => {
                        resumes += 1;
                        body = None;
                        pause(ctx, Duration::from_secs(2u64.pow(resumes.min(4)))).await;
                    }
                    Err(Fail::Retryable(m) | Fail::Fatal(m)) => {
                        return Err(AppError::Other(format!("{}: {m}", e.key)));
                    }
                }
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

fn zip_date(ms: i64) -> ZipDateTime {
    let (y, mo, d, h, mi, s) = crate::time::civil(ms);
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
pub(super) mod tests {
    use super::*;

    #[tokio::test]
    async fn multipart_and_missing_etags_require_a_download() {
        let path = std::env::temp_dir().join(format!("r2rack-sync-{}", uuid::Uuid::new_v4()));
        std::fs::write(&path, b"hello").unwrap();
        let target = paths::Destination::selected(&path).unwrap();
        let mut entry = Entry { key: "a".into(), size: 5, parts: vec![], etag: None, modified: None };
        assert!(!already_synced(&target, &entry).await);
        entry.etag = Some("abc-2".into());
        assert!(!already_synced(&target, &entry).await);
        entry.etag = Some("5d41402abc4b2a76b9719d911017c592".into());
        assert!(already_synced(&target, &entry).await);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn md5_matches_known_value() {
        let dir = std::env::temp_dir().join(format!("r2rack-md5-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("hello.txt");
        std::fs::write(&p, b"hello").unwrap();
        assert_eq!(md5_file(std::fs::File::open(&p).unwrap()).unwrap(), "5d41402abc4b2a76b9719d911017c592");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Fake S3 endpoint that streams every object slowly (64 KiB per 50 ms).
    async fn slow_server(size: usize) -> String {
        use tokio::io::AsyncReadExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { return };
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let mut req = Vec::new();
                    while !req.windows(4).any(|w| w == b"\r\n\r\n") {
                        let n = sock.read(&mut buf).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        req.extend_from_slice(&buf[..n]);
                    }
                    let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {size}\r\nContent-Type: application/octet-stream\r\n\r\n");
                    if sock.write_all(head.as_bytes()).await.is_err() {
                        return;
                    }
                    let chunk = vec![1u8; 64 * 1024];
                    let mut sent = 0;
                    while sent < size {
                        let n = chunk.len().min(size - sent);
                        if sock.write_all(&chunk[..n]).await.is_err() {
                            return;
                        }
                        sent += n;
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                });
            }
        });
        format!("http://{addr}")
    }

    pub(crate) fn test_ctx() -> Arc<JobCtx> {
        let job = super::super::Job {
            id: "t".into(),
            mode: Mode::Zip,
            label: String::new(),
            account_id: String::new(),
            account_name: String::new(),
            bucket: "b".into(),
            dest: String::new(),
            status: Status::Running,
            files_total: 0,
            files_done: 0,
            files_skipped: 0,
            files_failed: 0,
            bytes_total: 0,
            bytes_done: 0,
            bytes_skipped: 0,
            error: None,
            failures: Vec::new(),
            created_at: 0,
            finished_at: None,
            target: None,
            resumable: false,
            verify: false,
            verified: None,
            replace_existing: false,
            originals_retained: false,
        };
        Arc::new(JobCtx {
            id: "t".into(),
            job: std::sync::Mutex::new(job),
            cancel: std::sync::atomic::AtomicBool::new(false),
            paused: std::sync::atomic::AtomicBool::new(false),
            dirty: std::sync::atomic::AtomicBool::new(false),
            unsaved: std::sync::atomic::AtomicBool::new(false),
            resume_lock: Default::default(),
            journal: None,
        })
    }

    #[tokio::test]
    async fn zip_cancel_stops_quickly() {
        let size = 20 * 1024 * 1024;
        let url = slow_server(size).await;
        let conf = aws_sdk_s3::Config::builder()
            .behavior_version(aws_sdk_s3::config::BehaviorVersion::latest())
            .region(aws_sdk_s3::config::Region::new("auto"))
            .endpoint_url(url)
            .credentials_provider(aws_credential_types::Credentials::new("k", "s", None, None, "t"))
            .force_path_style(true)
            .build();
        let client = Client::from_conf(conf);
        let entries: Vec<Entry> = (0..3)
            .map(|i| Entry {
                key: format!("f{i}.bin"),
                parts: vec![format!("f{i}.bin")],
                size: size as u64,
                etag: None,
                modified: None,
            })
            .collect();
        let dir = std::env::temp_dir().join(format!("r2rack-cancel-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dest = dir.join("out.zip");
        let ctx = test_ctx();
        let c2 = ctx.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(800)).await;
            c2.cancel.store(true, std::sync::atomic::Ordering::Relaxed);
        });
        let started = Instant::now();
        let r = run_zip(&ctx, &client, Arc::new(Semaphore::new(6)), "b", entries, &dest).await;
        let took = started.elapsed();
        let done = ctx.snapshot().bytes_done;
        let left: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(r.is_ok(), "{r:?}");
        assert!(done > 0, "nothing downloaded before cancel");
        assert!(took < Duration::from_secs(3), "cancel took {took:?}, {done} bytes");
        assert!(left.is_empty(), "left behind: {left:?}");
    }

    /// Same writer usage as `run_zip`; the archive must pass `unzip -t`.
    #[tokio::test]
    async fn streamed_store_zip_is_valid() {
        let dir = std::env::temp_dir().join(format!("r2rack-zip-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("out.zip");
        let file = tokio::fs::File::create(&path).await.unwrap();
        let mut zip = ZipFileWriter::with_tokio(file);
        for (name, data) in [("a.txt", &b"hello"[..]), ("folder/sub/b.bin", &[7u8; 70_000][..]), ("empty.txt", &b""[..])] {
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
