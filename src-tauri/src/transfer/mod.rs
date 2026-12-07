//! Global transfer queue. Jobs run in the background on the Tauri (tokio) runtime;
//! progress is pushed to the frontend as `transfer-update` events.

pub mod download;
pub mod paths;
pub mod upload;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Semaphore;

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
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Queued,
    Listing,
    Running,
    Done,
    Error,
    Canceled,
}

impl Status {
    pub fn finished(self) -> bool {
        matches!(self, Status::Done | Status::Error | Status::Canceled)
    }
}

#[derive(Debug, Clone, Serialize)]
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
}

/// Shared, mutable state of one job.
pub struct JobCtx {
    id: String,
    job: Mutex<Job>,
    pub cancel: AtomicBool,
    dirty: AtomicBool,
}

impl JobCtx {
    pub fn update(&self, f: impl FnOnce(&mut Job)) {
        f(&mut self.job.lock().unwrap());
        self.dirty.store(true, Ordering::Relaxed);
    }

    pub fn snapshot(&self) -> Job {
        self.job.lock().unwrap().clone()
    }

    pub fn canceled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    pub fn add_bytes(&self, delta: i64) {
        self.update(|j| j.bytes_done = j.bytes_done.saturating_add_signed(delta));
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

/// A checked upload waiting for the user to decide about existing objects.
struct Plan {
    id: String,
    account_id: String,
    bucket: String,
    prefix: String,
    label: String,
    entries: Vec<upload::UpEntry>,
    existing: HashSet<String>,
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
}

impl Default for Transfers {
    fn default() -> Self {
        Self {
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

/// Emits snapshots of changed jobs every 250 ms. Started once from `setup`.
pub fn spawn_ticker(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let state = app.state::<Transfers>();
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
#[derive(Deserialize)]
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

#[tauri::command]
pub async fn enqueue_download(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    req: DownloadRequest,
) -> AppResult<Job> {
    if req.mode == Mode::Upload {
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
    let (acc, client) = account_client(app.clone(), req.account_id.clone()).await?;

    let job = new_job(req.mode, req.label.clone(), &acc, req.bucket.clone(), req.dest.clone());
    let ctx = register(&transfers, &job);

    let job_slots = transfers.job_slots.clone();
    let file_slots = transfers.file_slots.clone();
    tauri::async_runtime::spawn(async move {
        let _slot = job_slots.acquire_owned().await;
        if ctx.canceled() {
            return; // already marked canceled by cancel_transfer
        }
        let result = download::run(&ctx, &client, file_slots, &req).await;
        finish(&ctx, result, "download");
    });

    Ok(job)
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
    }
}

fn register(transfers: &Transfers, job: &Job) -> Arc<JobCtx> {
    let ctx = Arc::new(JobCtx {
        id: job.id.clone(),
        job: Mutex::new(job.clone()),
        cancel: AtomicBool::new(false),
        dirty: AtomicBool::new(true),
    });
    transfers.jobs.lock().unwrap().push(ctx.clone());
    ctx
}

/// Final status of a job; `verb` completes "N files failed to …".
fn finish(ctx: &JobCtx, result: AppResult<()>, verb: &str) {
    ctx.update(|j| {
        j.finished_at = Some(now_ms());
        j.status = match &result {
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

/// What an upload will do, shown before it starts.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadPlan {
    pub id: String,
    pub files: usize,
    pub bytes: u64,
    /// Keys (relative to the target folder) that already exist; first few only.
    pub existing: Vec<String>,
    pub existing_count: usize,
    pub existing_bytes: u64,
    /// Local items that can't be uploaded, with the reason; first few only.
    pub rejected: Vec<String>,
    pub rejected_count: usize,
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
) -> AppResult<UploadPlan> {
    if !(prefix.is_empty() || prefix.ends_with('/')) {
        return Err(AppError::Invalid("The upload target must be a folder".into()));
    }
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
    let scan = tauri::async_runtime::spawn_blocking(move || upload::scan(&paths, &scan_prefix))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?;
    let existing = upload::existing(&client, &bucket, &scan).await?;

    let mut listed: Vec<&upload::UpEntry> = scan.entries.iter().filter(|e| existing.contains(&e.key)).collect();
    listed.sort_by(|a, b| a.key.cmp(&b.key));
    let plan = UploadPlan {
        id: uuid::Uuid::new_v4().to_string(),
        files: scan.entries.len(),
        bytes: scan.entries.iter().map(|e| e.size).sum(),
        existing: listed.iter().take(MAX_LISTED).map(|e| e.key[prefix.len()..].to_string()).collect(),
        existing_count: listed.len(),
        existing_bytes: listed.iter().map(|e| e.size).sum(),
        rejected: scan.rejected.iter().take(MAX_LISTED).cloned().collect(),
        rejected_count: scan.rejected.len(),
    };
    let mut plans = transfers.plans.lock().unwrap();
    if plans.len() >= MAX_PENDING {
        plans.remove(0);
    }
    plans.push(Plan {
        id: plan.id.clone(),
        account_id,
        bucket,
        prefix,
        label,
        entries: scan.entries,
        existing,
    });
    Ok(plan)
}

/// Start a checked upload. With `replace` false, objects that already exist are skipped.
#[tauri::command]
pub async fn start_upload(
    app: AppHandle,
    transfers: State<'_, Transfers>,
    plan_id: String,
    replace: bool,
) -> AppResult<Job> {
    let plan = {
        let mut plans = transfers.plans.lock().unwrap();
        let i = plans
            .iter()
            .position(|p| p.id == plan_id)
            .ok_or_else(|| AppError::Invalid("Choose the files again".into()))?;
        plans.remove(i)
    };
    let (acc, client) = account_client(app.clone(), plan.account_id.clone()).await?;
    let total = plan.entries.len() as u64;
    let entries: Vec<upload::UpEntry> = plan
        .entries
        .into_iter()
        .filter(|e| replace || !plan.existing.contains(&e.key))
        .collect();
    if entries.is_empty() {
        return Err(AppError::Invalid("Nothing to upload".into()));
    }

    let mut job = new_job(Mode::Upload, plan.label, &acc, plan.bucket.clone(), format!("{}/{}", plan.bucket, plan.prefix));
    job.files_total = total;
    job.files_skipped = total - entries.len() as u64;
    job.bytes_total = entries.iter().map(|e| e.size).sum();
    let ctx = register(&transfers, &job);

    let job_slots = transfers.job_slots.clone();
    let file_slots = transfers.file_slots.clone();
    let part_slots = transfers.part_slots.clone();
    tauri::async_runtime::spawn(async move {
        let _slot = job_slots.acquire_owned().await;
        if ctx.canceled() {
            return;
        }
        ctx.update(|j| j.status = Status::Running);
        upload::run(&ctx, &client, file_slots, part_slots, &plan.bucket, entries).await;
        finish(&ctx, Ok(()), "upload");
    });
    Ok(job)
}

/// Drop a plan the user canceled in the confirmation dialog.
#[tauri::command]
pub fn discard_upload(transfers: State<'_, Transfers>, plan_id: String) {
    transfers.plans.lock().unwrap().retain(|p| p.id != plan_id);
}

#[tauri::command]
pub fn list_transfers(transfers: State<'_, Transfers>) -> Vec<Job> {
    transfers.jobs.lock().unwrap().iter().map(|c| c.snapshot()).collect()
}

#[tauri::command]
pub fn cancel_transfer(transfers: State<'_, Transfers>, id: String) {
    if let Some(c) = transfers.jobs.lock().unwrap().iter().find(|c| c.id == id) {
        c.cancel.store(true, Ordering::Relaxed);
        c.update(|j| {
            if j.status == Status::Queued {
                j.status = Status::Canceled;
                j.finished_at = Some(now_ms());
            }
        });
    }
}

/// Remove finished jobs from the list (does not touch downloaded files).
#[tauri::command]
pub fn clear_transfers(transfers: State<'_, Transfers>) {
    transfers.jobs.lock().unwrap().retain(|c| !c.snapshot().status.finished());
}
