//! Keeps the transfer queue across restarts.
//!
//! Each job is saved as a snapshot plus its `Spec` (exactly what it has to do). Items
//! that finished are recorded in `job_done`, so a resumed job only does the rest. All
//! writes go through one background writer that batches them in a transaction, so a
//! job with 100,000 files never waits on SQLite.

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::sync::mpsc::UnboundedReceiver;

use super::{CopyRequest, DownloadRequest, Job, Status, copy, delete, headers, metadata, server_download, server_upload, upload};
use crate::accounts::AppState;
use crate::error::AppResult;

/// Finished jobs kept in the history; older ones are dropped on startup.
const KEEP_FINISHED: usize = 100;
/// Messages written per transaction.
const BATCH: usize = 2000;

/// Everything a job needs to run again, without the webview.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Spec {
    Download {
        req: DownloadRequest,
    },
    Upload {
        account_id: String,
        bucket: String,
        prefix: String,
        entries: Vec<upload::UpEntry>,
    },
    Copy {
        req: CopyRequest,
        entries: Vec<copy::CopyEntry>,
        #[serde(default)]
        markers: copy::Markers,
    },
    Delete {
        account_id: String,
        bucket: String,
        prefix: String,
        entries: Vec<delete::DelEntry>,
        /// Delete the bucket itself once it's empty.
        #[serde(default)]
        delete_bucket: bool,
    },
    Metadata {
        account_id: String,
        bucket: String,
        prefix: String,
        entries: Vec<metadata::MetaEntry>,
        changes: headers::MetaChanges,
    },
    /// From one of your own servers over SFTP to this computer.
    ServerDownload {
        req: server_download::ServerDownloadRequest,
    },
    /// From one of your servers over SFTP into a bucket (copy or move).
    ServerUpload {
        req: server_upload::ServerUploadRequest,
        entries: Vec<server_upload::SrvEntry>,
        /// Folders walked; a move removes the ones it emptied.
        #[serde(default)]
        folders: Vec<String>,
    },
}

impl Spec {
    /// The other S3 service a migration reads from, if any.
    pub fn external(&self) -> Option<&crate::s3_source::SourceInfo> {
        match self {
            Spec::Copy { req, .. } => req.src_external.as_deref(),
            _ => None,
        }
    }
}

/// The job no longer needs its spec: drop a migration source's keychain secret.
fn forget_source(conn: &Connection, id: &str) {
    if let Ok(Some(spec)) = load_spec(conn, id)
        && let Some(info) = spec.external()
        && let Err(e) = crate::secrets::delete(&info.secret_key())
    {
        eprintln!("transfer journal: {e}");
    }
}

#[derive(Debug)]
pub enum Msg {
    /// Insert or update a job snapshot.
    Job(Box<Job>),
    /// A new job with its work.
    Spec(Box<Job>, String),
    /// One item of a job finished (upload/delete key, copy source key).
    Done(String, String),
    Remove(Vec<String>),
    /// Read behind all queued writes, so an immediate resume sees completed items.
    ReadForResume(String, tokio::sync::oneshot::Sender<AppResult<(Option<Spec>, HashSet<String>)>>),
    /// Items of a job to do again (they failed the check after copying).
    Undone(String, Vec<String>),
}

pub fn save_job(conn: &Connection, job: &Job) -> AppResult<()> {
    let json = serde_json::to_string(job).map_err(|e| crate::error::AppError::Other(e.to_string()))?;
    conn.execute(
        "INSERT INTO jobs (id, created_at, job) VALUES (?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET job = excluded.job",
        params![job.id, job.created_at, json],
    )?;
    Ok(())
}

fn apply(conn: &Connection, msg: Msg) -> AppResult<()> {
    match msg {
        Msg::Job(job) => {
            save_job(conn, &job)?;
            // Done or canceled jobs can't be resumed; drop what only a resume needs.
            if matches!(job.status, Status::Done | Status::Canceled) {
                forget_source(conn, &job.id);
                conn.execute("DELETE FROM job_done WHERE job_id = ?1", [&job.id])?;
                conn.execute("UPDATE jobs SET spec = NULL WHERE id = ?1", [&job.id])?;
            }
        }
        Msg::Spec(job, spec) => {
            save_job(conn, &job)?;
            conn.execute("UPDATE jobs SET spec = ?2 WHERE id = ?1", params![job.id, spec])?;
        }
        Msg::Done(id, key) => {
            conn.execute("INSERT OR IGNORE INTO job_done (job_id, key) VALUES (?1, ?2)", params![id, key])?;
        }
        Msg::Undone(id, keys) => {
            for key in keys {
                conn.execute("DELETE FROM job_done WHERE job_id = ?1 AND key = ?2", params![id, key])?;
            }
        }
        Msg::ReadForResume(id, reply) => {
            let _ = reply.send(load_spec(conn, &id).and_then(|spec| Ok((spec, load_done(conn, &id)?))));
        }
        Msg::Remove(ids) => {
            for id in ids {
                forget_source(conn, &id);
                conn.execute("DELETE FROM job_done WHERE job_id = ?1", [&id])?;
                conn.execute("DELETE FROM jobs WHERE id = ?1", [&id])?;
            }
        }
    }
    Ok(())
}

/// Write everything that arrives, a batch per transaction.
pub fn spawn_writer(app: AppHandle, mut rx: UnboundedReceiver<Msg>) {
    tauri::async_runtime::spawn(async move {
        while let Some(first) = rx.recv().await {
            let mut batch = vec![first];
            while batch.len() < BATCH {
                match rx.try_recv() {
                    Ok(m) => batch.push(m),
                    Err(_) => break,
                }
            }
            let app = app.clone();
            let _ = tokio::task::spawn_blocking(move || {
                let state = app.state::<AppState>();
                let mut conn = state.db.lock().unwrap();
                let Ok(tx) = conn.transaction() else { return };
                for m in batch {
                    if let Err(e) = apply(&tx, m) {
                        eprintln!("transfer journal: {e}");
                    }
                }
                let _ = tx.commit();
            })
            .await;
        }
    });
}

/// Saved jobs, oldest first. Unfinished ones come back as paused; the history is trimmed.
pub fn restore(conn: &Connection) -> AppResult<Vec<Job>> {
    let mut stmt = conn.prepare("SELECT job FROM jobs ORDER BY created_at")?;
    let rows: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
    let mut jobs: Vec<Job> = rows.iter().filter_map(|j| serde_json::from_str(j).ok()).collect();

    let finished = jobs.iter().filter(|j| j.status.finished()).count();
    let mut drop_finished = finished.saturating_sub(KEEP_FINISHED);
    let mut removed = Vec::new();
    jobs.retain(|j| {
        if j.status.finished() && drop_finished > 0 {
            drop_finished -= 1;
            removed.push(j.id.clone());
            return false;
        }
        true
    });
    apply(conn, Msg::Remove(removed))?;

    for j in jobs.iter_mut().filter(|j| !j.status.finished() && j.status != Status::Paused) {
        // The app closed while it ran or waited.
        j.status = Status::Paused;
        if !j.resumable {
            forget_source(conn, &j.id);
            j.status = Status::Canceled;
            j.error = Some("The app closed before this finished".into());
            j.finished_at = Some(super::now_ms());
        }
        save_job(conn, j)?;
    }
    Ok(jobs)
}

pub fn load_spec(conn: &Connection, id: &str) -> AppResult<Option<Spec>> {
    let spec: Option<Option<String>> = conn
        .query_row("SELECT spec FROM jobs WHERE id = ?1", [id], |r| r.get(0))
        .optional()?;
    Ok(spec.flatten().and_then(|s| serde_json::from_str(&s).ok()))
}

pub fn load_done(conn: &Connection, id: &str) -> AppResult<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT key FROM job_done WHERE job_id = ?1")?;
    let keys = stmt.query_map([id], |r| r.get(0))?.collect::<Result<_, _>>()?;
    Ok(keys)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transfer::Mode;

    fn job(id: &str, status: Status, created_at: i64, resumable: bool) -> Job {
        let mut j = crate::transfer::testkit::ctx().snapshot();
        j.id = id.into();
        j.mode = Mode::Upload;
        j.status = status;
        j.created_at = created_at;
        j.resumable = resumable;
        j
    }

    #[test]
    fn round_trip_and_resume_state() {
        let conn = crate::db::open_in_memory();
        let spec = Spec::Delete {
            account_id: "a".into(),
            bucket: "b".into(),
            prefix: "p/".into(),
            entries: vec![
                delete::DelEntry { key: "p/1".into(), size: 1 },
                delete::DelEntry { key: "p/2".into(), size: 2 },
            ],
            delete_bucket: false,
        };
        let running = job("run", Status::Running, 1, true);
        apply(&conn, Msg::Spec(Box::new(running), serde_json::to_string(&spec).unwrap())).unwrap();
        apply(&conn, Msg::Done("run".into(), "p/1".into())).unwrap();
        apply(&conn, Msg::Done("run".into(), "p/1".into())).unwrap();
        apply(&conn, Msg::Job(Box::new(job("zip", Status::Running, 2, false)))).unwrap();

        let jobs = restore(&conn).unwrap();
        assert_eq!(jobs[0].status, Status::Paused);
        assert_eq!(jobs[1].status, Status::Canceled);
        assert!(matches!(load_spec(&conn, "run").unwrap(), Some(Spec::Delete { entries, .. }) if entries.len() == 2));
        assert_eq!(load_done(&conn, "run").unwrap(), HashSet::from(["p/1".to_string()]));

        let mut finished = jobs[0].clone();
        finished.status = Status::Done;
        apply(&conn, Msg::Job(Box::new(finished))).unwrap();
        assert!(load_spec(&conn, "run").unwrap().is_none());
        assert!(load_done(&conn, "run").unwrap().is_empty());

        apply(&conn, Msg::Remove(vec!["run".into(), "zip".into()])).unwrap();
        assert!(restore(&conn).unwrap().is_empty());
    }

    #[test]
    fn trims_old_history() {
        let conn = crate::db::open_in_memory();
        for i in 0..(KEEP_FINISHED as i64 + 5) {
            apply(&conn, Msg::Job(Box::new(job(&format!("j{i}"), Status::Done, i, true)))).unwrap();
        }
        apply(&conn, Msg::Job(Box::new(job("paused", Status::Paused, 0, true)))).unwrap();
        let jobs = restore(&conn).unwrap();
        assert_eq!(jobs.len(), KEEP_FINISHED + 1);
        assert!(jobs.iter().any(|j| j.id == "paused"));
        assert!(!jobs.iter().any(|j| j.id == "j0"));
    }
}
