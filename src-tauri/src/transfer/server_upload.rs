//! Copy or move files from one of your servers into a bucket. Bytes go server → this
//! computer → R2: each file is read over SFTP and put with the same single PUT or
//! multipart upload (Content-MD5 on every request) as an upload from disk. A move
//! deletes each file on the server only after its upload finished, and afterwards
//! removes the folders it emptied (never a folder that still holds anything).

use std::sync::Arc;

use aws_sdk_s3::Client;
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::download::{Fail, until_canceled, with_retry};
use super::headers::Headers;
use super::server_download::{STALL, sftp_fail};
use super::server_walk::{self, ConnSource};
use super::upload::{self, Item, MAX_KEY, Origin};
use super::{JobCtx, Mode};
use crate::error::{AppError, AppResult};

/// Server files read at once in one job, so browsing the same server stays responsive.
const FILES_PER_JOB: usize = 4;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerUploadRequest {
    /// Copy or Move.
    pub mode: Mode,
    pub server_id: String,
    /// Remote folder stripped from paths to build keys (the folder being shown).
    pub base: String,
    /// Absolute remote paths; folders end with '/'.
    pub selections: Vec<String>,
    /// One selected folder: put its files straight under `prefix` (Migrate's "contents only").
    #[serde(default)]
    pub contents: bool,
    pub account_id: String,
    pub bucket: String,
    pub prefix: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SrvEntry {
    /// Absolute remote path; also the key the journal records as done.
    pub path: String,
    pub key: String,
    pub size: u64,
    pub mtime: Option<u32>,
    /// Reached through a link: copied, but a move never deletes it.
    #[serde(default)]
    pub link: bool,
}

/// What a plan found on the server.
pub struct Listing {
    pub entries: Vec<SrvEntry>,
    pub rejected: Vec<String>,
    /// Folders walked, parents first; a move removes the empty ones afterwards.
    pub folders: Vec<String>,
    /// Destination prefixes of selected folders (listed once to find existing keys).
    pub folder_prefixes: Vec<String>,
    /// Keys of selected single files (checked with HEAD).
    pub file_keys: Vec<String>,
}

fn with_slash(p: &str) -> String {
    if p.ends_with('/') { p.to_string() } else { format!("{p}/") }
}

/// The folder keys are built from: the shown folder, or the one selected folder itself
/// with `contents`.
fn key_base(req: &ServerUploadRequest) -> String {
    match req.selections.as_slice() {
        [one] if req.contents && one.ends_with('/') => one.clone(),
        _ => with_slash(&req.base),
    }
}

/// Destination key for a remote path, or None when it isn't below `base`.
pub fn key_for(path: &str, base: &str, prefix: &str) -> Option<String> {
    let rel = path.strip_prefix(base)?.trim_start_matches('/');
    (!rel.is_empty()).then(|| format!("{prefix}{rel}"))
}

/// Walk the selections on the server and map every file to its key.
pub async fn enumerate(conns: &ConnSource, req: &ServerUploadRequest) -> AppResult<Listing> {
    let conn = conns.get().await?;
    let walked = server_walk::walk(&conn, &req.selections, &|| false).await;
    if walked.is_err() {
        conns.failed().await;
    }
    let walked = walked?;
    let base = key_base(req);
    let mut out = Listing {
        entries: Vec::new(),
        rejected: Vec::new(),
        folders: walked.folders,
        folder_prefixes: Vec::new(),
        file_keys: Vec::new(),
    };
    for sel in &req.selections {
        if sel.ends_with('/') {
            match key_for(sel, &base, &req.prefix) {
                Some(k) => out.folder_prefixes.push(k),
                None => out.folder_prefixes.push(req.prefix.clone()), // contents only
            }
        } else if let Some(k) = key_for(sel, &base, &req.prefix) {
            out.file_keys.push(k);
        }
    }
    for f in walked.files {
        match key_for(&f.path, &base, &req.prefix) {
            Some(key) if key.len() > MAX_KEY => out.rejected.push(format!("{}: the name is too long for R2", f.path)),
            Some(key) => out.entries.push(SrvEntry { path: f.path, key, size: f.size, mtime: f.mtime, link: f.link }),
            None => out.rejected.push(format!("{}: not inside {}", f.path, base)),
        }
    }
    Ok(out)
}

pub fn headers(e: &SrvEntry) -> Headers {
    let mut h = Headers {
        content_type: Some(mime_guess::from_path(&e.key).first_raw().unwrap_or("application/octet-stream").to_string()),
        ..Headers::default()
    };
    // The modified time on the server, in the key rclone uses.
    if let Some(t) = e.mtime {
        h.metadata.insert("mtime".into(), t.to_string());
    }
    h
}

/// Upload every entry; with `delete_source`, delete each file on the server after its
/// upload succeeded (links are left in place).
#[allow(clippy::too_many_arguments)]
pub async fn run(
    ctx: &Arc<JobCtx>,
    conns: &ConnSource,
    client: &Client,
    bucket: &str,
    delete_source: bool,
    file_slots: Arc<Semaphore>,
    part_slots: Arc<Semaphore>,
    entries: Vec<SrvEntry>,
) {
    let job_slots = Arc::new(Semaphore::new(FILES_PER_JOB));
    let mut set = JoinSet::new();
    for e in entries {
        if ctx.canceled() {
            break;
        }
        let Ok(mine) = job_slots.clone().acquire_owned().await else { break };
        let Ok(permit) = file_slots.clone().acquire_owned().await else { break };
        let (ctx, client, bucket, part_slots, conns) =
            (ctx.clone(), client.clone(), bucket.to_string(), part_slots.clone(), conns.clone());
        set.spawn(async move {
            let _permits = (mine, permit);
            if ctx.canceled() {
                return;
            }
            let item = Item {
                origin: Origin::Server { conns: conns.clone(), path: e.path.clone(), mtime: e.mtime },
                key: e.key.clone(),
                size: e.size,
                headers: headers(&e),
            };
            match upload::put(&ctx, &client, &part_slots, &bucket, &item).await {
                Ok(()) => {}
                Err(Fail::Canceled) => return,
                Err(Fail::Retryable(m) | Fail::Fatal(m)) => return ctx.fail(format!("{}: {m}", e.path)),
            }
            if delete_source && !e.link {
                // Not canceled midway: the copy exists, so finish the move.
                if let Err(Fail::Retryable(m) | Fail::Fatal(m)) = with_retry(&ctx, || remove(&ctx, &conns, &e.path)).await {
                    return ctx.fail(format!("{}: copied, but it could not be deleted from the server: {m}", e.path));
                }
            }
            ctx.update(|j| j.files_done += 1);
            ctx.item_done(&e.path);
        });
        while set.try_join_next().is_some() {}
    }
    while set.join_next().await.is_some() {}
}

async fn remove(ctx: &JobCtx, conns: &ConnSource, path: &str) -> Result<(), Fail> {
    let conn = until_canceled(ctx, conns.get()).await.ok_or(Fail::Canceled)?.map_err(|e| Fail::Retryable(e.to_string()))?;
    let r = tokio::time::timeout(STALL, conn.sftp.remove_file(path)).await;
    match r {
        Ok(Ok(())) => Ok(()),
        // Already gone (a retry after a lost reply) counts as deleted.
        Ok(Err(e)) if e.to_string().to_lowercase().contains("no such file") => Ok(()),
        Ok(Err(e)) => {
            conns.failed().await;
            Err(sftp_fail(e))
        }
        Err(_) => {
            conns.failed().await;
            Err(Fail::Retryable("The server stopped answering".into()))
        }
    }
}

/// After a move: remove the walked folders that are now empty, deepest first. A
/// folder that still holds anything (links, new files, files that failed) stays.
pub async fn remove_empty_folders(conns: &ConnSource, folders: &[String]) {
    let Ok(conn) = conns.get().await else { return };
    let mut folders: Vec<&String> = folders.iter().filter(|f| f.as_str() != "/").collect();
    folders.sort_by_key(|f| std::cmp::Reverse(f.matches('/').count()));
    for f in folders {
        let empty = match conn.sftp.read_dir(f.as_str()).await {
            Ok(rd) => rd.into_iter().all(|e| matches!(e.file_name().as_str(), "." | "..")),
            Err(_) => false,
        };
        if empty {
            let _ = tokio::time::timeout(STALL, conn.sftp.remove_dir(f.as_str())).await;
        }
    }
}

/// Checks a request before planning.
pub fn validate(req: &ServerUploadRequest) -> AppResult<()> {
    if !matches!(req.mode, Mode::Copy | Mode::Move) {
        return Err(AppError::Invalid("Not a copy".into()));
    }
    if req.selections.is_empty() {
        return Err(AppError::Invalid("Nothing selected".into()));
    }
    if req.selections.iter().any(|s| !s.starts_with('/')) {
        return Err(AppError::Invalid("Paths on the server must be absolute".into()));
    }
    if req.contents && req.mode != Mode::Copy {
        return Err(AppError::Invalid("A folder's contents can only be copied".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(base: &str, selections: &[&str], contents: bool, prefix: &str) -> ServerUploadRequest {
        ServerUploadRequest {
            mode: Mode::Copy,
            server_id: "s".into(),
            base: base.into(),
            selections: selections.iter().map(|s| s.to_string()).collect(),
            contents,
            account_id: "a".into(),
            bucket: "b".into(),
            prefix: prefix.into(),
            label: "x".into(),
        }
    }

    #[test]
    fn keys_keep_folder_names_below_the_shown_folder() {
        let r = req("/home/ana", &["/home/ana/site/", "/home/ana/notes.txt"], false, "backup/");
        let base = key_base(&r);
        assert_eq!(key_for("/home/ana/site/css/a b.css", &base, &r.prefix).as_deref(), Some("backup/site/css/a b.css"));
        assert_eq!(key_for("/home/ana/notes.txt", &base, &r.prefix).as_deref(), Some("backup/notes.txt"));
        assert_eq!(key_for("/home/ana/café/ü.txt", &base, "").as_deref(), Some("café/ü.txt"));
        assert_eq!(key_for("/etc/passwd", &base, &r.prefix), None);
    }

    #[test]
    fn contents_only_drops_the_folder_name() {
        let r = req("/srv", &["/srv/www/"], true, "");
        let base = key_base(&r);
        assert_eq!(base, "/srv/www/");
        assert_eq!(key_for("/srv/www/index.html", &base, "").as_deref(), Some("index.html"));
        // From the root folder too.
        let r = req("/", &["/"], true, "root/");
        assert_eq!(key_for("/etc/hosts", &key_base(&r), &r.prefix).as_deref(), Some("root/etc/hosts"));
        let r = req("/", &["/etc/"], false, "");
        assert_eq!(key_for("/etc/hosts", &key_base(&r), "").as_deref(), Some("etc/hosts"));
    }

    #[test]
    fn requests_are_checked() {
        assert!(validate(&req("/a", &["/a/b/"], false, "")).is_ok());
        assert!(validate(&req("/a", &[], false, "")).is_err());
        assert!(validate(&req("/a", &["b/"], false, "")).is_err());
        let mut m = req("/a", &["/a/b/"], true, "");
        m.mode = Mode::Move;
        assert!(validate(&m).is_err());
    }

    #[test]
    fn headers_carry_type_and_mtime() {
        let e = SrvEntry { path: "/x/a.json".into(), key: "a.json".into(), size: 1, mtime: Some(1_700_000_000), link: false };
        let h = headers(&e);
        assert_eq!(h.content_type.as_deref(), Some("application/json"));
        assert_eq!(h.metadata.get("mtime").map(String::as_str), Some("1700000000"));
    }

    /// Against the test SSH server (see `servers.rs`): copy a folder with a multipart
    /// file into the fake S3, then move it and check the server side is gone.
    #[tokio::test]
    #[ignore]
    async fn real_server_copy_and_move() {
        let Ok(dir) = std::env::var("R2RACK_SSH_TEST") else { return };
        let dir = std::path::PathBuf::from(dir);
        let work = dir.join("data").join(format!("upload-{}", std::process::id()));
        std::fs::create_dir_all(work.join("sub").join("deep")).unwrap();
        let big: Vec<u8> = (0..(2 * upload::PART_SIZE + 777)).map(|i| (i % 253) as u8).collect();
        std::fs::write(work.join("big.bin"), &big).unwrap();
        std::fs::write(work.join("sub").join("a.txt"), b"hello server").unwrap();
        std::fs::write(work.join("sub").join("deep").join("b.txt"), b"bb").unwrap();
        let work_s = work.to_string_lossy().into_owned();
        let parent = work.parent().unwrap().to_string_lossy().into_owned();

        let conns = ConnSource::Fixed(Arc::new(crate::servers::test_connect(&dir).await));
        let (client, state) = crate::transfer::testkit::fake_s3().await;

        // Copy the folder: keys keep its name.
        let r = req(&parent, &[&format!("{work_s}/")], false, "in/");
        let listing = enumerate(&conns, &r).await.unwrap();
        assert_eq!(listing.entries.len(), 3);
        let ctx = crate::transfer::testkit::ctx();
        run(&ctx, &conns, &client, "b", false, Arc::new(Semaphore::new(6)), Arc::new(Semaphore::new(8)), listing.entries).await;
        let job = ctx.snapshot();
        assert_eq!(job.failures, Vec::<String>::new());
        assert_eq!(job.files_done, 3);
        let name = work.file_name().unwrap().to_string_lossy().into_owned();
        {
            let st = state.lock().unwrap();
            assert_eq!(st.bad_md5, 0);
            assert!(st.uploads.is_empty(), "multipart upload left open");
            assert!(st.objects.get(&format!("b/in/{name}/big.bin")) == Some(&big), "multipart object differs");
            assert_eq!(st.objects.get(&format!("b/in/{name}/sub/deep/b.txt")).map(Vec::as_slice), Some(&b"bb"[..]));
        }
        assert!(work.join("sub").join("a.txt").exists(), "copy must not delete");

        // Move the contents of `sub`: files and the emptied folders go away.
        let mut r = req(&work_s, &[&format!("{work_s}/sub/")], false, "moved/");
        r.mode = Mode::Move;
        let listing = enumerate(&conns, &r).await.unwrap();
        let ctx = crate::transfer::testkit::ctx();
        run(&ctx, &conns, &client, "b", true, Arc::new(Semaphore::new(6)), Arc::new(Semaphore::new(8)), listing.entries).await;
        assert_eq!(ctx.snapshot().files_done, 2);
        remove_empty_folders(&conns, &listing.folders).await;
        assert!(!work.join("sub").exists(), "emptied folders should be removed");
        assert!(work.join("big.bin").exists(), "files outside the selection stay");
        assert_eq!(state.lock().unwrap().objects.get("b/moved/sub/a.txt").map(Vec::as_slice), Some(&b"hello server"[..]));

        // A file that changes after it was listed fails instead of uploading a mix.
        std::fs::write(work.join("grows.log"), b"one").unwrap();
        let r = req(&work_s, &[&format!("{work_s}/grows.log")], false, "");
        let listing = enumerate(&conns, &r).await.unwrap();
        std::fs::write(work.join("grows.log"), b"one two").unwrap();
        let ctx = crate::transfer::testkit::ctx();
        run(&ctx, &conns, &client, "b", false, Arc::new(Semaphore::new(6)), Arc::new(Semaphore::new(8)), listing.entries).await;
        let job = ctx.snapshot();
        assert_eq!(job.files_failed, 1);
        assert!(job.failures[0].contains("changed on the server"), "{:?}", job.failures);
        std::fs::remove_dir_all(&work).unwrap();
    }
}
