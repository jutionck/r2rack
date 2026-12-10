//! Walk selected files and folders on one of your servers into a flat file list.
//! Shared by downloads (server to this computer) and uploads (server to R2).

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;

use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::servers::{Conn, Servers};

/// One file found below the selections.
#[derive(Debug, Clone)]
pub struct Found {
    /// Absolute remote path.
    pub path: String,
    pub size: u64,
    /// Seconds since the epoch.
    pub mtime: Option<u32>,
    /// Reached through a link (a link to a file).
    pub link: bool,
}

#[derive(Debug, Default)]
pub struct Walk {
    pub files: Vec<Found>,
    /// Every folder walked, parents before their children (selected folders first).
    pub folders: Vec<String>,
}

/// Walk `selections` (absolute paths; folders end with '/'). Links to files are
/// followed; links to folders inside a selected folder are not (they can loop).
/// Stops early, with what it has, when `canceled` returns true.
pub async fn walk(conn: &Conn, selections: &[String], canceled: &(dyn Fn() -> bool + Send + Sync)) -> AppResult<Walk> {
    let mut seen = HashSet::new();
    let mut out = Walk::default();
    let mut push = |out: &mut Walk, path: String, size: u64, mtime: Option<u32>, link: bool| {
        if seen.insert(path.clone()) {
            out.files.push(Found { path, size, mtime, link });
        }
    };
    for sel in selections {
        if !sel.ends_with('/') {
            let m = conn.sftp.metadata(sel.as_str()).await.map_err(|e| AppError::Other(format!("{sel}: {e}")))?;
            let link = conn.sftp.symlink_metadata(sel.as_str()).await.is_ok_and(|l| l.is_symlink());
            push(&mut out, sel.clone(), m.len(), m.mtime, link);
            continue;
        }
        let top = sel.trim_end_matches('/');
        let mut queue = VecDeque::from([if top.is_empty() { "/".to_string() } else { top.to_string() }]);
        while let Some(dir) = queue.pop_front() {
            if canceled() {
                return Ok(out);
            }
            let read = conn.sftp.read_dir(dir.as_str()).await.map_err(|e| AppError::Other(format!("{dir}: {e}")))?;
            out.folders.push(dir.clone());
            let mut items: Vec<_> = read.collect();
            items.sort_by_key(|e| e.file_name().to_string());
            for entry in items {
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
                    push(&mut out, full, m.len(), m.mtime, false);
                } else if ty.is_symlink()
                    && let Ok(m) = conn.sftp.metadata(full.as_str()).await
                    && m.is_regular()
                {
                    push(&mut out, full, m.len(), m.mtime, true);
                }
            }
        }
    }
    Ok(out)
}

/// Where a job gets its SFTP connection: the app's shared one per server, or (tests)
/// a fixed one.
#[derive(Clone)]
pub enum ConnSource {
    App(AppHandle, String),
    #[cfg(test)]
    Fixed(Arc<Conn>),
}

impl ConnSource {
    pub async fn get(&self) -> AppResult<Arc<Conn>> {
        match self {
            ConnSource::App(app, id) => app.state::<Servers>().get(app, id).await,
            #[cfg(test)]
            ConnSource::Fixed(c) => Ok(c.clone()),
        }
    }

    /// After a failure: forget the connection if it died, so the next call reconnects.
    pub async fn failed(&self) {
        match self {
            ConnSource::App(app, id) => app.state::<Servers>().drop_if_dead(id).await,
            #[cfg(test)]
            ConnSource::Fixed(_) => {}
        }
    }
}
