//! Uploads from disk to a bucket prefix. Files up to `PART_SIZE` go up in one PUT,
//! bigger ones as a multipart upload with a few parts in flight. Every request carries
//! Content-MD5, so R2 rejects a body that was corrupted on the way.

use std::collections::HashSet;
use std::future::Future;
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use aws_sdk_s3::Client;
use aws_sdk_s3::error::{ProvideErrorMetadata, SdkError};
use aws_sdk_s3::primitives::ByteStream;
use aws_sdk_s3::types::{CompletedMultipartUpload, CompletedPart};
use base64::Engine as _;
use bytes::Bytes;
use md5::{Digest, Md5};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::JobCtx;
use super::download::{Fail, sdk_fail, until_canceled, with_retry};
use crate::error::{AppError, AppResult};
use crate::r2_client::classify;

/// Files up to this size go up in one PUT; bigger files use parts of at least this size.
pub(super) const PART_SIZE: u64 = 8 << 20;
/// S3 allows 10,000 parts per upload; stay well below it.
pub(super) const MAX_PARTS: u64 = 9_000;
/// Parts of one file in flight at once (the global part semaphore caps memory).
pub(super) const PARTS_PER_FILE: usize = 4;
/// One request (a PUT or a part) may take this long before it is retried.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(300);
/// Object keys are limited to 1,024 bytes.
pub(super) const MAX_KEY: usize = 1024;
/// OS clutter that is never uploaded.
const IGNORED: [&str; 3] = [".DS_Store", "Thumbs.db", "desktop.ini"];
/// HEAD requests in flight while checking which keys already exist.
const HEAD_CONCURRENCY: usize = 8;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct UpEntry {
    pub path: PathBuf,
    pub key: String,
    pub size: u64,
}

#[derive(Debug, Default)]
pub struct Scan {
    pub entries: Vec<UpEntry>,
    /// Local items that can't be uploaded, with the reason.
    pub rejected: Vec<String>,
    /// Key prefixes of dropped folders (listed once to find existing objects).
    folder_prefixes: Vec<String>,
    /// Keys of dropped single files (checked with HEAD).
    file_keys: Vec<String>,
}

impl Scan {
    fn push_file(&mut self, path: PathBuf, key: String, size: u64) {
        if key.len() > MAX_KEY {
            self.rejected.push(format!("{}: the name is too long for R2", path.display()));
        } else {
            self.entries.push(UpEntry { path, key, size });
        }
    }

    fn walk(&mut self, dir: &Path, base: &str) {
        let read = match std::fs::read_dir(dir) {
            Ok(r) => r,
            Err(e) => {
                self.rejected.push(format!("{}: {e}", dir.display()));
                return;
            }
        };
        let mut items: Vec<_> = read.flatten().collect();
        items.sort_by_key(|e| e.file_name());
        for item in items {
            let path = item.path();
            let Some(name) = item.file_name().to_str().map(str::to_string) else {
                self.rejected.push(format!("{}: the name is not valid Unicode", path.display()));
                continue;
            };
            if IGNORED.contains(&name.as_str()) || name.starts_with("._") {
                continue;
            }
            let Ok(kind) = item.file_type() else { continue };
            if kind.is_dir() {
                self.walk(&path, &format!("{base}{name}/"));
            } else if kind.is_file() {
                let size = item.metadata().map(|m| m.len()).unwrap_or(0);
                self.push_file(path, format!("{base}{name}"), size);
            } else if kind.is_symlink() {
                // Follow links to files; skip links to folders (they can loop).
                if let Ok(m) = std::fs::metadata(&path)
                    && m.is_file()
                {
                    self.push_file(path, format!("{base}{name}"), m.len());
                }
            }
        }
    }
}

/// Expand picked or dropped paths into files and their keys under `prefix`.
/// A dropped folder keeps its name: `photos/` dropped into `2026/` becomes `2026/photos/...`.
/// With `contents`, a folder's files go straight under `prefix` instead of
/// `prefix<folder>/` (the migration wizard's "contents only").
pub fn scan(sources: &[PathBuf], prefix: &str, contents: bool) -> Scan {
    let mut out = Scan::default();
    for src in sources {
        let Some(name) = src.file_name().and_then(|n| n.to_str()).map(str::to_string) else {
            out.rejected.push(format!("{}: can't upload this item", src.display()));
            continue;
        };
        match std::fs::metadata(src) {
            Ok(m) if m.is_dir() => {
                let base = if contents { prefix.to_string() } else { format!("{prefix}{name}/") };
                out.folder_prefixes.push(base.clone());
                out.walk(src, &base);
            }
            Ok(m) if m.is_file() => {
                let key = format!("{prefix}{name}");
                out.file_keys.push(key.clone());
                out.push_file(src.clone(), key, m.len());
            }
            Ok(_) => out.rejected.push(format!("{}: not a file or folder", src.display())),
            Err(e) => out.rejected.push(format!("{}: {e}", src.display())),
        }
    }
    out
}

/// Keys from `scan` that already exist in the bucket. Dropped folders are listed
/// (one Class A operation per 1,000 objects); single files get a HEAD each (Class B).
pub async fn existing(client: &Client, bucket: &str, scan: &Scan) -> AppResult<HashSet<String>> {
    let wanted: HashSet<&str> = scan.entries.iter().map(|e| e.key.as_str()).collect();
    existing_keys(client, bucket, &wanted, &scan.folder_prefixes, &scan.file_keys).await
}

/// Which of `wanted` exist: `folder_prefixes` are listed, `file_keys` get a HEAD each.
pub(super) async fn existing_keys(
    client: &Client,
    bucket: &str,
    wanted: &HashSet<&str>,
    folder_prefixes: &[String],
    file_keys: &[String],
) -> AppResult<HashSet<String>> {
    let mut found = HashSet::new();

    for prefix in folder_prefixes {
        let mut token: Option<String> = None;
        loop {
            let page = client
                .list_objects_v2()
                .bucket(bucket)
                .prefix(prefix)
                .set_continuation_token(token.take())
                .send()
                .await
                .map_err(|e| AppError::Other(classify(&e).message))?;
            for o in page.contents() {
                if let Some(k) = o.key().filter(|k| wanted.contains(k)) {
                    found.insert(k.to_string());
                }
            }
            match page.next_continuation_token() {
                Some(t) if page.is_truncated() == Some(true) => token = Some(t.to_string()),
                _ => break,
            }
        }
    }

    let slots = Arc::new(Semaphore::new(HEAD_CONCURRENCY));
    let mut set = JoinSet::new();
    for key in file_keys.iter().filter(|k| wanted.contains(k.as_str())) {
        let (client, bucket, key, slots) = (client.clone(), bucket.to_string(), key.clone(), slots.clone());
        set.spawn(async move {
            let _permit = slots.acquire_owned().await;
            match client.head_object().bucket(&bucket).key(&key).send().await {
                Ok(_) => Ok(Some(key)),
                Err(e) if e.as_service_error().is_some_and(|s| s.is_not_found()) => Ok(None),
                Err(e) => Err(AppError::Other(classify(&e).message)),
            }
        });
    }
    while let Some(r) = set.join_next().await {
        if let Some(key) = r.map_err(|e| AppError::Other(e.to_string()))?? {
            found.insert(key);
        }
    }
    Ok(found)
}

pub async fn run(
    ctx: &Arc<JobCtx>,
    client: &Client,
    file_slots: Arc<Semaphore>,
    part_slots: Arc<Semaphore>,
    bucket: &str,
    entries: Vec<UpEntry>,
) {
    let mut set = JoinSet::new();
    for e in entries {
        if ctx.canceled() {
            break;
        }
        let Ok(permit) = file_slots.clone().acquire_owned().await else { break };
        let (ctx, client, bucket, part_slots) = (ctx.clone(), client.clone(), bucket.to_string(), part_slots.clone());
        set.spawn(async move {
            let _permit = permit;
            if ctx.canceled() {
                return;
            }
            match upload_one(&ctx, &client, &part_slots, &bucket, &e).await {
                Ok(()) => {
                    ctx.update(|j| j.files_done += 1);
                    ctx.item_done(&e.key);
                }
                Err(Fail::Canceled) => {}
                Err(Fail::Retryable(m) | Fail::Fatal(m)) => ctx.fail(format!("{}: {m}", e.key)),
            }
        });
        while set.try_join_next().is_some() {}
    }
    while set.join_next().await.is_some() {}
}

/// Send one request; gives up when the job is canceled or the request hangs.
pub(super) async fn call<T, E, R>(ctx: &JobCtx, fut: impl Future<Output = Result<T, SdkError<E, R>>>) -> Result<T, Fail>
where
    E: ProvideErrorMetadata + std::error::Error + 'static,
    R: std::fmt::Debug,
{
    match until_canceled(ctx, tokio::time::timeout(REQUEST_TIMEOUT, fut)).await {
        None => Err(Fail::Canceled),
        Some(Err(_)) => Err(Fail::Retryable("The upload request timed out".into())),
        Some(Ok(Ok(v))) => Ok(v),
        Some(Ok(Err(e))) => Err(sdk_fail(&e)),
    }
}

pub(super) fn md5_b64(data: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(Md5::digest(data))
}

async fn read_range(path: &Path, offset: u64, len: u64) -> Result<Bytes, Fail> {
    let read_fail = |e: std::io::Error| match e.kind() {
        std::io::ErrorKind::UnexpectedEof => Fail::Fatal("The file changed while it was uploading".into()),
        _ => Fail::Fatal(format!("Could not read the file: {e}")),
    };
    let mut f = tokio::fs::File::open(path).await.map_err(read_fail)?;
    f.seek(SeekFrom::Start(offset)).await.map_err(read_fail)?;
    let mut buf = vec![0u8; len as usize];
    f.read_exact(&mut buf).await.map_err(read_fail)?;
    Ok(Bytes::from(buf))
}

/// Requests (Class A, Class B) one upload of `size` bytes makes: one PUT, or
/// create + parts + complete.
pub fn ops(size: u64) -> (u64, u64) {
    if size <= PART_SIZE { (1, 0) } else { (size.div_ceil(part_size(size)) + 2, 0) }
}

/// Part size: `PART_SIZE`, grown in whole MiB when needed to stay under `MAX_PARTS`.
pub(super) fn part_size(size: u64) -> u64 {
    let mib = 1 << 20;
    PART_SIZE.max(size.div_ceil(MAX_PARTS).div_ceil(mib) * mib)
}

fn content_type(path: &Path) -> &'static str {
    mime_guess::from_path(path).first_raw().unwrap_or("application/octet-stream")
}

async fn upload_one(ctx: &Arc<JobCtx>, client: &Client, part_slots: &Arc<Semaphore>, bucket: &str, e: &UpEntry) -> Result<(), Fail> {
    match tokio::fs::metadata(&e.path).await {
        Ok(m) if m.len() == e.size => {}
        Ok(_) => return Err(Fail::Fatal("The file changed after it was added".into())),
        Err(err) => return Err(Fail::Fatal(format!("Could not read the file: {err}"))),
    }
    if e.size > PART_SIZE {
        return upload_multipart(ctx, client, part_slots, bucket, e).await;
    }
    let _permit = part_slots.clone().acquire_owned().await.map_err(|_| Fail::Canceled)?;
    let data = read_range(&e.path, 0, e.size).await?;
    let md5 = md5_b64(&data);
    with_retry(ctx, || {
        call(
            ctx,
            client
                .put_object()
                .bucket(bucket)
                .key(&e.key)
                .content_type(content_type(&e.path))
                .content_length(e.size as i64)
                .content_md5(&md5)
                .body(ByteStream::from(data.clone()))
                .send(),
        )
    })
    .await?;
    ctx.add_bytes(e.size as i64);
    Ok(())
}

async fn upload_multipart(
    ctx: &Arc<JobCtx>,
    client: &Client,
    part_slots: &Arc<Semaphore>,
    bucket: &str,
    e: &UpEntry,
) -> Result<(), Fail> {
    let created = with_retry(ctx, || {
        call(
            ctx,
            client
                .create_multipart_upload()
                .bucket(bucket)
                .key(&e.key)
                .content_type(content_type(&e.path))
                .send(),
        )
    })
    .await?;
    let Some(upload_id) = created.upload_id().map(str::to_string) else {
        return Err(Fail::Fatal("R2 did not return an upload ID".into()));
    };

    let result = match upload_parts(ctx, client, part_slots, bucket, e, &upload_id).await {
        Ok(parts) => with_retry(ctx, || {
            call(
                ctx,
                client
                    .complete_multipart_upload()
                    .bucket(bucket)
                    .key(&e.key)
                    .upload_id(&upload_id)
                    .multipart_upload(CompletedMultipartUpload::builder().set_parts(Some(parts.clone())).build())
                    .send(),
            )
        })
        .await
        .map(|_| ()),
        Err(f) => Err(f),
    };
    if result.is_err() {
        // Best effort, even after cancel: unfinished parts would otherwise stay stored.
        let abort = client.abort_multipart_upload().bucket(bucket).key(&e.key).upload_id(&upload_id).send();
        let _ = tokio::time::timeout(Duration::from_secs(30), abort).await;
    }
    result
}

async fn upload_parts(
    ctx: &Arc<JobCtx>,
    client: &Client,
    part_slots: &Arc<Semaphore>,
    bucket: &str,
    e: &UpEntry,
    upload_id: &str,
) -> Result<Vec<CompletedPart>, Fail> {
    let part = part_size(e.size);
    let count = e.size.div_ceil(part);
    let mut parts = Vec::with_capacity(count as usize);
    let mut set = JoinSet::new();
    let mut next = 0u64;
    let mut failed: Option<Fail> = None;

    loop {
        while failed.is_none() && next < count && set.len() < PARTS_PER_FILE && !ctx.canceled() {
            let Ok(permit) = part_slots.clone().acquire_owned().await else { break };
            let n = next;
            next += 1;
            let (ctx, client) = (ctx.clone(), client.clone());
            let (bucket, key, upload_id, path) = (bucket.to_string(), e.key.clone(), upload_id.to_string(), e.path.clone());
            let offset = n * part;
            let len = part.min(e.size - offset);
            set.spawn(async move {
                let _permit = permit;
                let data = read_range(&path, offset, len).await?;
                let md5 = md5_b64(&data);
                let number = (n + 1) as i32;
                let out = with_retry(&ctx, || {
                    call(
                        &ctx,
                        client
                            .upload_part()
                            .bucket(&bucket)
                            .key(&key)
                            .upload_id(&upload_id)
                            .part_number(number)
                            .content_length(len as i64)
                            .content_md5(&md5)
                            .body(ByteStream::from(data.clone()))
                            .send(),
                    )
                })
                .await?;
                ctx.add_bytes(len as i64);
                Ok::<_, Fail>(CompletedPart::builder().part_number(number).set_e_tag(out.e_tag().map(str::to_string)).build())
            });
        }
        let Some(joined) = set.join_next().await else { break };
        match joined {
            Ok(Ok(p)) => parts.push(p),
            Ok(Err(f)) => {
                failed.get_or_insert(f);
            }
            Err(j) => {
                failed.get_or_insert(Fail::Fatal(j.to_string()));
            }
        }
        if failed.is_some() {
            set.abort_all();
        }
    }
    if let Some(f) = failed {
        return Err(f);
    }
    if ctx.canceled() || parts.len() as u64 != count {
        return Err(Fail::Canceled);
    }
    parts.sort_by_key(|p| p.part_number());
    Ok(parts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn uploads_small_and_multipart_files_intact() {
        let (client, state) = crate::transfer::testkit::fake_s3().await;

        let dir = std::env::temp_dir().join(format!("r2rack-up-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let big: Vec<u8> = (0..(2 * PART_SIZE + 12_345)).map(|i| (i % 251) as u8).collect();
        std::fs::write(dir.join("big.bin"), &big).unwrap();
        std::fs::write(dir.join("small.txt"), b"hello r2").unwrap();
        let s = scan(&[dir.join("big.bin"), dir.join("small.txt")], "in/", false);

        let ctx = crate::transfer::testkit::ctx();
        run(&ctx, &client, Arc::new(Semaphore::new(6)), Arc::new(Semaphore::new(8)), "b", s.entries).await;
        let job = ctx.snapshot();
        std::fs::remove_dir_all(&dir).unwrap();

        assert_eq!(job.failures, Vec::<String>::new());
        assert_eq!(job.files_done, 2);
        assert_eq!(job.bytes_done, big.len() as u64 + 8);
        let st = state.lock().unwrap();
        assert_eq!(st.bad_md5, 0);
        assert!(st.uploads.is_empty(), "multipart upload left open");
        assert_eq!(st.objects.get("b/in/small.txt").map(Vec::as_slice), Some(&b"hello r2"[..]));
        assert!(st.objects.get("b/in/big.bin") == Some(&big), "multipart object differs");
    }

    #[test]
    fn part_sizes_stay_under_the_limit() {
        assert_eq!(part_size(100 << 20), PART_SIZE);
        let huge = 200u64 << 30; // 200 GiB
        let p = part_size(huge);
        assert!(huge.div_ceil(p) <= MAX_PARTS);
        assert_eq!(p % (1 << 20), 0);
    }

    #[test]
    fn scan_keeps_folder_names_and_skips_clutter() {
        let dir = std::env::temp_dir().join(format!("r2rack-scan-{}", std::process::id()));
        let photos = dir.join("photos");
        std::fs::create_dir_all(photos.join("raw")).unwrap();
        std::fs::write(photos.join("a.jpg"), b"a").unwrap();
        std::fs::write(photos.join("raw").join("b.nef"), b"bb").unwrap();
        std::fs::write(photos.join(".DS_Store"), b"x").unwrap();
        std::fs::write(dir.join("notes.txt"), b"ccc").unwrap();

        let s = scan(&[photos.clone(), dir.join("notes.txt")], "2026/", false);
        let mut keys: Vec<_> = s.entries.iter().map(|e| (e.key.as_str(), e.size)).collect();
        keys.sort();
        assert_eq!(keys, vec![("2026/notes.txt", 3), ("2026/photos/a.jpg", 1), ("2026/photos/raw/b.nef", 2)]);
        assert_eq!(s.folder_prefixes, vec!["2026/photos/".to_string()]);
        assert_eq!(s.file_keys, vec!["2026/notes.txt".to_string()]);
        assert!(s.rejected.is_empty());

        // "Contents only" drops the folder name.
        let c = scan(std::slice::from_ref(&photos), "", true);
        let mut keys: Vec<_> = c.entries.iter().map(|e| e.key.as_str()).collect();
        keys.sort();
        assert_eq!(keys, vec!["a.jpg", "raw/b.nef"]);
        assert_eq!(c.folder_prefixes, vec![String::new()]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn ops_count_parts() {
        assert_eq!(ops(PART_SIZE), (1, 0));
        assert_eq!(ops(3 * PART_SIZE), (5, 0));
        assert_eq!(super::super::copy::ops(3 * PART_SIZE, true), (1, 0));
        assert_eq!(super::super::copy::ops(3 * PART_SIZE, false), (5, 1));
        assert_eq!(super::super::copy::ops(6 << 30, true), (14, 0));
    }
}
