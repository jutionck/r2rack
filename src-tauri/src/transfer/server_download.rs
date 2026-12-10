//! Download jobs from your own servers over SFTP: one file, or folders kept as folders.

use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt as _};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::download::{Fail, create_part, io_fail, part_path, until_canceled, with_retry};
use super::{JobCtx, Mode, Status, paths};
use crate::error::{AppError, AppResult};
use crate::servers::{Conn, Servers};

/// A read that returns nothing for this long is treated as a dropped connection.
const STALL: Duration = Duration::from_secs(30);
const CHUNK: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerDownloadRequest {
    pub server_id: String,
    pub mode: Mode,
    /// Remote folder stripped from paths to build local names (the folder being shown).
    pub base: String,
    /// Absolute remote paths; folders end with '/'.
    pub selections: Vec<String>,
    /// Optional folder to put everything under.
    pub wrap: Option<String>,
    /// File path (mode file) or folder (mode folder), picked in the native dialog.
    pub dest: String,
    pub label: String,
}

struct Entry {
    path: String,
    parts: Vec<String>,
    size: u64,
    /// Seconds since the epoch.
    mtime: Option<u32>,
}

pub async fn run(ctx: &Arc<JobCtx>, app: &AppHandle, file_slots: Arc<Semaphore>, req: &ServerDownloadRequest) -> AppResult<()> {
    ctx.update(|j| j.status = Status::Listing);
    let entries = match app.state::<Servers>().get(app, &req.server_id).await {
        Ok(conn) => enumerate(ctx, &conn, req).await,
        Err(e) => Err(e),
    };
    if entries.is_err() {
        app.state::<Servers>().drop_if_dead(&req.server_id).await;
    }
    let entries = entries?;
    if ctx.canceled() {
        return Ok(());
    }
    if entries.is_empty() {
        return Err(AppError::Other("No files to download".into()));
    }
    ctx.update(|j| j.status = Status::Running);
    let dest = PathBuf::from(&req.dest);
    match req.mode {
        Mode::File => {
            let e = &entries[0];
            let _permit = file_slots.acquire_owned().await;
            match with_retry(ctx, || fetch(ctx, app, &req.server_id, e, &dest)).await {
                Ok(()) => {
                    ctx.update(|j| j.files_done += 1);
                    Ok(())
                }
                Err(Fail::Canceled) => Ok(()),
                Err(Fail::Retryable(m) | Fail::Fatal(m)) => Err(AppError::Other(m)),
            }
        }
        Mode::Folder => {
            let mut set = JoinSet::new();
            for e in entries {
                if ctx.canceled() {
                    break;
                }
                let permit = file_slots.clone().acquire_owned().await;
                let (ctx, app, id) = (ctx.clone(), app.clone(), req.server_id.clone());
                let path = paths::local_path(&dest, &e.parts);
                set.spawn(async move {
                    let _permit = permit;
                    if ctx.canceled() {
                        return;
                    }
                    if same_file(&path, &e).await {
                        ctx.update(|j| {
                            j.files_skipped += 1;
                            j.bytes_done += e.size;
                            j.bytes_skipped += e.size;
                        });
                        return;
                    }
                    match with_retry(&ctx, || fetch(&ctx, &app, &id, &e, &path)).await {
                        Ok(()) => ctx.update(|j| j.files_done += 1),
                        Err(Fail::Canceled) => {}
                        Err(Fail::Retryable(m) | Fail::Fatal(m)) => ctx.fail(format!("{}: {m}", e.path)),
                    }
                });
                while set.try_join_next().is_some() {}
            }
            while set.join_next().await.is_some() {}
            Ok(())
        }
        _ => Err(AppError::Invalid("Not a download".into())),
    }
}

/// Walk the selections into a flat file list. Links to files are followed; links to
/// folders inside a selected folder are not (they can loop).
async fn enumerate(ctx: &JobCtx, conn: &Conn, req: &ServerDownloadRequest) -> AppResult<Vec<Entry>> {
    let base = if req.base.ends_with('/') { req.base.clone() } else { format!("{}/", req.base) };
    let mut seen = HashSet::new();
    let mut taken = HashSet::new();
    let mut out = Vec::new();
    let mut push = |path: String, size: u64, mtime: Option<u32>| {
        if !seen.insert(path.clone()) {
            return;
        }
        let parts = if req.mode == Mode::File {
            Vec::new()
        } else {
            match paths::relative(&path, &base, req.wrap.as_deref()) {
                Some(p) => paths::make_unique(p, &mut taken),
                None => return,
            }
        };
        ctx.update(|j| {
            j.files_total += 1;
            j.bytes_total += size;
        });
        out.push(Entry { path, parts, size, mtime });
    };
    for sel in &req.selections {
        if !sel.ends_with('/') {
            let m = conn.sftp.metadata(sel.as_str()).await.map_err(|e| AppError::Other(format!("{sel}: {e}")))?;
            push(sel.clone(), m.len(), m.mtime);
            continue;
        }
        let top = sel.trim_end_matches('/');
        let mut queue = VecDeque::from([if top.is_empty() { "/".to_string() } else { top.to_string() }]);
        while let Some(dir) = queue.pop_front() {
            if ctx.canceled() {
                return Ok(out);
            }
            let read = conn.sftp.read_dir(dir.as_str()).await.map_err(|e| AppError::Other(format!("{dir}: {e}")))?;
            for entry in read {
                let name = entry.file_name().to_string();
                if name == "." || name == ".." {
                    continue;
                }
                let full = format!("{}/{name}", dir.trim_end_matches('/'));
                let ty = entry.file_type();
                if ty.is_dir() {
                    queue.push_back(full);
                } else if ty.is_file() {
                    let m = entry.metadata();
                    push(full, m.len(), m.mtime);
                } else if ty.is_symlink()
                    && let Ok(m) = conn.sftp.metadata(full.as_str()).await
                    && m.is_regular()
                {
                    push(full, m.len(), m.mtime);
                }
            }
        }
    }
    Ok(out)
}

/// Already downloaded: same size and modification time (set after each download).
async fn same_file(path: &Path, e: &Entry) -> bool {
    let Ok(meta) = tokio::fs::metadata(path).await else { return false };
    let local = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs());
    meta.is_file() && meta.len() == e.size && e.mtime.is_some() && local == e.mtime.map(u64::from)
}

fn sftp_fail(e: impl std::fmt::Display) -> Fail {
    let s = e.to_string();
    let low = s.to_lowercase();
    if low.contains("no such file") || low.contains("permission denied") {
        Fail::Fatal(s)
    } else {
        Fail::Retryable(s)
    }
}

/// One attempt: stream the file to `path` via `path.part`. Progress is rolled back on failure.
async fn fetch(ctx: &JobCtx, app: &AppHandle, server_id: &str, e: &Entry, path: &Path) -> Result<(), Fail> {
    let servers = app.state::<Servers>();
    let conn = match until_canceled(ctx, servers.get(app, server_id)).await.ok_or(Fail::Canceled)? {
        Ok(c) => c,
        Err(err) => return Err(Fail::Retryable(err.to_string())),
    };
    let opened = until_canceled(ctx, conn.sftp.open(e.path.as_str())).await.ok_or(Fail::Canceled)?;
    let mut remote = match opened {
        Ok(f) => f,
        Err(err) => {
            servers.drop_if_dead(server_id).await;
            return Err(sftp_fail(err));
        }
    };
    let result = write_file(ctx, &mut remote, e, path).await;
    if result.is_err() {
        servers.drop_if_dead(server_id).await;
    }
    result
}

/// Stream an open remote file to `path` via `path.part`, keeping its modified time.
async fn write_file(ctx: &JobCtx, remote: &mut russh_sftp::client::fs::File, e: &Entry, path: &Path) -> Result<(), Fail> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(io_fail)?;
    }
    let part = part_path(path);
    let mut file = create_part(&part).await.map_err(io_fail)?;
    let mut written: i64 = 0;
    let mut buf = vec![0u8; CHUNK];
    let streamed: Result<(), Fail> = async {
        loop {
            let read = until_canceled(ctx, tokio::time::timeout(STALL, remote.read(&mut buf)))
                .await
                .ok_or(Fail::Canceled)?
                .map_err(|_| Fail::Retryable("The server stopped sending data".into()))?
                .map_err(sftp_fail)?;
            if read == 0 {
                break;
            }
            file.write_all(&buf[..read]).await.map_err(io_fail)?;
            written += read as i64;
            ctx.add_bytes(read as i64);
        }
        file.flush().await.map_err(io_fail)
    }
    .await;
    drop(file);
    let streamed = match streamed {
        Ok(()) => {
            if let Some(t) = e.mtime
                && let Ok(f) = std::fs::File::options().write(true).open(&part)
            {
                let _ = f.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(u64::from(t)));
            }
            tokio::fs::rename(&part, path).await.map_err(io_fail)
        }
        err => err,
    };
    if streamed.is_err() {
        ctx.add_bytes(-written);
        let _ = tokio::fs::remove_file(&part).await;
    }
    streamed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transfer::download::tests::test_ctx;

    /// Against the test server described in `servers.rs`. Run with `--ignored`.
    #[tokio::test]
    #[ignore]
    async fn real_server_folder_download() {
        let Ok(dir) = std::env::var("R2RACK_SSH_TEST") else { return };
        let conn = crate::servers::test_connect(std::path::Path::new(&dir)).await;
        let data = format!("{dir}/data");
        let req = ServerDownloadRequest {
            server_id: String::new(),
            mode: Mode::Folder,
            base: format!("{data}/"),
            selections: vec![format!("{data}/site/"), format!("{data}/logs/")],
            wrap: Some("data".into()),
            dest: String::new(),
            label: String::new(),
        };
        let ctx = test_ctx();
        let entries = enumerate(&ctx, &conn, &req).await.unwrap();
        let mut rel: Vec<String> = entries.iter().map(|e| e.parts.join("/")).collect();
        rel.sort();
        // The link to a folder inside logs/ isn't followed.
        assert_eq!(rel, ["data/logs/app.log", "data/site/img/big.bin", "data/site/img/icon.svg", "data/site/readme.txt"]);
        assert_eq!(ctx.snapshot().files_total, 4);

        let out = tempdir();
        for e in &entries {
            let path = paths::local_path(&out, &e.parts);
            let mut remote = conn.sftp.open(e.path.as_str()).await.unwrap();
            assert!(write_file(&ctx, &mut remote, e, &path).await.is_ok());
            assert!(same_file(&path, e).await, "{}", e.path);
        }
        let big = std::fs::read(out.join("data/site/img/big.bin")).unwrap();
        assert_eq!(big, std::fs::read(format!("{data}/site/img/big.bin")).unwrap());
        assert_eq!(ctx.snapshot().bytes_done, entries.iter().map(|e| e.size).sum::<u64>());
        std::fs::remove_dir_all(out).unwrap();
    }

    fn tempdir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("r2rack-srv-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }
}
