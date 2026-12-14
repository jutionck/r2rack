//! Global transfer queue. Jobs run in the background on the Tauri (tokio) runtime;
//! progress is pushed to the frontend as `transfer-update` events.

pub mod copy;
pub mod delete;
pub mod download;
pub mod headers;
pub mod journal;
pub mod metadata;
pub mod paths;
pub mod server_download;
pub mod server_upload;
pub mod server_walk;
#[cfg(test)]
pub(crate) mod testkit;
pub mod upload;
mod verify;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Semaphore;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

use journal::{Msg, Spec};

use crate::accounts::account_client;
use crate::error::{AppError, AppResult};

/// Jobs running at the same time; others wait as `queued`.
const MAX_JOBS: usize = 3;
/// Object downloads in flight across all jobs.
const MAX_FILES: usize = 6;
/// Failure messages kept per job (the rest are only counted).
const MAX_FAILURES_KEPT: usize = 50;
/// Upload parts (or small files) held in memory across all jobs; each is up to 8 MiB
/// (larger only for files over ~70 GB).
const MAX_PARTS_IN_FLIGHT: usize = 8;
/// Picked or dropped source sets, and checked upload plans, kept until used.
const MAX_PENDING: usize = 16;
/// Names shown in an upload summary (the rest are only counted).
const MAX_LISTED: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    File,
    Folder,
    Zip,
    Upload,
    Copy,
    Move,
    Rename,
    Delete,
    Metadata,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Queued,
    /// Stopped by the user or by the app closing; `resume_transfer` continues it.
    Paused,
    Listing,
    Running,
    /// A migration checks the destination after copying.
    Verifying,
    Done,
    Error,
    Canceled,
}

impl Status {
    pub fn finished(self) -> bool {
        matches!(self, Status::Done | Status::Error | Status::Canceled)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub mode: Mode,
    pub label: String,
    pub account_id: String,
    pub account_name: String,
    pub bucket: String,
    pub dest: String,
    pub status: Status,
    pub files_total: u64,
    pub files_done: u64,
    pub files_skipped: u64,
    pub files_failed: u64,
    pub bytes_total: u64,
    pub bytes_done: u64,
    /// Part of `bytes_done` that was skipped (already synced), not transferred.
    pub bytes_skipped: u64,
    pub error: Option<String>,
    pub failures: Vec<String>,
    pub created_at: i64,
    pub finished_at: Option<i64>,
    /// Where an upload, copy or move writes to.
    pub target: Option<Target>,
    /// Its work is saved, so it can be resumed after a pause, a failure or a restart.
    #[serde(default)]
    pub resumable: bool,
    /// Old journals did not record overwrite consent. Resume those conservatively.
    #[serde(default)]
    pub replace_existing: bool,
    #[serde(default)]
    pub originals_retained: bool,
    /// Check the destination after copying (migrations).
    #[serde(default)]
    pub verify: bool,
    /// Files the last check confirmed at the destination.
    #[serde(default)]
    pub verified: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub account_id: String,
    pub account_name: String,
    pub bucket: String,
    pub prefix: String,
}

/// Shared, mutable state of one job.
pub struct JobCtx {
    id: String,
    job: Mutex<Job>,
    pub cancel: AtomicBool,
    /// Set with `cancel` when the user pauses: the job ends as `Paused`, not `Canceled`.
    paused: AtomicBool,
    /// Changed since the last `transfer-update` event.
    dirty: AtomicBool,
    /// Changed since the snapshot was last saved.
    unsaved: AtomicBool,
    resume_lock: tokio::sync::Mutex<()>,
    journal: Option<UnboundedSender<Msg>>,
}

impl JobCtx {
    pub fn update(&self, f: impl FnOnce(&mut Job)) {
        f(&mut self.job.lock().unwrap());
        self.dirty.store(true, Ordering::Relaxed);
        self.unsaved.store(true, Ordering::Relaxed);
    }

    /// One item finished; a resumed job skips it.
    pub fn item_done(&self, key: &str) {
        if let Some(tx) = &self.journal {
            let _ = tx.send(Msg::Done(self.id.clone(), key.to_string()));
        }
    }

    fn persist(&self) {
        if let Some(tx) = &self.journal {
            self.unsaved.store(false, Ordering::Relaxed);
            let _ = tx.send(Msg::Job(Box::new(self.snapshot())));
        }
    }

    pub fn snapshot(&self) -> Job {
        self.job.lock().unwrap().clone()
    }

    fn destination_condition(&self) -> Option<String> {
        let job = self.job.lock().unwrap();
        (!job.replace_existing && job.mode != Mode::Metadata).then(|| "*".into())
    }

    fn begin_resume(&self, previous: Status, reset: impl FnOnce(&mut Job)) -> AppResult<()> {
        let mut job = self.job.lock().unwrap();
        if job.status != previous {
            return Err(AppError::Invalid("Transfer status changed while resuming".into()));
        }
        self.cancel.store(false, Ordering::Relaxed);
        self.paused.store(false, Ordering::Relaxed);
        job.status = Status::Queued;
        reset(&mut job);
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    pub fn canceled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    pub fn add_bytes(&self, delta: i64) {
        self.update(|j| j.bytes_done = j.bytes_done.saturating_add_signed(delta));
    }

    /// Items to do again on the next resume (they failed the check after copying).
    fn undo(&self, keys: Vec<String>) {
        if let Some(tx) = &self.journal {
            let _ = tx.send(Msg::Undone(self.id.clone(), keys));
        }
    }

    pub fn fail(&self, what: String) {
        self.update(|j| {
            j.files_failed += 1;
            if j.failures.len() < MAX_FAILURES_KEPT {
                j.failures.push(what);
            }
        });
    }
}

/// Local files the user picked in a dialog or dropped on the window.
struct Sources {
    token: String,
    paths: Vec<PathBuf>,
}

/// A checked upload or copy waiting for the user to decide about existing objects.
struct Plan {
    id: String,
    label: String,
    /// Destination keys that already exist.
    existing: HashSet<String>,
    /// Upload, Copy or Delete; never Download.
    work: Spec,
}

pub struct Transfers {
    jobs: Mutex<Vec<Arc<JobCtx>>>,
    /// Upload sources the user chose natively. `plan_upload` only reads paths from
    /// here, so the webview alone can't pick files to send.
    sources: Mutex<Vec<Sources>>,
    plans: Mutex<Vec<Plan>>,
    part_slots: Arc<Semaphore>,
    /// Destinations the user picked in a native dialog. `enqueue_download` only writes
    /// to one of these, so the webview alone can't choose where files land.
    picked: Mutex<HashSet<String>>,
    job_slots: Arc<Semaphore>,
    pub file_slots: Arc<Semaphore>,
    journal: UnboundedSender<Msg>,
    /// Taken once by `journal::spawn_writer`.
    journal_rx: Mutex<Option<UnboundedReceiver<Msg>>>,
}

impl Default for Transfers {
    fn default() -> Self {
        let (journal, rx) = unbounded_channel();
        Self {
            journal,
            journal_rx: Mutex::new(Some(rx)),
            jobs: Mutex::new(Vec::new()),
            sources: Mutex::new(Vec::new()),
            plans: Mutex::new(Vec::new()),
            part_slots: Arc::new(Semaphore::new(MAX_PARTS_IN_FLIGHT)),
            picked: Mutex::new(HashSet::new()),
            job_slots: Arc::new(Semaphore::new(MAX_JOBS)),
            file_slots: Arc::new(Semaphore::new(MAX_FILES)),
        }
    }
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Load saved jobs and start the journal writer. Called once from `setup`, after the
/// database is managed.
pub fn restore(app: &AppHandle) -> AppResult<()> {
    let state = app.state::<Transfers>();
    let jobs = journal::restore(&app.state::<crate::accounts::AppState>().db.lock().unwrap())?;
    {
        let mut list = state.jobs.lock().unwrap();
        for job in jobs {
            list.push(Arc::new(JobCtx {
                id: job.id.clone(),
                job: Mutex::new(job),
                cancel: AtomicBool::new(false),
                paused: AtomicBool::new(false),
                dirty: AtomicBool::new(false),
                unsaved: AtomicBool::new(false),
                resume_lock: Default::default(),
                journal: Some(state.journal.clone()),
            }));
        }
    }
    if let Some(rx) = state.journal_rx.lock().unwrap().take() {
        journal::spawn_writer(app.clone(), rx);
    }
    Ok(())
}

/// Emits snapshots of changed jobs every 250 ms and saves them every 2 s. Started
/// once from `setup`.
pub fn spawn_ticker(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut tick: u32 = 0;
        loop {
            tokio::time::sleep(Duration::from_millis(250)).await;
            tick = tick.wrapping_add(1);
            let state = app.state::<Transfers>();
            if tick.is_multiple_of(8) {
                for c in state.jobs.lock().unwrap().iter() {
                    if c.unsaved.load(Ordering::Relaxed) {
                        c.persist();
                    }
                }
            }
            let dirty: Vec<Job> = state
                .jobs
                .lock()
                .unwrap()
                .iter()
                .filter(|c| c.dirty.swap(false, Ordering::Relaxed))
                .map(|c| c.snapshot())
                .collect();
            for job in dirty {
                let _ = app.emit("transfer-update", job);
            }
        }
    });
}

/// What to download. Keys/prefixes are relative to the bucket root.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
    pub account_id: String,
    pub bucket: String,
    pub mode: Mode,
    /// Stripped from keys to build local paths / ZIP entry names.
    pub base_prefix: String,
    /// Object keys, or prefixes ending in '/' (or "" for the whole bucket) to download recursively.
    pub selections: Vec<String>,
    /// Optional top-level folder name to put everything under (e.g. the bucket name).
    pub wrap: Option<String>,
    /// File path (mode file/zip) or directory (mode folder).
    pub dest: String,
    pub label: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PickKind {
    File,
    Folder,
    Zip,
}

/// Native save/folder dialog for a download destination. Returns None if dismissed.
#[tauri::command]
pub async fn pick_destination(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    kind: PickKind,
    default_name: Option<String>,
) -> AppResult<Option<String>> {
    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let d = dialog_app.dialog().file();
        match kind {
            PickKind::Folder => d.set_title("Choose a destination folder").blocking_pick_folder(),
            PickKind::File => {
                let d = d.set_title("Save file");
                match default_name {
                    Some(n) => d.set_file_name(n).blocking_save_file(),
                    None => d.blocking_save_file(),
                }
            }
            PickKind::Zip => d
                .set_title("Save as ZIP")
                .add_filter("ZIP", &["zip"])
                .set_file_name(default_name.unwrap_or_else(|| "download.zip".into()))
                .blocking_save_file(),
        }
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?;
    let Some(fp) = picked else { return Ok(None) };
    let path = fp.into_path().map_err(|e| AppError::Other(e.to_string()))?;
    let path = path.to_string_lossy().into_owned();
    transfers.picked.lock().unwrap().insert(path.clone());
    Ok(Some(path))
}

/// Download files or folders from one of your servers to a destination picked in the dialog.
#[tauri::command]
pub async fn enqueue_server_download(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    req: server_download::ServerDownloadRequest,
) -> AppResult<Job> {
    if !matches!(req.mode, Mode::File | Mode::Folder) {
        return Err(AppError::Invalid("Not a download".into()));
    }
    if req.selections.is_empty() {
        return Err(AppError::Invalid("Nothing selected".into()));
    }
    if req.mode == Mode::File && (req.selections.len() != 1 || req.selections[0].ends_with('/')) {
        return Err(AppError::Invalid("File mode takes exactly one file".into()));
    }
    if !transfers.picked.lock().unwrap().remove(&req.dest) {
        return Err(AppError::Invalid("Choose the download destination in the dialog".into()));
    }
    let label = req.label.clone();
    start(&app, &transfers, Spec::ServerDownload { req }, label, 0, 0, false, false).await
}

#[tauri::command]
pub async fn enqueue_download(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    req: DownloadRequest,
) -> AppResult<Job> {
    if !matches!(req.mode, Mode::File | Mode::Folder | Mode::Zip) {
        return Err(AppError::Invalid("Not a download".into()));
    }
    if req.selections.is_empty() {
        return Err(AppError::Invalid("Nothing selected".into()));
    }
    if req.mode == Mode::File && (req.selections.len() != 1 || req.selections[0].ends_with('/')) {
        return Err(AppError::Invalid("File mode takes exactly one object".into()));
    }
    if !transfers.picked.lock().unwrap().remove(&req.dest) {
        return Err(AppError::Invalid("Choose the download destination in the dialog".into()));
    }
    let label = req.label.clone();
    start(&app, &transfers, Spec::Download { req }, label, 0, 0, false, false).await
}

/// Accounts and clients a spec needs: the source, and for a copy the destination.
struct Resolved {
    acc: crate::accounts::Account,
    client: aws_sdk_s3::Client,
    dst: Option<(crate::accounts::Account, aws_sdk_s3::Client)>,
}

async fn resolve(app: &AppHandle, spec: &Spec) -> AppResult<Resolved> {
    let (src, dst) = match spec {
        Spec::Download { req } => (req.account_id.clone(), None),
        Spec::Upload { account_id, .. } | Spec::Delete { account_id, .. } | Spec::Metadata { account_id, .. } => {
            (account_id.clone(), None)
        }
        Spec::Copy { req, .. } => (req.src_account_id.clone(), Some(req.dst_account_id.clone())),
        Spec::ServerDownload { .. } => return Err(AppError::Invalid("Not an R2 transfer".into())),
        Spec::ServerUpload { req, .. } => {
            // The job shows the server as its source; the client writes to the destination.
            let dst = account_client(app.clone(), req.account_id.clone()).await?;
            let acc = crate::servers::pseudo_account(app, &req.server_id)?;
            return Ok(Resolved { acc, client: dst.1.clone(), dst: Some(dst) });
        }
    };
    let (acc, client) = match spec {
        Spec::Copy { req: CopyRequest { src_external: Some(info), .. }, .. } => {
            (info.pseudo_account(), crate::s3_source::client(app, info)?)
        }
        _ => account_client(app.clone(), src).await?,
    };
    let dst = match dst {
        Some(id) => Some(account_client(app.clone(), id).await?),
        None => None,
    };
    if let (Spec::Copy { req, .. }, Some((target, _))) = (spec, &dst) {
        req.check_target(&acc.account_id, &target.account_id)?;
    }
    Ok(Resolved { acc, client, dst })
}

/// The job row for a new spec. `files_total` counts skipped files too.
fn job_for(spec: &Spec, r: &Resolved, label: String, files_total: u64, files_skipped: u64) -> Job {
    let target = |acc: &crate::accounts::Account, bucket: &str, prefix: &str| Target {
        account_id: acc.id.clone(),
        account_name: acc.name.clone(),
        bucket: bucket.to_string(),
        prefix: prefix.to_string(),
    };
    let mut job = match spec {
        Spec::Download { req } => new_job(req.mode, label, &r.acc, req.bucket.clone(), req.dest.clone()),
        Spec::Upload { bucket, prefix, entries, .. } => {
            let mut j = new_job(Mode::Upload, label, &r.acc, bucket.clone(), format!("{bucket}/{prefix}"));
            j.bytes_total = entries.iter().map(|e| e.size).sum();
            j.target = Some(target(&r.acc, bucket, prefix));
            j
        }
        Spec::Copy { req, entries, .. } => {
            let dst = r.dst.as_ref().map_or(&r.acc, |(a, _)| a);
            let dest = format!("{}/{}", req.dst_bucket, req.dst_prefix);
            let mut j = new_job(req.mode, label, &r.acc, req.src_bucket.clone(), dest);
            j.bytes_total = entries.iter().map(|e| e.size).sum();
            j.target = Some(target(dst, &req.dst_bucket, &req.dst_prefix));
            j
        }
        Spec::Delete { bucket, prefix, entries, .. } => {
            let mut j = new_job(Mode::Delete, label, &r.acc, bucket.clone(), format!("{bucket}/{prefix}"));
            j.bytes_total = entries.iter().map(|e| e.size).sum();
            j.target = Some(target(&r.acc, bucket, prefix));
            j
        }
        Spec::Metadata { bucket, prefix, entries, .. } => {
            let mut j = new_job(Mode::Metadata, label, &r.acc, bucket.clone(), format!("{bucket}/{prefix}"));
            j.bytes_total = entries.iter().map(|e| e.size).sum();
            j.target = Some(target(&r.acc, bucket, prefix));
            j
        }
        Spec::ServerDownload { req } => new_job(req.mode, label, &r.acc, req.base.clone(), req.dest.clone()),
        Spec::ServerUpload { req, entries, .. } => {
            let dst = r.dst.as_ref().map_or(&r.acc, |(a, _)| a);
            let dest = format!("{}/{}", req.bucket, req.prefix);
            let mut j = new_job(req.mode, label, &r.acc, req.base.clone(), dest);
            j.bytes_total = entries.iter().map(|e| e.size).sum();
            j.target = Some(target(dst, &req.bucket, &req.prefix));
            j
        }
    };
    job.files_total = files_total;
    job.files_skipped = files_skipped;
    job.resumable = true;
    job
}

/// Save a new job with its work and start it.
async fn start(
    app: &AppHandle,
    transfers: &Transfers,
    spec: Spec,
    label: String,
    files_total: u64,
    files_skipped: u64,
    verify: bool,
    replace_existing: bool,
) -> AppResult<Job> {
    if let Spec::ServerDownload { req } = &spec {
        let acc = crate::servers::pseudo_account(app, &req.server_id)?;
        let job = new_job(req.mode, label, &acc, req.base.clone(), req.dest.clone());
        let mut job = Job { resumable: true, ..job };
        job.files_total = files_total;
        let ctx = register(transfers, &job);
        let json = serde_json::to_string(&spec).map_err(|e| AppError::Other(e.to_string()))?;
        let _ = transfers.journal.send(Msg::Spec(Box::new(job.clone()), json));
        launch_server(app, transfers, ctx, spec);
        return Ok(job);
    }
    if let Some(info) = spec.external() {
        crate::s3_source::persist(app, info)?;
    }
    let r = resolve(app, &spec).await?;
    let mut job = job_for(&spec, &r, label, files_total, files_skipped);
    job.verify = verify;
    job.replace_existing = replace_existing;
    let ctx = register(transfers, &job);
    let json = serde_json::to_string(&spec).map_err(|e| AppError::Other(e.to_string()))?;
    let _ = transfers.journal.send(Msg::Spec(Box::new(job.clone()), json));
    launch(app, transfers, ctx, spec, r, HashSet::new());
    Ok(job)
}

/// Run a server download in the background (it needs no R2 account).
fn launch_server(app: &AppHandle, transfers: &Transfers, ctx: Arc<JobCtx>, spec: Spec) {
    let Spec::ServerDownload { req } = spec else { return };
    let job_slots = transfers.job_slots.clone();
    let file_slots = transfers.file_slots.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(_slot) = download::until_canceled(&ctx, job_slots.acquire_owned()).await else {
            finish(&ctx, Ok(()), "transfer");
            return;
        };
        let result = server_download::run(&ctx, &app, file_slots, &req).await;
        finish(&ctx, result, "download");
    });
}

/// Run a job in the background, skipping items in `done` (a resumed job).
fn launch(app: &AppHandle, transfers: &Transfers, ctx: Arc<JobCtx>, spec: Spec, r: Resolved, done: HashSet<String>) {
    let app = app.clone();
    let job_slots = transfers.job_slots.clone();
    let file_slots = transfers.file_slots.clone();
    let part_slots = transfers.part_slots.clone();
    tauri::async_runtime::spawn(async move {
        let Some(_slot) = download::until_canceled(&ctx, job_slots.acquire_owned()).await else {
            finish(&ctx, Ok(()), "transfer");
            return;
        };
        match spec {
            Spec::Download { req } => {
                let result = download::run(&ctx, &r.client, file_slots, &req).await;
                finish(&ctx, result, "download");
            }
            Spec::Upload { bucket, prefix, entries, .. } => {
                let expects: Vec<_> = entries
                    .iter()
                    .map(|e| verify::Expect { key: e.key.clone(), size: e.size, etag: None, done_key: e.key.clone() })
                    .collect();
                let entries: Vec<_> = entries.into_iter().filter(|e| !done.contains(&e.key)).collect();
                ctx.update(|j| j.status = Status::Running);
                upload::run(&ctx, &r.client, file_slots, part_slots, &bucket, entries).await;
                let result = check_after(&ctx, &r.client, &bucket, &prefix, expects).await;
                finish(&ctx, result, "upload");
            }
            Spec::Copy { req, entries, markers } => {
                let expects: Vec<_> = entries
                    .iter()
                    .map(|e| verify::Expect {
                        key: e.dst_key.clone(),
                        size: e.size,
                        etag: e.etag.clone(),
                        done_key: e.src_key.clone(),
                    })
                    .collect();
                let entries: Vec<_> = entries.into_iter().filter(|e| !done.contains(&e.src_key)).collect();
                let (dst_acc, dst_client) = r.dst.unwrap_or((r.acc.clone(), r.client.clone()));
                let same_account = r.acc.id == dst_acc.id;
                let src = Arc::new(copy::Side { client: r.client, bucket: req.src_bucket });
                let dst = Arc::new(copy::Side { client: dst_client, bucket: req.dst_bucket });
                let verb = match req.mode {
                    Mode::Move => "move",
                    Mode::Rename => "rename",
                    _ => "copy",
                };
                ctx.update(|j| {
                    j.status = Status::Running;
                    j.originals_retained = matches!(req.mode, Mode::Move | Mode::Rename);
                });
                copy::run(&ctx, src.clone(), dst.clone(), same_account, file_slots, part_slots, entries).await;
                if !ctx.canceled() && ctx.snapshot().files_failed == 0 && !markers.is_empty() {
                    // Older journals stored folder markers separately from file entries.
                    copy::restore_markers(&ctx, &src, &dst, &req.base_prefix, &req.dst_prefix, markers).await;
                }
                let result = check_after(&ctx, &dst.client, &dst.bucket, &req.dst_prefix, expects).await;
                finish(&ctx, result, verb);
            }
            Spec::Delete { bucket, entries, delete_bucket, .. } => {
                let entries: Vec<_> = entries.into_iter().filter(|e| !done.contains(&e.key)).collect();
                ctx.update(|j| j.status = Status::Running);
                delete::run(&ctx, &r.client, &bucket, file_slots, entries).await;
                let result = if delete_bucket && !ctx.canceled() && ctx.snapshot().files_failed == 0 {
                    crate::buckets::delete_empty(&r.client, &bucket).await
                } else {
                    Ok(())
                };
                finish(&ctx, result, "delete");
            }
            Spec::Metadata { bucket, entries, changes, .. } => {
                let entries: Vec<_> = entries.into_iter().filter(|e| !done.contains(&e.key)).collect();
                ctx.update(|j| j.status = Status::Running);
                metadata::run(&ctx, &r.client, &bucket, file_slots, entries, changes).await;
                finish(&ctx, Ok(()), "update");
            }
            Spec::ServerDownload { .. } => finish(&ctx, Err(AppError::Invalid("Not an R2 transfer".into())), "download"),
            Spec::ServerUpload { req, entries, folders } => {
                let expects: Vec<_> = entries
                    .iter()
                    .map(|e| verify::Expect { key: e.key.clone(), size: e.size, etag: None, done_key: e.path.clone() })
                    .collect();
                let entries: Vec<_> = entries.into_iter().filter(|e| !done.contains(&e.path)).collect();
                let conns = server_walk::ConnSource::App(app.clone(), req.server_id.clone());
                let delete_source = req.mode == Mode::Move;
                ctx.update(|j| j.status = Status::Running);
                server_upload::run(&ctx, &conns, &r.client, &req.bucket, delete_source, file_slots, part_slots, entries).await;
                if delete_source && !ctx.canceled() && ctx.snapshot().files_failed == 0 {
                    server_upload::remove_empty_folders(&conns, &folders).await;
                }
                let result = check_after(&ctx, &r.client, &req.bucket, &req.prefix, expects).await;
                finish(&ctx, result, if delete_source { "move" } else { "copy" });
            }
        }
    });
}

fn new_job(mode: Mode, label: String, acc: &crate::accounts::Account, bucket: String, dest: String) -> Job {
    Job {
        id: uuid::Uuid::new_v4().to_string(),
        mode,
        label,
        account_id: acc.id.clone(),
        account_name: acc.name.clone(),
        bucket,
        dest,
        status: Status::Queued,
        files_total: 0,
        files_done: 0,
        files_skipped: 0,
        files_failed: 0,
        bytes_total: 0,
        bytes_done: 0,
        bytes_skipped: 0,
        error: None,
        failures: Vec::new(),
        created_at: now_ms(),
        finished_at: None,
        target: None,
        resumable: false,
        verify: false,
        verified: None,
        replace_existing: false,
        originals_retained: false,
    }
}

fn register(transfers: &Transfers, job: &Job) -> Arc<JobCtx> {
    let ctx = Arc::new(JobCtx {
        id: job.id.clone(),
        job: Mutex::new(job.clone()),
        cancel: AtomicBool::new(false),
        paused: AtomicBool::new(false),
        dirty: AtomicBool::new(true),
        unsaved: AtomicBool::new(false),
        resume_lock: Default::default(),
        journal: Some(transfers.journal.clone()),
    });
    transfers.jobs.lock().unwrap().push(ctx.clone());
    ctx
}

/// For a migration that copied everything: confirm the destination. Files that are
/// missing or differ count as failed and are done again by Retry.
async fn check_after(
    ctx: &JobCtx,
    client: &aws_sdk_s3::Client,
    bucket: &str,
    prefix: &str,
    expects: Vec<verify::Expect>,
) -> AppResult<()> {
    let job = ctx.snapshot();
    if !job.verify || ctx.canceled() || job.files_failed > 0 {
        return Ok(());
    }
    ctx.update(|j| j.status = Status::Verifying);
    let total = expects.len() as u64;
    match verify::run(ctx, client, bucket, prefix, expects).await {
        Ok(bad) => {
            if !bad.is_empty() {
                ctx.undo(bad.iter().map(|m| m.expect.done_key.clone()).collect());
            }
            ctx.update(|j| {
                for m in &bad {
                    j.files_done = j.files_done.saturating_sub(1);
                    j.bytes_done = j.bytes_done.saturating_sub(m.expect.size);
                }
                j.verified = Some(total - bad.len() as u64);
            });
            for m in bad {
                ctx.fail(format!("{}: {}", m.expect.key, m.reason));
            }
            Ok(())
        }
        Err(download::Fail::Canceled) => Ok(()),
        Err(download::Fail::Retryable(e) | download::Fail::Fatal(e)) => {
            Err(AppError::Other(format!("Everything was copied, but checking the destination failed: {e}")))
        }
    }
}

/// Final status of a job; `verb` completes "N files failed to …".
fn finish(ctx: &JobCtx, result: AppResult<()>, verb: &str) {
    ctx.update(|j| {
        j.finished_at = Some(now_ms());
        j.status = match &result {
            _ if ctx.paused.load(Ordering::Relaxed) => {
                j.finished_at = None;
                Status::Paused
            }
            _ if ctx.canceled() => Status::Canceled,
            Err(e) => {
                j.error = Some(e.to_string());
                Status::Error
            }
            Ok(()) if j.files_failed > 0 => {
                j.error = Some(format!("{} failed to {verb}", crate::error::count(j.files_failed, "file")));
                Status::Error
            }
            Ok(()) => Status::Done,
        };
    });
    ctx.persist();
}

/// Local items chosen for an upload. Only names go to the webview, never full paths.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSet {
    pub token: String,
    pub names: Vec<String>,
    pub count: usize,
}

impl Transfers {
    /// Remember natively chosen paths and return a token the webview can refer to.
    pub fn add_sources(&self, paths: Vec<PathBuf>) -> SourceSet {
        let token = uuid::Uuid::new_v4().to_string();
        let names = paths
            .iter()
            .take(MAX_LISTED)
            .map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
            .collect();
        let count = paths.len();
        let mut sources = self.sources.lock().unwrap();
        if sources.len() >= MAX_PENDING {
            sources.remove(0);
        }
        sources.push(Sources { token: token.clone(), paths });
        SourceSet { token, names, count }
    }
}

/// Native dialog to choose files (or one folder) to upload. Returns None if dismissed.
#[tauri::command]
pub async fn pick_upload_sources(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    folder: bool,
) -> AppResult<Option<SourceSet>> {
    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let d = dialog_app.dialog().file();
        if folder {
            d.set_title("Choose a folder to upload").blocking_pick_folder().map(|p| vec![p])
        } else {
            d.set_title("Choose files to upload").blocking_pick_files()
        }
    })
    .await
    .map_err(|e| AppError::Other(e.to_string()))?;
    let Some(picked) = picked else { return Ok(None) };
    let paths = picked
        .into_iter()
        .map(|p| p.into_path().map_err(|e| AppError::Other(e.to_string())))
        .collect::<AppResult<Vec<_>>>()?;
    if paths.is_empty() {
        return Ok(None);
    }
    Ok(Some(transfers.add_sources(paths)))
}

/// What an upload or copy will do, shown before it starts.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanSummary {
    pub id: String,
    pub files: usize,
    pub bytes: u64,
    /// Keys (relative to the target folder) that already exist; first few only.
    pub existing: Vec<String>,
    pub existing_count: usize,
    pub existing_bytes: u64,
    /// Items that can't be transferred, with the reason; first few only.
    pub rejected: Vec<String>,
    pub rejected_count: usize,
    /// Estimated billed requests for every file, and for only the files not there yet.
    pub ops_all: Ops,
    pub ops_new: Ops,
}

/// Estimated R2 requests by class (list calls made while planning not included).
#[derive(Debug, Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ops {
    pub class_a: u64,
    pub class_b: u64,
}

/// Fill `ops_all` / `ops_new` from (key, size) items, `per_file` giving (A, B) per size.
fn estimate<'a>(
    s: &mut PlanSummary,
    items: impl Iterator<Item = (&'a str, u64)>,
    existing: &HashSet<String>,
    per_file: impl Fn(u64) -> (u64, u64),
) {
    for (key, size) in items {
        let (a, b) = per_file(size);
        s.ops_all.class_a += a;
        s.ops_all.class_b += b;
        if !existing.contains(key) {
            s.ops_new.class_a += a;
            s.ops_new.class_b += b;
        }
    }
}

fn store_plan(transfers: &Transfers, plan: Plan) {
    let mut plans = transfers.plans.lock().unwrap();
    if plans.len() >= MAX_PENDING {
        plans.remove(0);
    }
    plans.push(plan);
}

/// Summary of `items` (key, size) against the existing destination keys.
fn summarize<'a>(
    items: impl Iterator<Item = (&'a str, u64)>,
    existing: &HashSet<String>,
    prefix: &str,
    rejected: &[String],
) -> PlanSummary {
    let (mut files, mut bytes) = (0, 0);
    let mut listed: Vec<(&str, u64)> = Vec::new();
    for (key, size) in items {
        files += 1;
        bytes += size;
        if existing.contains(key) {
            listed.push((key, size));
        }
    }
    listed.sort();
    PlanSummary {
        id: uuid::Uuid::new_v4().to_string(),
        files,
        bytes,
        existing: listed.iter().take(MAX_LISTED).map(|(k, _)| k[prefix.len()..].to_string()).collect(),
        existing_count: listed.len(),
        existing_bytes: listed.iter().map(|(_, s)| s).sum(),
        rejected: rejected.iter().take(MAX_LISTED).cloned().collect(),
        rejected_count: rejected.len(),
        ops_all: Ops::default(),
        ops_new: Ops::default(),
    }
}

fn valid_folder(prefix: &str) -> AppResult<()> {
    if prefix.is_empty() || prefix.ends_with('/') {
        Ok(())
    } else {
        Err(AppError::Invalid("The target must be a folder".into()))
    }
}

/// Expand the sources into files and check which keys already exist in the bucket.
#[tauri::command]
pub async fn plan_upload(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    token: String,
    account_id: String,
    bucket: String,
    prefix: String,
    contents: Option<bool>,
) -> AppResult<PlanSummary> {
    valid_folder(&prefix)?;
    let paths = {
        let mut sources = transfers.sources.lock().unwrap();
        let i = sources
            .iter()
            .position(|s| s.token == token)
            .ok_or_else(|| AppError::Invalid("Choose the files again".into()))?;
        sources.remove(i).paths
    };
    let (_, client) = account_client(app.clone(), account_id.clone()).await?;
    let label = match paths.as_slice() {
        [one] => one.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        many => crate::error::count(many.len() as u64, "item"),
    };
    let scan_prefix = prefix.clone();
    let contents = contents.unwrap_or(false) && paths.len() == 1;
    let scan = tauri::async_runtime::spawn_blocking(move || upload::scan(&paths, &scan_prefix, contents))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    let existing = upload::existing(&client, &bucket, &scan).await?;
    let mut summary = summarize(scan.entries.iter().map(|e| (e.key.as_str(), e.size)), &existing, &prefix, &scan.rejected);
    estimate(&mut summary, scan.entries.iter().map(|e| (e.key.as_str(), e.size)), &existing, upload::ops);
    store_plan(
        &transfers,
        Plan {
            id: summary.id.clone(),
            label,
            existing,
            work: Spec::Upload {
                account_id,
                bucket,
                prefix,
                entries: scan.entries,
            },
        },
    );
    Ok(summary)
}

/// Copy or move objects, possibly to another account.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyRequest {
    pub mode: Mode,
    pub src_account_id: String,
    pub src_bucket: String,
    /// Stripped from source keys; the rest is appended to `dst_prefix`.
    pub base_prefix: String,
    /// Object keys, or prefixes ending in '/', under `base_prefix`.
    pub selections: Vec<String>,
    pub dst_account_id: String,
    pub dst_bucket: String,
    pub dst_prefix: String,
    pub label: String,
    /// Read from another S3-compatible service instead of `src_account_id` (migration).
    #[serde(default)]
    pub src_external: Option<Box<crate::s3_source::SourceInfo>>,
}

impl CopyRequest {
    fn check_target(&self, source_storage: &str, target_storage: &str) -> AppResult<()> {
        if self.src_external.is_some() || self.mode == Mode::Rename {
            return Ok(());
        }
        let same_bucket = source_storage == target_storage && self.src_bucket == self.dst_bucket;
        copy::check_target(same_bucket, &self.base_prefix, &self.selections, &self.dst_prefix)
    }
}

/// List what a copy or move would transfer and which destination keys already exist.
#[tauri::command]
pub async fn plan_copy(app: AppHandle, transfers: State<'_, Transfers>, req: CopyRequest) -> AppResult<PlanSummary> {
    if !matches!(req.mode, Mode::Copy | Mode::Move) {
        return Err(AppError::Invalid("Not a copy".into()));
    }
    if req.selections.is_empty() {
        return Err(AppError::Invalid("Nothing selected".into()));
    }
    valid_folder(&req.base_prefix)?;
    valid_folder(&req.dst_prefix)?;
    if req.src_external.is_some() && req.mode != Mode::Copy {
        return Err(AppError::Invalid("Another service can only be copied from".into()));
    }
    let (dst_account, dst) = account_client(app.clone(), req.dst_account_id.clone()).await?;
    let (same_account, src) = match &req.src_external {
        Some(info) => (false, crate::s3_source::client(&app, info)?),
        None => {
            let (account, client) = account_client(app.clone(), req.src_account_id.clone()).await?;
            req.check_target(&account.account_id, &dst_account.account_id)?;
            (account.id == dst_account.id, client)
        }
    };
    let mut listing = copy::enumerate(&src, &req.src_bucket, &req.base_prefix, &req.selections, &req.dst_prefix).await?;
    listing.entries.append(&mut listing.markers);
    let wanted: HashSet<&str> = listing.entries.iter().map(|e| e.dst_key.as_str()).collect();
    let existing =
        upload::existing_keys(&dst, &req.dst_bucket, &wanted, &listing.folder_prefixes, &listing.file_keys).await?;
    let mut summary = summarize(
        listing.entries.iter().map(|e| (e.dst_key.as_str(), e.size)),
        &existing,
        &req.dst_prefix,
        &listing.rejected,
    );
    estimate(&mut summary, listing.entries.iter().map(|e| (e.dst_key.as_str(), e.size)), &existing, |size| {
        copy::ops(size, same_account)
    });
    store_plan(
        &transfers,
        Plan {
            id: summary.id.clone(),
            label: req.label.clone(),
            existing,
            work: Spec::Copy {
                markers: Default::default(),
                req,
                entries: listing.entries,
            },
        },
    );
    Ok(summary)
}

/// Walk files and folders on a server and check which keys already exist at the destination.
#[tauri::command]
pub async fn plan_server_upload(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    req: server_upload::ServerUploadRequest,
) -> AppResult<PlanSummary> {
    server_upload::validate(&req)?;
    valid_folder(&req.prefix)?;
    let (_, dst) = account_client(app.clone(), req.account_id.clone()).await?;
    let conns = server_walk::ConnSource::App(app.clone(), req.server_id.clone());
    let listing = server_upload::enumerate(&conns, &req).await?;
    let wanted: HashSet<&str> = listing.entries.iter().map(|e| e.key.as_str()).collect();
    let existing = upload::existing_keys(&dst, &req.bucket, &wanted, &listing.folder_prefixes, &listing.file_keys).await?;
    let items = || listing.entries.iter().map(|e| (e.key.as_str(), e.size));
    let mut summary = summarize(items(), &existing, &req.prefix, &listing.rejected);
    estimate(&mut summary, items(), &existing, upload::ops);
    let folders = if req.mode == Mode::Move { listing.folders } else { Vec::new() };
    store_plan(
        &transfers,
        Plan {
            id: summary.id.clone(),
            label: req.label.clone(),
            existing,
            work: Spec::ServerUpload { req, entries: listing.entries, folders },
        },
    );
    Ok(summary)
}

/// Start a checked upload, copy or move. With `replace` false, keys that already exist
/// at the destination are skipped (for a move, their originals stay where they are).
#[tauri::command]
pub async fn start_plan(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    plan_id: String,
    replace: bool,
    verify: Option<bool>,
) -> AppResult<Job> {
    let plan = {
        let mut plans = transfers.plans.lock().unwrap();
        let i = plans
            .iter()
            .position(|p| p.id == plan_id)
            .ok_or_else(|| AppError::Invalid("Choose the items again".into()))?;
        plans.remove(i)
    };
    let keep = |key: &str| replace || !plan.existing.contains(key);
    // Only what will really run is saved, so a resumed job never redoes a skipped key.
    let (spec, total, kept) = match plan.work {
        Spec::Upload { account_id, bucket, prefix, entries } => {
            let total = entries.len() as u64;
            let entries: Vec<upload::UpEntry> = entries.into_iter().filter(|e| keep(&e.key)).collect();
            if entries.is_empty() {
                return Err(AppError::Invalid("Nothing to upload".into()));
            }
            let kept = entries.len() as u64;
            (Spec::Upload { account_id, bucket, prefix, entries }, total, kept)
        }
        Spec::Copy { req, entries, markers } => {
            let total = entries.len() as u64;
            let entries: Vec<copy::CopyEntry> = entries.into_iter().filter(|e| keep(&e.dst_key)).collect();
            if entries.is_empty() && markers.is_empty() {
                return Err(AppError::Invalid("Nothing to copy".into()));
            }
            let kept = entries.len() as u64;
            (Spec::Copy { req, entries, markers }, total, kept)
        }
        Spec::Delete { account_id, bucket, prefix, entries, delete_bucket } => {
            let total = entries.len() as u64;
            (Spec::Delete { account_id, bucket, prefix, entries, delete_bucket }, total, total)
        }
        Spec::Metadata { account_id, bucket, prefix, entries, changes } => {
            let total = entries.len() as u64;
            (Spec::Metadata { account_id, bucket, prefix, entries, changes }, total, total)
        }
        Spec::ServerUpload { req, entries, folders } => {
            let total = entries.len() as u64;
            let entries: Vec<server_upload::SrvEntry> = entries.into_iter().filter(|e| keep(&e.key)).collect();
            if entries.is_empty() {
                return Err(AppError::Invalid("Nothing to copy".into()));
            }
            let kept = entries.len() as u64;
            (Spec::ServerUpload { req, entries, folders }, total, kept)
        }
        Spec::Download { .. } | Spec::ServerDownload { .. } => return Err(AppError::Invalid("Not a plan".into())),
    };
    // Only uploads and plain copies are checked; a move or rename already removed sources.
    let verify = verify.unwrap_or(false)
        && match &spec {
            Spec::Upload { .. } => true,
            Spec::Copy { req, .. } => req.mode == Mode::Copy,
            Spec::ServerUpload { req, .. } => req.mode == Mode::Copy,
            _ => false,
        };
    start(&app, &transfers, spec, plan.label, total, total - kept, verify, replace).await
}

/// List what a delete would remove. Folders are listed (Class A); the deletes themselves are free.
#[tauri::command]
pub async fn plan_delete(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    account_id: String,
    bucket: String,
    base_prefix: String,
    selections: Vec<String>,
    label: String,
) -> AppResult<PlanSummary> {
    valid_folder(&base_prefix)?;
    if selections.is_empty() || selections.iter().any(|s| s.is_empty() || !s.starts_with(&base_prefix) || s == &base_prefix) {
        return Err(AppError::Invalid("Select the items to delete".into()));
    }
    let (_, client) = account_client(app, account_id.clone()).await?;
    let listing = copy::enumerate(&client, &bucket, &base_prefix, &selections, &base_prefix).await?;
    let mut entries: Vec<delete::DelEntry> =
        listing.entries.iter().map(|e| delete::DelEntry { key: e.src_key.clone(), size: e.size }).collect();
    let summary = summarize(entries.iter().map(|e| (e.key.as_str(), e.size)), &HashSet::new(), &base_prefix, &[]);
    // Markers go last, so a folder only disappears once its files are gone.
    entries.extend(listing.markers.into_iter().map(|e| delete::DelEntry { key: e.src_key, size: e.size }));
    if entries.is_empty() {
        return Err(AppError::Invalid("Nothing to delete. The items may already be gone; reload the folder".into()));
    }
    store_plan(
        &transfers,
        Plan {
            id: summary.id.clone(),
            label,
            existing: HashSet::new(),
            work: Spec::Delete {
                account_id,
                bucket,
                prefix: base_prefix,
                entries,
                delete_bucket: false,
            },
        },
    );
    Ok(summary)
}

/// List the files whose headers an edit would change. Folders are listed (Class A);
/// each file then costs a HEAD (Class B) and, if it differs, one CopyObject (Class A).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn plan_metadata(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    account_id: String,
    bucket: String,
    base_prefix: String,
    selections: Vec<String>,
    label: String,
    changes: headers::MetaChanges,
) -> AppResult<PlanSummary> {
    valid_folder(&base_prefix)?;
    if selections.is_empty() || selections.iter().any(|s| s.is_empty() || !s.starts_with(&base_prefix) || s == &base_prefix) {
        return Err(AppError::Invalid("Select the files to change".into()));
    }
    let changes = changes.validated()?;
    let (_, client) = account_client(app, account_id.clone()).await?;
    let listing = copy::enumerate(&client, &bucket, &base_prefix, &selections, &base_prefix).await?;
    // Folder markers have no content worth headers; only files are changed.
    let entries: Vec<metadata::MetaEntry> =
        listing.entries.iter().map(|e| metadata::MetaEntry { key: e.src_key.clone(), size: e.size }).collect();
    if entries.is_empty() {
        return Err(AppError::Invalid("There are no files to change here".into()));
    }
    let summary = summarize(entries.iter().map(|e| (e.key.as_str(), e.size)), &HashSet::new(), &base_prefix, &[]);
    store_plan(
        &transfers,
        Plan {
            id: summary.id.clone(),
            label,
            existing: HashSet::new(),
            work: Spec::Metadata { account_id, bucket, prefix: base_prefix, entries, changes },
        },
    );
    Ok(summary)
}

/// Delete every object in a bucket and, with `delete_bucket`, the bucket after it.
#[tauri::command]
pub async fn plan_empty_bucket(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    account_id: String,
    bucket: String,
    delete_bucket: bool,
) -> AppResult<PlanSummary> {
    let (_, client) = account_client(app, account_id.clone()).await?;
    let listing = copy::enumerate(&client, &bucket, "", &[String::new()], "").await?;
    let mut entries: Vec<delete::DelEntry> =
        listing.entries.iter().map(|e| delete::DelEntry { key: e.src_key.clone(), size: e.size }).collect();
    let summary = summarize(entries.iter().map(|e| (e.key.as_str(), e.size)), &HashSet::new(), "", &[]);
    entries.extend(listing.markers.into_iter().map(|e| delete::DelEntry { key: e.src_key, size: e.size }));
    if entries.is_empty() && !delete_bucket {
        return Err(AppError::Invalid(format!("{bucket} is already empty")));
    }
    let label = if delete_bucket { format!("Delete bucket {bucket}") } else { format!("Empty bucket {bucket}") };
    store_plan(
        &transfers,
        Plan {
            id: summary.id.clone(),
            label,
            existing: HashSet::new(),
            work: Spec::Delete { account_id, bucket, prefix: String::new(), entries, delete_bucket },
        },
    );
    Ok(summary)
}

/// Rename a file or folder inside its folder. R2 has no rename, so this copies inside
/// R2 and retains the originals for review. Refuses when the new name is taken.
#[tauri::command]
pub async fn plan_rename(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    account_id: String,
    bucket: String,
    key: String,
    new_name: String,
) -> AppResult<PlanSummary> {
    let new_name = copy::clean_name(&new_name)?;
    let folder = key.ends_with('/');
    let trimmed = key.trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(AppError::Invalid("Choose a file or folder to rename".into()));
    }
    let parent = match trimmed.rfind('/') {
        Some(i) => &key[..=i],
        None => "",
    };
    let old_name = &trimmed[parent.len()..];
    if old_name == new_name {
        return Err(AppError::Invalid("That's already its name".into()));
    }
    let new_key = format!("{parent}{new_name}{}", if folder { "/" } else { "" });
    if new_key.len() > upload::MAX_KEY {
        return Err(AppError::Invalid("That name is too long for R2".into()));
    }

    let (acc, client) = account_client(app, account_id.clone()).await?;
    let taken = if folder {
        let page = client.list_objects_v2().bucket(&bucket).prefix(&new_key).max_keys(1).send().await;
        page.map(|p| p.key_count().unwrap_or(0) > 0).map_err(|e| AppError::Other(crate::r2_client::classify(&e).message))?
    } else {
        match client.head_object().bucket(&bucket).key(&new_key).send().await {
            Ok(_) => true,
            Err(e) if e.as_service_error().is_some_and(|s| s.is_not_found()) => false,
            Err(e) => return Err(AppError::Other(crate::r2_client::classify(&e).message)),
        }
    };
    if taken {
        return Err(AppError::Invalid(format!("Something named {new_name} is already in this folder")));
    }

    let sel = vec![key.clone()];
    let mut listing = copy::enumerate(&client, &bucket, parent, &sel, parent).await?;
    listing.entries.append(&mut listing.markers);
    for e in &mut listing.entries {
        e.dst_key = copy::renamed(parent, &key, &new_name, &e.src_key);
        if e.dst_key.len() > upload::MAX_KEY {
            return Err(AppError::Invalid(format!("{}: the new name would be too long for R2", e.src_key)));
        }
    }
    if listing.entries.is_empty() && listing.markers.is_empty() {
        return Err(AppError::Invalid("Nothing to rename. It may already be gone; reload the folder".into()));
    }
    let summary = summarize(listing.entries.iter().map(|e| (e.dst_key.as_str(), e.size)), &HashSet::new(), parent, &[]);
    let req = CopyRequest {
        mode: Mode::Rename,
        src_account_id: acc.id.clone(),
        src_bucket: bucket.clone(),
        base_prefix: parent.to_string(),
        selections: sel,
        dst_account_id: acc.id,
        dst_bucket: bucket,
        dst_prefix: parent.to_string(),
        label: format!("{old_name} → {new_name}"),
        src_external: None,
    };
    store_plan(
        &transfers,
        Plan {
            id: summary.id.clone(),
            label: req.label.clone(),
            existing: HashSet::new(),
            work: Spec::Copy {
                req,
                entries: listing.entries,
                markers: Default::default(),
            },
        },
    );
    Ok(summary)
}

/// Drop a plan the user canceled in the confirmation dialog.
#[tauri::command]
pub fn discard_plan(transfers: State<'_, Transfers>, plan_id: String) {
    transfers.plans.lock().unwrap().retain(|p| p.id != plan_id);
}

#[tauri::command]
pub fn list_transfers(transfers: State<'_, Transfers>) -> Vec<Job> {
    transfers.jobs.lock().unwrap().iter().map(|c| c.snapshot()).collect()
}

fn find_job(transfers: &Transfers, id: &str) -> Option<Arc<JobCtx>> {
    transfers.jobs.lock().unwrap().iter().find(|c| c.id == id).cloned()
}

#[tauri::command]
pub fn cancel_transfer(transfers: State<'_, Transfers>, id: String) {
    if let Some(c) = find_job(&transfers, &id) {
        c.update(|j| {
            c.paused.store(false, Ordering::Relaxed);
            c.cancel.store(true, Ordering::Relaxed);
            // Nothing runs for these, so nothing else will mark them.
            if matches!(j.status, Status::Queued | Status::Paused) {
                j.status = Status::Canceled;
                j.finished_at = Some(now_ms());
            }
        });
        c.persist();
    }
}

/// Stop a job so it can be resumed later. Files already done stay done.
#[tauri::command]
pub fn pause_transfer(transfers: State<'_, Transfers>, id: String) {
    if let Some(c) = find_job(&transfers, &id) {
        c.update(|job| {
            if job.resumable && !job.status.finished() && job.status != Status::Paused {
                c.paused.store(true, Ordering::Relaxed);
                c.cancel.store(true, Ordering::Relaxed);
            }
        });
        c.persist();
    }
}

/// Continue a paused job, or retry the files that failed. Items already done are
/// skipped; a download checks the disk again (folders skip synced files, a ZIP or a
/// single file starts over).
#[tauri::command]
pub async fn resume_transfer(app: AppHandle, transfers: State<'_, Transfers>, id: String) -> AppResult<Job> {
    let c = find_job(&transfers, &id).ok_or(AppError::NotFound)?;
    let _resume = c.resume_lock.try_lock().map_err(|_| AppError::Invalid("Transfer is already resuming".into()))?;
    let job = c.snapshot();
    let running = c.canceled() && !job.status.finished() && job.status != Status::Paused;
    if !job.resumable || running || !matches!(job.status, Status::Paused | Status::Error) {
        return Err(AppError::Invalid("This transfer can't be resumed".into()));
    }
    let (reply, read) = tokio::sync::oneshot::channel();
    transfers.journal.send(Msg::ReadForResume(id, reply))
        .map_err(|_| AppError::Other("Transfer journal is unavailable".into()))?;
    let (spec, done) = read.await.map_err(|_| AppError::Other("Transfer journal read failed".into()))??;
    let spec = spec.ok_or_else(|| AppError::Invalid("This transfer can't be resumed".into()))?;
    if matches!(spec, Spec::ServerDownload { .. }) {
        c.begin_resume(job.status, |j| {
            j.error = None;
            j.failures.clear();
            j.files_failed = 0;
            j.finished_at = None;
            j.files_done = 0;
            j.files_total = 0;
            j.files_skipped = 0;
            j.bytes_done = 0;
            j.bytes_total = 0;
            j.bytes_skipped = 0;
        })?;
        c.persist();
        launch_server(&app, &transfers, c.clone(), spec);
        return Ok(c.snapshot());
    }
    let r = resolve(&app, &spec).await?;

    // Progress of what's already done; the rest is counted again as it runs.
    let (files, bytes) = match &spec {
        Spec::Download { .. } => (0, 0),
        Spec::Upload { entries, .. } => done_of(entries.iter().map(|e| (&e.key, e.size)), &done),
        Spec::Copy { entries, .. } => done_of(entries.iter().map(|e| (&e.src_key, e.size)), &done),
        Spec::Delete { entries, .. } => done_of(entries.iter().map(|e| (&e.key, e.size)), &done),
        Spec::Metadata { entries, .. } => done_of(entries.iter().map(|e| (&e.key, e.size)), &done),
        Spec::ServerDownload { .. } => (0, 0),
        Spec::ServerUpload { entries, .. } => done_of(entries.iter().map(|e| (&e.path, e.size)), &done),
    };
    let download = matches!(spec, Spec::Download { .. });
    c.begin_resume(job.status, |j| {
        j.error = None;
        j.failures.clear();
        j.files_failed = 0;
        j.finished_at = None;
        j.verified = None;
        j.files_done = files;
        j.bytes_done = bytes;
        if download {
            j.files_total = 0;
            j.files_skipped = 0;
            j.bytes_total = 0;
            j.bytes_skipped = 0;
        }
    })?;
    c.persist();
    launch(&app, &transfers, c.clone(), spec, r, done);
    Ok(c.snapshot())
}

fn done_of<'a>(items: impl Iterator<Item = (&'a String, u64)>, done: &HashSet<String>) -> (u64, u64) {
    items.filter(|(k, _)| done.contains(*k)).fold((0, 0), |(n, b), (_, size)| (n + 1, b + size))
}

/// Remove finished jobs from the list (does not touch downloaded files).
#[tauri::command]
pub fn clear_transfers(transfers: State<'_, Transfers>) {
    let mut removed = Vec::new();
    transfers.jobs.lock().unwrap().retain(|c| {
        let finished = c.snapshot().status.finished();
        if finished {
            removed.push(c.id.clone());
        }
        !finished
    });
    let _ = transfers.journal.send(Msg::Remove(removed));
}

#[cfg(test)]
mod attempt_tests {
    use super::*;

    #[test]
    fn profiles_sharing_storage_cannot_move_onto_the_same_key() {
        let req = CopyRequest { mode: Mode::Move, src_account_id: "profile-a".into(),
            dst_account_id: "profile-b".into(), src_bucket: "archive".into(), dst_bucket: "archive".into(),
            base_prefix: String::new(), dst_prefix: String::new(), selections: vec!["item".into()],
            label: String::new(), src_external: None };
        assert!(req.check_target("storage-a", "storage-a").is_err());
        assert!(req.check_target("storage-a", "storage-b").is_ok());
    }

    #[tokio::test]
    async fn queued_pause_waits_for_worker_acknowledgement() {
        let c = testkit::ctx();
        c.update(|j| j.status = Status::Queued);
        let slots = Arc::new(Semaphore::new(0));
        let worker = c.clone();
        let task = tokio::spawn(async move {
            assert!(download::until_canceled(&worker, slots.acquire_owned()).await.is_none());
            finish(&worker, Ok(()), "transfer");
        });
        c.paused.store(true, Ordering::Relaxed);
        c.cancel.store(true, Ordering::Relaxed);
        assert!(c.begin_resume(Status::Paused, |_| {}).is_err());
        task.await.unwrap();
        c.begin_resume(Status::Paused, |_| {}).unwrap();
        assert!(c.begin_resume(Status::Paused, |_| {}).is_err());
    }
}
