//! Copy and move between buckets and accounts.
//!
//! Within one r2rack account the copy runs inside R2 (CopyObject, UploadPartCopy above
//! 5 GiB), so no bytes travel through this machine. Between accounts S3 has no shared
//! credentials, so the object streams through the app: GET from the source, PUT or
//! multipart to the destination. A dropped GET resumes with a ranged request pinned to
//! the same version (If-Match). R2 has no atomic conditional delete, so original objects are retained.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use aws_sdk_s3::Client;
use aws_sdk_s3::primitives::ByteStream;
use aws_sdk_s3::types::{CompletedMultipartUpload, CompletedPart};
use bytes::{Bytes, BytesMut};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::JobCtx;
use super::headers::{Headers, headers_from, with_headers};
use super::download::{Fail, next_chunk, pause, with_retry};
use super::upload::{MAX_KEY, MAX_PARTS, PART_SIZE, PARTS_PER_FILE, call, md5_b64, part_size};
use crate::error::{AppError, AppResult};
use crate::r2_client::classify;

/// CopyObject handles objects up to 5 GiB; larger ones are copied in parts.
pub(super) const COPY_OBJECT_LIMIT: u64 = 5 << 30;
/// Smallest part for a server-side multipart copy.
const COPY_PART_SIZE: u64 = 512 << 20;
/// Ranged re-GETs allowed per object when the source connection drops.
const SOURCE_RESUMES: u32 = 5;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CopyEntry {
    pub src_key: String,
    pub dst_key: String,
    pub size: u64,
    pub etag: Option<String>,
}

/// Source objects for a copy, and where their keys would land.
#[derive(Debug, Default)]
pub struct Listing {
    pub entries: Vec<CopyEntry>,
    pub rejected: Vec<String>,
    /// Destination prefixes of selected folders (listed to find existing objects).
    pub folder_prefixes: Vec<String>,
    /// Destination keys of selected single objects (checked with HEAD).
    pub file_keys: Vec<String>,
    /// Empty "folder/" marker objects found under selected folders (source keys).
    pub markers: Vec<CopyEntry>,
}

/// Folder markers to fix up after a move or rename: without this an empty marker
/// stays behind and the old folder keeps showing up.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct Markers {
    /// Destination markers to create (rename of a folder that has a marker).
    pub create: Vec<String>,
    /// Source markers to delete once every file moved.
    pub delete: Vec<String>,
}

impl Markers {
    pub fn is_empty(&self) -> bool {
        self.create.is_empty() && self.delete.is_empty()
    }
}

/// Recover folder-marker mappings saved by older versions without removing sources.
pub async fn restore_markers(ctx: &Arc<JobCtx>, src: &Side, dst: &Side, base: &str, prefix: &str, markers: Markers) {
    for (i, key) in markers.delete.iter().enumerate() {
        let target = markers.create.get(i).cloned().or_else(|| key.strip_prefix(base).map(|tail| format!("{prefix}{tail}")));
        let Some(target) = target.filter(|k| !k.is_empty()) else { continue };
        let head = match src.client.head_object().bucket(&src.bucket).key(key).send().await {
            Ok(h) => h,
            Err(e) => { ctx.fail(format!("{key}: {}", classify(&e).message)); continue; }
        };
        let entry = CopyEntry { src_key: key.clone(), dst_key: target, size: head.content_length().unwrap_or(0) as u64,
            etag: head.e_tag().map(|t| t.trim_matches('"').to_owned()) };
        if let Err(Fail::Fatal(m) | Fail::Retryable(m)) = stream_copy(ctx, src, dst, &Arc::new(Semaphore::new(1)), &entry).await {
            ctx.fail(format!("{key}: {m}"));
        }
    }
}

/// Validate a new name for a file or folder.
pub fn clean_name(name: &str) -> AppResult<String> {
    let n = name.trim();
    if n.is_empty() {
        return Err(AppError::Invalid("Enter a name".into()));
    }
    if n.contains('/') {
        return Err(AppError::Invalid("Use a name without /".into()));
    }
    if n == "." || n == ".." {
        return Err(AppError::Invalid("That name isn't allowed".into()));
    }
    Ok(n.to_string())
}

/// Where `key` lands when the selected item `sel` (a key, or a prefix ending in '/')
/// under `parent` is renamed to `new_name`.
pub fn renamed(parent: &str, sel: &str, new_name: &str, key: &str) -> String {
    let folder = if sel.ends_with('/') { "/" } else { "" };
    format!("{parent}{new_name}{folder}{}", &key[sel.len()..])
}

impl Listing {
    fn push(&mut self, src_key: &str, size: i64, etag: Option<&str>, base: &str, dst_prefix: &str) {
        let dst_key = format!("{dst_prefix}{}", &src_key[base.len()..]);
        if dst_key.is_empty() { return; } // The destination bucket root needs no marker.
        if dst_key.len() > MAX_KEY {
            self.rejected.push(format!("{src_key}: the new name would be too long for R2"));
            return;
        }
        let entries = if src_key.ends_with('/') { &mut self.markers } else { &mut self.entries };
        entries.push(CopyEntry {
            src_key: src_key.to_string(),
            dst_key,
            size: size.max(0) as u64,
            etag: etag.map(|e| e.trim_matches('"').to_string()),
        });
    }
}

/// Expand selections (keys, or prefixes ending in '/') under `base` on the source.
pub async fn enumerate(
    client: &Client,
    bucket: &str,
    base: &str,
    selections: &[String],
    dst_prefix: &str,
) -> AppResult<Listing> {
    let mut out = Listing::default();
    let mut seen = HashSet::new();
    for sel in selections {
        if !sel.starts_with(base) {
            return Err(AppError::Invalid("The selection is outside the current folder".into()));
        }
        if sel.is_empty() || sel.ends_with('/') {
            out.folder_prefixes.push(format!("{dst_prefix}{}", &sel[base.len()..]));
            let mut token: Option<String> = None;
            loop {
                let page = client
                    .list_objects_v2()
                    .bucket(bucket)
                    .prefix(sel)
                    .set_continuation_token(token.take())
                    .send()
                    .await
                    .map_err(|e| AppError::Other(classify(&e).message))?;
                for o in page.contents() {
                    if let Some(k) = o.key().filter(|k| seen.insert(k.to_string())) {
                        out.push(k, o.size().unwrap_or(0), o.e_tag(), base, dst_prefix);
                    }
                }
                match page.next_continuation_token() {
                    Some(t) if page.is_truncated() == Some(true) => token = Some(t.to_string()),
                    _ => break,
                }
            }
        } else if seen.insert(sel.clone()) {
            let h = client
                .head_object()
                .bucket(bucket)
                .key(sel)
                .send()
                .await
                .map_err(|e| AppError::Other(format!("{sel}: {}", classify(&e).message)))?;
            let before = out.entries.len();
            out.push(sel, h.content_length().unwrap_or(0), h.e_tag(), base, dst_prefix);
            if out.entries.len() > before {
                out.file_keys.push(out.entries[before].dst_key.clone());
            }
        }
    }
    Ok(out)
}

pub struct Side {
    pub client: Client,
    pub bucket: String,
}

/// Copy every entry. `same_account` means the source
/// and destination use the same credentials, so R2 can copy server-side.
#[allow(clippy::too_many_arguments)]
pub async fn run(
    ctx: &Arc<JobCtx>,
    src: Arc<Side>,
    dst: Arc<Side>,
    same_account: bool,
    file_slots: Arc<Semaphore>,
    part_slots: Arc<Semaphore>,
    entries: Vec<CopyEntry>,
) {
    let mut set = JoinSet::new();
    for e in entries {
        if ctx.canceled() {
            break;
        }
        let Ok(permit) = file_slots.clone().acquire_owned().await else { break };
        let (ctx, src, dst, part_slots) = (ctx.clone(), src.clone(), dst.clone(), part_slots.clone());
        set.spawn(async move {
            let _permit = permit;
            if ctx.canceled() {
                return;
            }
            let copied = if same_account {
                server_copy(&ctx, &src, &dst, &e).await
            } else {
                stream_copy(&ctx, &src, &dst, &part_slots, &e).await
            };
            match copied {
                Ok(()) => {}
                Err(Fail::Canceled) => return,
                Err(Fail::Retryable(m) | Fail::Fatal(m)) => return ctx.fail(format!("{}: {m}", e.src_key)),
            }
            ctx.update(|j| j.files_done += 1);
            ctx.item_done(&e.src_key);
        });
        while set.try_join_next().is_some() {}
    }
    while set.join_next().await.is_some() {}
}

/// `bucket/key` for the x-amz-copy-source header, with the key percent-encoded.
pub(super) fn copy_source(bucket: &str, key: &str) -> String {
    let mut out = format!("{bucket}/");
    for b in key.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

pub(super) fn quoted(etag: &Option<String>) -> Option<String> {
    etag.as_ref().map(|t| format!("\"{t}\""))
}

async fn server_copy(ctx: &Arc<JobCtx>, src: &Side, dst: &Side, e: &CopyEntry) -> Result<(), Fail> {
    let source = copy_source(&src.bucket, &e.src_key);
    if e.size <= COPY_OBJECT_LIMIT {
        with_retry(ctx, || {
            call(
                ctx,
                dst.client
                    .copy_object()
                    .bucket(&dst.bucket)
                    .key(&e.dst_key)
                    .copy_source(&source)
                    .set_copy_source_if_match(quoted(&e.etag))
                    .customize()
                    .mutate_request({
                        let protected = ctx.destination_condition().is_some();
                        move |request| {
                            if protected {
                                request.headers_mut().insert("cf-copy-destination-if-none-match", "*");
                            }
                        }
                    })
                    .send(),
            )
        })
        .await?;
        ctx.add_bytes(e.size as i64);
        return Ok(());
    }

    // Large object: copied in parts, which don't carry the headers, so read them first.
    let head = with_retry(ctx, || call(ctx, src.client.head_object().bucket(&src.bucket).key(&e.src_key).send())).await?;
    let headers = headers_from!(&head);
    multipart_copy(ctx, src, &e.src_key, dst, &e.dst_key, e.size, quoted(&e.etag), &headers).await
}

/// Copy an object above the CopyObject limit as a multipart upload whose parts are
/// ranges copied inside R2, giving the new object `headers`. Source and destination
/// may be the same key (a metadata edit); R2 swaps the object in on completion.
#[allow(clippy::too_many_arguments)]
pub(super) async fn multipart_copy(
    ctx: &Arc<JobCtx>,
    src: &Side,
    src_key: &str,
    dst: &Side,
    dst_key: &str,
    size: u64,
    etag: Option<String>,
    headers: &Headers,
) -> Result<(), Fail> {
    let source = copy_source(&src.bucket, src_key);
    let created = with_retry(ctx, || {
        call(ctx, with_headers!(dst.client.create_multipart_upload().bucket(&dst.bucket).key(dst_key), headers).send())
    })
    .await?;
    let upload_id = created.upload_id().map(str::to_string).ok_or_else(|| Fail::Fatal("R2 did not return an upload ID".into()))?;

    let part = COPY_PART_SIZE.max(size.div_ceil(MAX_PARTS).div_ceil(1 << 20) * (1 << 20));
    let count = size.div_ceil(part);
    let mut parts = Vec::with_capacity(count as usize);
    let mut set = JoinSet::new();
    let mut next = 0u64;
    let mut failed: Option<Fail> = None;
    loop {
        while failed.is_none() && next < count && set.len() < PARTS_PER_FILE && !ctx.canceled() {
            let n = next;
            next += 1;
            let start = n * part;
            let end = (start + part).min(size) - 1;
            let (ctx, client, bucket, key, upload_id, source, etag) = (
                ctx.clone(),
                dst.client.clone(),
                dst.bucket.clone(),
                dst_key.to_string(),
                upload_id.clone(),
                source.clone(),
                etag.clone(),
            );
            set.spawn(async move {
                let number = (n + 1) as i32;
                let out = with_retry(&ctx, || {
                    call(
                        &ctx,
                        client
                            .upload_part_copy()
                            .bucket(&bucket)
                            .key(&key)
                            .upload_id(&upload_id)
                            .part_number(number)
                            .copy_source(&source)
                            .copy_source_range(format!("bytes={start}-{end}"))
                            .set_copy_source_if_match(etag.clone())
                            .send(),
                    )
                })
                .await?;
                ctx.add_bytes((end - start + 1) as i64);
                let tag = out.copy_part_result().and_then(|r| r.e_tag()).map(str::to_string);
                Ok::<_, Fail>(CompletedPart::builder().part_number(number).set_e_tag(tag).build())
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
    let parts = match failed {
        Some(f) => Err(f),
        None if ctx.canceled() || parts.len() as u64 != count => Err(Fail::Canceled),
        None => {
            parts.sort_by_key(|p| p.part_number());
            Ok(parts)
        }
    };
    finish_multipart(ctx, dst, dst_key, &upload_id, parts).await
}

/// Complete the multipart upload, or abort it so no orphaned parts stay stored.
async fn finish_multipart(
    ctx: &Arc<JobCtx>,
    dst: &Side,
    key: &str,
    upload_id: &str,
    parts: Result<Vec<CompletedPart>, Fail>,
) -> Result<(), Fail> {
    let result = match parts {
        Ok(parts) => with_retry(ctx, || {
            call(
                ctx,
                dst.client
                    .complete_multipart_upload()
                    .set_if_none_match(ctx.destination_condition())
                    .bucket(&dst.bucket)
                    .key(key)
                    .upload_id(upload_id)
                    .multipart_upload(CompletedMultipartUpload::builder().set_parts(Some(parts.clone())).build())
                    .send(),
            )
        })
        .await
        .map(|_| ()),
        Err(f) => Err(f),
    };
    if result.is_err() {
        let abort = dst.client.abort_multipart_upload().bucket(&dst.bucket).key(key).upload_id(upload_id).send();
        let _ = tokio::time::timeout(Duration::from_secs(30), abort).await;
    }
    result
}

/// Reads an object from the source in exact-size chunks, reopening the GET at the
/// current offset (same version) when the connection drops.
struct SourceReader<'a> {
    ctx: &'a JobCtx,
    side: &'a Side,
    key: &'a str,
    etag: Option<String>,
    /// Bytes received from R2 so far (consumed plus `leftover`).
    pos: u64,
    body: Option<ByteStream>,
    leftover: Bytes,
    resumes: u32,
    headers: Option<Headers>,
}

impl<'a> SourceReader<'a> {
    fn new(ctx: &'a JobCtx, side: &'a Side, e: &'a CopyEntry) -> Self {
        Self {
            ctx,
            side,
            key: &e.src_key,
            etag: quoted(&e.etag),
            pos: 0,
            body: None,
            leftover: Bytes::new(),
            resumes: 0,
            headers: None,
        }
    }

    async fn open(&mut self) -> Result<(), Fail> {
        let mut req = self.side.client.get_object().bucket(&self.side.bucket).key(self.key).set_if_match(self.etag.clone());
        if self.pos > 0 {
            req = req.range(format!("bytes={}-", self.pos));
        }
        let out = call(self.ctx, req.send()).await?;
        if self.headers.is_none() {
            self.headers = Some(headers_from!(&out));
        }
        self.body = Some(out.body);
        Ok(())
    }

    /// The next `len` bytes.
    async fn read(&mut self, len: u64) -> Result<Bytes, Fail> {
        let len = len as usize;
        let mut out = BytesMut::with_capacity(len);
        while out.len() < len {
            if !self.leftover.is_empty() {
                let take = self.leftover.len().min(len - out.len());
                out.extend_from_slice(&self.leftover.split_to(take));
                continue;
            }
            let step = match self.body.as_mut() {
                Some(b) => next_chunk(self.ctx, b).await,
                None => match self.open().await {
                    Ok(()) => continue,
                    Err(f) => Err(f),
                },
            };
            match step {
                Ok(Some(chunk)) => {
                    self.pos += chunk.len() as u64;
                    self.leftover = chunk;
                }
                Ok(None) => return Err(Fail::Fatal("The source object ended early".into())),
                Err(Fail::Retryable(_)) if self.resumes < SOURCE_RESUMES => {
                    self.resumes += 1;
                    self.body = None;
                    pause(self.ctx, Duration::from_secs(2u64.pow(self.resumes.min(4)))).await;
                    if self.ctx.canceled() {
                        return Err(Fail::Canceled);
                    }
                }
                Err(f) => return Err(f),
            }
        }
        Ok(out.freeze())
    }
}

/// Requests (Class A, Class B) copying one object of `size` bytes makes. Inside one
/// account R2 copies on its side; otherwise it's a GET plus an upload.
pub fn ops(size: u64, same_account: bool) -> (u64, u64) {
    if !same_account {
        let (a, b) = super::upload::ops(size);
        return (a, b + 1);
    }
    if size <= COPY_OBJECT_LIMIT {
        return (1, 0);
    }
    let part = COPY_PART_SIZE.max(size.div_ceil(MAX_PARTS).div_ceil(1 << 20) * (1 << 20));
    (size.div_ceil(part) + 2, 0)
}

async fn stream_copy(
    ctx: &Arc<JobCtx>,
    src: &Side,
    dst: &Side,
    part_slots: &Arc<Semaphore>,
    e: &CopyEntry,
) -> Result<(), Fail> {
    let mut reader = SourceReader::new(ctx, src, e);
    if e.size <= PART_SIZE {
        let _permit = part_slots.clone().acquire_owned().await.map_err(|_| Fail::Canceled)?;
        // `read` opens the GET itself and retries or resumes it on connection errors.
        if e.size == 0 {
            // read(0) does not open a GET. Validate the source and preserve its headers.
            let out = with_retry(ctx, || call(ctx, src.client.get_object().bucket(&src.bucket)
                .key(&e.src_key).set_if_match(quoted(&e.etag)).send())).await?;
            reader.headers = Some(headers_from!(&out));
        }
        let data = reader.read(e.size).await?;
        let md5 = md5_b64(&data);
        let headers = reader.headers.clone().unwrap_or_default();
        with_retry(ctx, || {
            call(
                ctx,
                with_headers!(dst.client.put_object().bucket(&dst.bucket).key(&e.dst_key), &headers)
                    .set_if_none_match(ctx.destination_condition())
                    .content_length(e.size as i64)
                    .content_md5(&md5)
                    .body(ByteStream::from(data.clone()))
                    .send(),
            )
        })
        .await?;
        ctx.add_bytes(e.size as i64);
        return Ok(());
    }

    let part = part_size(e.size);
    let count = e.size.div_ceil(part);
    // Read the first part before creating the upload, so the headers are known.
    let first_permit = part_slots.clone().acquire_owned().await.map_err(|_| Fail::Canceled)?;
    let mut first = Some((first_permit, reader.read(part.min(e.size)).await?));
    let headers = reader.headers.clone().unwrap_or_default();
    let created = with_retry(ctx, || {
        call(ctx, with_headers!(dst.client.create_multipart_upload().bucket(&dst.bucket).key(&e.dst_key), &headers).send())
    })
    .await?;
    let upload_id = created.upload_id().map(str::to_string).ok_or_else(|| Fail::Fatal("R2 did not return an upload ID".into()))?;

    let mut parts = Vec::with_capacity(count as usize);
    let mut set = JoinSet::new();
    let mut failed: Option<Fail> = None;
    for n in 0..count {
        if ctx.canceled() || failed.is_some() {
            break;
        }
        // Read parts in order from the one source stream; uploads overlap.
        while set.len() >= PARTS_PER_FILE {
            match set.join_next().await {
                Some(Ok(Ok(p))) => parts.push(p),
                Some(Ok(Err(f))) => {
                    failed.get_or_insert(f);
                }
                Some(Err(j)) => {
                    failed.get_or_insert(Fail::Fatal(j.to_string()));
                }
                None => break,
            }
        }
        if failed.is_some() {
            break;
        }
        let len = part.min(e.size - n * part);
        let (permit, data) = match first.take() {
            Some(f) => f,
            None => {
                let Ok(permit) = part_slots.clone().acquire_owned().await else { break };
                match reader.read(len).await {
                    Ok(d) => (permit, d),
                    Err(f) => {
                        failed.get_or_insert(f);
                        break;
                    }
                }
            }
        };
        let (ctx, client, bucket, key, upload_id) =
            (ctx.clone(), dst.client.clone(), dst.bucket.clone(), e.dst_key.clone(), upload_id.clone());
        set.spawn(async move {
            let _permit = permit;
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
    if failed.is_some() {
        set.abort_all();
    }
    while let Some(joined) = set.join_next().await {
        match joined {
            Ok(Ok(p)) => parts.push(p),
            Ok(Err(f)) => {
                failed.get_or_insert(f);
            }
            Err(j) if j.is_cancelled() => {}
            Err(j) => {
                failed.get_or_insert(Fail::Fatal(j.to_string()));
            }
        }
    }
    drop(reader);
    let parts = match failed {
        Some(f) => Err(f),
        None if ctx.canceled() || parts.len() as u64 != count => Err(Fail::Canceled),
        None => {
            parts.sort_by_key(|p| p.part_number());
            Ok(parts)
        }
    };
    finish_multipart(ctx, dst, &e.dst_key, &upload_id, parts).await
}

/// Same account and bucket: refuse copies that land on themselves or inside the source.
pub fn check_target(same_bucket: bool, base: &str, selections: &[String], dst_prefix: &str) -> AppResult<()> {
    if !same_bucket {
        return Ok(());
    }
    if dst_prefix == base {
        return Err(AppError::Invalid("The items are already in this folder. Choose another one".into()));
    }
    if selections.iter().any(|s| (s.is_empty() || s.ends_with('/')) && dst_prefix.starts_with(s.as_str())) {
        return Err(AppError::Invalid("Can't copy a folder into itself".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::transfer::testkit::{ctx, fake_s3};

    fn entry(src: &str, dst: &str, body: &[u8]) -> CopyEntry {
        let tag = crate::transfer::upload::md5_b64(body).chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        CopyEntry { src_key: src.into(), dst_key: dst.into(), size: body.len() as u64, etag: Some(tag) }
    }

    #[tokio::test]
    async fn moves_between_accounts_and_resumes_a_dropped_source() {
        let (client, state) = fake_s3().await;
        let big: Vec<u8> = (0..(2 * PART_SIZE + 777)).map(|i| (i % 253) as u8).collect();
        {
            let mut s = state.lock().unwrap();
            s.objects.insert("src/photos/a b.jpg".into(), b"tiny".to_vec());
            s.objects.insert("src/photos/big.bin".into(), big.clone());
            s.cut_once.push("src/photos/big.bin".into());
        }
        let entries = vec![
            entry("photos/a b.jpg", "archive/photos/a b.jpg", b"tiny"),
            entry("photos/big.bin", "archive/photos/big.bin", &big),
        ];
        let src = Arc::new(Side { client: client.clone(), bucket: "src".into() });
        let dst = Arc::new(Side { client, bucket: "dst".into() });
        let c = ctx();
        run(&c, src, dst, false, Arc::new(Semaphore::new(6)), Arc::new(Semaphore::new(8)), entries).await;

        let job = c.snapshot();
        assert_eq!(job.failures, Vec::<String>::new());
        assert_eq!(job.files_done, 2);
        assert_eq!(job.bytes_done, big.len() as u64 + 4);
        let s = state.lock().unwrap();
        assert!(s.ranged_gets >= 1, "the dropped GET was not resumed");
        assert_eq!(s.bad_md5, 0);
        assert!(s.uploads.is_empty());
        assert_eq!(s.objects.get("dst/archive/photos/a b.jpg").map(Vec::as_slice), Some(&b"tiny"[..]));
        assert!(s.objects.get("dst/archive/photos/big.bin") == Some(&big), "streamed copy differs");
        assert!(s.objects.contains_key("src/photos/big.bin"));
        assert!(s.objects.contains_key("src/photos/a b.jpg"));
    }

    #[tokio::test]
    async fn copies_keep_every_header() {
        let (client, state) = fake_s3().await;
        let h = vec![
            ("cache-control".to_string(), "public, max-age=60".to_string()),
            ("content-disposition".to_string(), "attachment".to_string()),
            ("content-type".to_string(), "text/css".to_string()),
            ("x-amz-meta-owner".to_string(), "ana".to_string()),
        ];
        {
            let mut s = state.lock().unwrap();
            s.objects.insert("src/a.css".into(), b"body{}".to_vec());
            s.headers.insert("src/a.css".into(), h.clone());
        }
        // Between accounts the object streams through the app (GET, then PUT).
        let src = Arc::new(Side { client: client.clone(), bucket: "src".into() });
        let dst = Arc::new(Side { client: client.clone(), bucket: "dst".into() });
        let c = ctx();
        run(&c, src.clone(), dst.clone(), false, Arc::new(Semaphore::new(2)), Arc::new(Semaphore::new(2)), vec![entry("a.css", "a.css", b"body{}")]).await;
        assert_eq!(c.snapshot().failures, Vec::<String>::new());
        assert_eq!(state.lock().unwrap().headers["dst/a.css"], h);

        // Large objects are copied in parts; the headers are set on the new upload.
        let c = ctx();
        let new = Headers {
            content_type: Some("text/plain".into()),
            metadata: [("owner".to_string(), "bo".to_string())].into(),
            ..Default::default()
        };
        c.update(|j| j.mode = super::super::Mode::Metadata);
        let tag = quoted(&entry("a.css", "a.css", b"body{}").etag);
        assert!(multipart_copy(&c, &src, "a.css", &src, "a.css", 6, tag, &new).await.is_ok());
        let s = state.lock().unwrap();
        assert_eq!(s.objects["src/a.css"], b"body{}");
        assert_eq!(s.headers["src/a.css"], vec![("content-type".into(), "text/plain".into()), ("x-amz-meta-owner".into(), "bo".into())]);
    }

    #[tokio::test]
    async fn late_conflicts_preserve_destination_and_abort_multipart() {
        let (client, state) = fake_s3().await;
        let src = Arc::new(Side { client: client.clone(), bucket: "src".into() });
        let dst = Arc::new(Side { client, bucket: "dst".into() });
        for (server_side, size) in [(true, 3), (false, 3), (false, PART_SIZE + 1)] {
            let content = vec![7; size as usize];
            let item = entry("item", "item", &content);
            {
                let mut s = state.lock().unwrap();
                s.objects.insert("src/item".into(), content);
                s.objects.insert("dst/item".into(), b"new arrival".to_vec());
            }
            let c = ctx();
            run(&c, src.clone(), dst.clone(), server_side, Arc::new(Semaphore::new(1)),
                Arc::new(Semaphore::new(2)), vec![item]).await;
            assert_eq!(c.snapshot().files_failed, 1);
            let s = state.lock().unwrap();
            assert_eq!(s.objects["dst/item"], b"new arrival");
            assert!(s.uploads.is_empty());
        }
    }

    #[tokio::test]
    async fn copies_inside_one_account_on_the_server() {
        let (client, state) = fake_s3().await;
        state.lock().unwrap().objects.insert("b/docs/r.pdf".into(), b"%PDF".to_vec());
        let side = Arc::new(Side { client, bucket: "b".into() });
        let c = ctx();
        let e = vec![entry("docs/r.pdf", "backup/docs/r.pdf", b"%PDF")];
        run(&c, side.clone(), side, true, Arc::new(Semaphore::new(6)), Arc::new(Semaphore::new(8)), e).await;
        assert_eq!(c.snapshot().failures, Vec::<String>::new());
        let s = state.lock().unwrap();
        assert_eq!(s.objects.get("b/backup/docs/r.pdf").map(Vec::as_slice), Some(&b"%PDF"[..]));
        assert!(s.objects.contains_key("b/docs/r.pdf"), "copy removed the original");
    }

    #[tokio::test]
    async fn renames_a_folder_with_its_marker() {
        let (client, state) = fake_s3().await;
        {
            let mut s = state.lock().unwrap();
            s.objects.insert("b/p/old/".into(), Vec::new());
            s.objects.insert("b/p/old/a.txt".into(), b"aa".to_vec());
            s.objects.insert("b/p/old/sub/c.txt".into(), b"cc".to_vec());
            s.objects.insert("b/p/older/keep.txt".into(), b"k".to_vec());
        }
        let sel = vec!["p/old/".to_string()];
        let mut listing = enumerate(&client, "b", "p/", &sel, "p/").await.unwrap();
        listing.entries.append(&mut listing.markers);
        for e in &mut listing.entries {
            e.dst_key = renamed("p/", "p/old/", "new", &e.src_key);
        }
        let side = Arc::new(Side { client, bucket: "b".into() });
        let c = ctx();
        let (s6, s8) = (Arc::new(Semaphore::new(6)), Arc::new(Semaphore::new(8)));
        run(&c, side.clone(), side.clone(), true, s6, s8, listing.entries).await;
        assert_eq!(c.snapshot().failures, Vec::<String>::new());
        let s = state.lock().unwrap();
        let mut keys: Vec<&str> = s.objects.keys().map(String::as_str).collect();
        keys.sort();
        assert_eq!(keys, vec!["b/p/new/", "b/p/new/a.txt", "b/p/new/sub/c.txt", "b/p/old/", "b/p/old/a.txt", "b/p/old/sub/c.txt", "b/p/older/keep.txt"]);
    }

    #[test]
    fn rename_mapping_and_names() {
        assert_eq!(renamed("a/", "a/old.txt", "new.txt", "a/old.txt"), "a/new.txt");
        assert_eq!(renamed("a/", "a/old/", "new", "a/old/x/y.jpg"), "a/new/x/y.jpg");
        assert_eq!(renamed("a/", "a/old/", "new", "a/old/"), "a/new/");
        assert_eq!(renamed("", "top/", "renamed", "top/f"), "renamed/f");
        assert_eq!(clean_name("  report v2.pdf ").unwrap(), "report v2.pdf");
        assert!(clean_name("a/b").is_err());
        assert!(clean_name("  ").is_err());
        assert!(clean_name("..").is_err());
    }

    #[test]
    fn copy_source_encodes_the_key() {
        assert_eq!(copy_source("b", "photos/a b+c.jpg"), "b/photos/a%20b%2Bc.jpg");
        assert_eq!(copy_source("b", "café/ü.txt"), "b/caf%C3%A9/%C3%BC.txt");
    }

    #[test]
    fn rejects_copies_into_themselves() {
        let sel = vec!["photos/".to_string(), "a.txt".to_string()];
        assert!(check_target(true, "", &sel, "").is_err());
        assert!(check_target(true, "", &sel, "photos/2026/").is_err());
        assert!(check_target(true, "", &sel, "backup/").is_ok());
        assert!(check_target(false, "", &sel, "").is_ok());
    }

    #[test]
    fn keys_map_under_the_target() {
        let mut l = Listing::default();
        l.push("2026/shoot/a.jpg", 5, Some("\"abc\""), "2026/", "archive/");
        l.push("2026/shoot/", 0, None, "2026/", "archive/");
        assert_eq!(l.entries.len(), 1);
        assert_eq!(l.entries[0].dst_key, "archive/shoot/a.jpg");
        assert_eq!(l.entries[0].etag.as_deref(), Some("abc"));
    }
}
