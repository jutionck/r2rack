# r2rack

Open-source Tauri v2 desktop app (React + TS + Tailwind v4 frontend, Rust backend) to manage **multiple Cloudflare R2 accounts** via API tokens, with no dashboard login.

- Repo `jutionck/r2rack` (public, MIT) · site `r2rack.jutionck.com` · identifier `dev.r2rack.app` (renamed from r2desk, which was taken on GitHub)
- Docs: `docs/PLAN.md` (architecture, roadmap) · `docs/DESIGN.md` (UI and copy) · `docs/GUIDE.md` (Get started, website `/docs`) · `docs/MCP.md` (MCP guide) · `docs/DOWNLOAD.md`, `docs/MIGRATE.md`, `docs/COMPARE.md` (website guides `/download-r2-bucket`, `/migrate-to-r2`, `/compare`) · `README.md` · `CONTRIBUTING.md`

## Contents

1. [Rules](#rules)
2. [Commands](#commands)
3. [Release flow](#release-flow)
4. [Releases](#releases)
5. [Feature notes](#feature-notes) (one section per area, with the code facts)
6. [Website, Homebrew and stats](#website-homebrew-and-stats)
7. [UI verification](#ui-verification)

## Rules

**Docs**
- Keep the docs current in the same change: when behavior, features, UI patterns or the roadmap change, update `CLAUDE.md` (this file), `README.md` (user-facing features, install, tokens), `docs/PLAN.md` (milestones) and `docs/DESIGN.md` (components, layers, copy) as needed.
- The website's docs pages are generated from Markdown with `pnpm site:docs` (`scripts/site-docs.mjs`, react-markdown): `docs/GUIDE.md` → `site/docs.html` (Get started), `docs/MCP.md` → `site/mcp.html` (MCP guide), and the guides `docs/DOWNLOAD.md` → `site/download-r2-bucket.html`, `docs/MIGRATE.md` → `site/migrate-to-r2.html`, `docs/COMPARE.md` → `site/compare.html`. Edit the Markdown, regenerate, commit both. Link to them as `/docs` and `/mcp` (GitHub Pages serves the `.html` there), never `docs.html` / `mcp.html`. A new docs page = one entry in the script's `pages` list.
- When install steps, token permissions, account or server fields, or costs change, update `docs/GUIDE.md` along with the README.

**Language and copy**
- The user communicates in Indonesian, but everything in the project is English: UI copy, Rust error messages, docs, README, commits (open source for a worldwide audience).
- Numbers in en-US format (`2.2 GB`, `1,240 files`) via `src/lib/format.ts`. Copy rules in `docs/DESIGN.md` → Copy.
- Follow `docs/DESIGN.md` for any UI change (semantic color tokens only, type scale, copy rules).

**Commits**
- Conventional Commits (`feat(scope): …`, `fix: …`, `docs: …`), no Claude co-author or attribution lines.

**Security**
- Secrets ONLY in the OS keychain, never in SQLite, files or logs.
- Download destinations are picked by the Rust command `pick_destination` (native dialog); `enqueue_download` rejects any `dest` not picked there. Don't re-add `dialog:` permissions to JS.
- Upload sources never come from JS: only paths from `pick_upload_sources` or a native window drop are stored in Rust (`Transfers::add_sources`), and the webview gets a token plus names.
- Opener is scoped to github.com, trakteer.id and developers.cloudflare.com in `capabilities/default.json`; add a URL there before linking to a new site. (The opener scope doesn't apply to the website.)
- MCP stays read-only unless the user decides otherwise: no tool may write, move or delete in R2 or write the DB, and no tool returns a key or token. Diagnostics go to stderr (stdout is the protocol).

**Transfers and cost**
- All transfers stream in Rust directly disk ↔ R2 (or server ↔ this computer ↔ R2 over SFTP); no server of ours in between.
- List operations are R2 Class A ops: avoid aggressive auto-refresh.
- Transfer robustness (audit 2026-12):
  - per-chunk 30 s stall timeout + cancel polling (`next_chunk` / `until_canceled`)
  - ZIP entries resume via ranged GET + If-Match
  - local paths de-duplicated case-insensitively (`paths::make_unique`), Windows reserved names prefixed `_`
  - `.part` files random-named + `create_new`
  - selection downloads are always wrapped in a folder
  - the keychain is read only on client-cache miss

**Positioning**
- "Manage many R2 accounts", NOT "combine free accounts to bypass 10 GB" (Cloudflare ToS risk). Usage is always per account, never summed.

## Commands

- `pnpm tauri dev`: run the app (don't kill the user's running instance)
- `pnpm build`: frontend build (`tsc && vite build`) · `pnpm typecheck`
- `cd src-tauri && cargo build` · `cargo test` · `cargo clippy --all-targets`
- `pnpm site:docs`: regenerate `site/docs.html` and `site/mcp.html` from `docs/GUIDE.md` and `docs/MCP.md`
- Rust may need `. "$HOME/.cargo/env"` in older shells.
- Ignored tests: `cargo test -- --ignored secrets` (keychain), `cargo test -- --ignored server` (needs `R2RACK_SSH_TEST=<dir>` and an sshd on 127.0.0.1:2222, see `servers.rs` tests).

## Release flow

1. Bump the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
2. Push tag `vX.Y.Z`. CI makes a draft release with signed update bundles + `latest.json` and installers for macOS arm/x64, Windows exe/msi, Linux deb/rpm/AppImage.
3. Write the release notes. The app hides the "## Download" and "## First launch" sections and a paragraph starting with "**Updating:**" (see Updater below), so write them with that in mind.
4. Before Publish, check:
   - `latest.json` has **11 platforms**. In v0.8.0 the Apple Silicon job hit a GitHub upload timeout after uploading its files, so `darwin-aarch64` was missing; deleting that job's three assets from the draft and re-running only the failed job fixed it.
   - The draft's tag field is `vX.Y.Z` (v0.1.0 got published as `untagged-…` and had to be re-pointed). Editing a draft's body via the API resets its tag to `untagged-…`: always send `tag_name=vX.Y.Z` in the same or a following PATCH and re-check.
5. The user clicks Publish. Publishing triggers the Homebrew workflow.

## Releases

| Version | Date | Highlights |
|---|---|---|
| v0.1.0 | 2026-12-07 | First release |
| v0.2.0 | 2026-12-08 | First with the updater |
| v0.3.0 | 2026-12-09 | Delete and rename |
| v0.4.0 | 2026-12-09 | Read-only MCP server, one-click client setup, `/r2rack` prompts |
| v0.5.0 | 2026-12-10 | Migration wizard, saved transfer queue, right-click menu with share links |
| v0.6.0 | 2026-12-10 | Bucket management, search, bucket settings, upload links |
| v0.6.1 | 2026-12-10 | Dashboard no longer counts paused transfers |
| v0.7.0 | 2026-12-10 | Edit metadata, full-window preview, Homebrew (the first release the homebrew workflow updated the cask for) |
| v0.8.0 | 2026-12-10 | Servers over SSH, sort and date filter, keyboard browsing |
| v0.9.0 | 2026-12-11 | Copy and move from a server into R2, server as a Migrate source |
| v0.9.1 | 2026-12-11 | Dialogs drawn over the whole window, one content width for every page, same-length transfer progress bars |

Next: more package managers (winget, Scoop).

## Feature notes

### Scaffold and CI (milestone 1)
- Tauri v2, React, Tailwind, sidebar layout. CI build matrix in `.github/workflows/build.yml`, README and MIT license.

### Accounts (milestone 2)
- `accounts.rs`: CRUD + commands `list/create/update/delete_account`, `test_connection` (unsaved form), `test_account` (saved).
- `db.rs`: rusqlite bundled, `user_version` migrations, DB at app_data_dir/r2rack.db.
- `secrets.rs`: keyring v4, service `dev.r2rack.app`, user = account uuid.
- `r2_client.rs`: S3 client factory + per-account cache + error classification.
- Test = ListBuckets; on AccessDenied it falls back to ListObjectsV2 on manually entered buckets (bucket-scoped tokens).
- Frontend: `/accounts` page + `AccountForm` modal; the Dashboard shows account cards.
- The keychain test is `#[ignore]` (run with `--include-ignored`).

### Browser (milestone 3)
- `browse.rs`: `list_buckets` (falls back to manual bucket names on AccessDenied), `list_objects` (delimiter `/`, 1000 per page, continuation token).
- Frontend: account → bucket tree, breadcrumb, client-side filter, virtualized list (`@tanstack/react-virtual`), manual "load more" + refresh only.
- Listings are cached in memory per session (`src/lib/browseCache.ts`) to save Class A ops; `forgetAccount` on edit/delete.

### Transfer queue and downloads (milestone 4)
- `transfer/mod.rs`: global queue, max 3 jobs / 6 files in flight, `transfer-update` events every 250 ms, commands `enqueue_download/list_transfers/cancel_transfer/clear_transfers` (jobs are saved since v0.5, see below).
- `transfer/download.rs`: modes file/folder/zip; retry 3x with backoff; `.part` then rename; folder sync skips size+MD5 matches, size only for multipart ETags; ZIP = async_zip STORE streaming, Zip64.
- `transfer/paths.rs`: key → safe path, neutralizes `..` and Windows characters.
- `objects.rs`: head / presign / text preview.
- Frontend: `lib/transfers.ts` store, `lib/download.ts`, Transfers page, Browser checkboxes + Download menu, sidebar badge, Dashboard cards open the Browser.

### Upload (milestone 5)
- `transfer/upload.rs`:
  - `scan`: dropped folders keep their name; skips .DS_Store, Thumbs.db, desktop.ini, `._*`; follows file symlinks only.
  - `existing`: a listing per dropped folder, HEAD per single file.
  - Single PUT ≤ 8 MiB, else multipart (8 MiB parts, grows to stay < 9,000 parts, 4 parts per file, 8 parts in memory globally), Content-MD5 on every request, abort multipart on failure/cancel.
- The client uses `RequestChecksumCalculation::WhenRequired`.
- Commands `pick_upload_sources`, `plan_upload` → `UploadPlan` (existing keys), `start_upload(plan_id, replace)`, `discard_upload`.
- Drops are handled in `lib.rs` `on_window_event` (emits `files-dropped` with a token).
- Frontend: Upload menu + drop overlay + `UploadConfirm` (Replace / Skip existing / Cancel) in the Browser; the folder reloads once when an upload into it finishes (`onUploadFinished`).

### Copy and move (milestone 6)
- `transfer/copy.rs`: `enumerate` (source listing → dst keys).
  - Same r2rack account = server-side CopyObject (UploadPartCopy above 5 GiB, parts of 512 MiB+).
  - Other accounts = stream GET → PUT/multipart through the app; `SourceReader` resumes a dropped GET with Range + If-Match, up to 5 times.
  - A move deletes each original only after its copy succeeded.
- `check_target` refuses copying into the same folder or into itself.
- Plans are shared with upload: `plan_upload` / `plan_copy` → `PlanSummary`, then `start_plan(plan_id, replace)` / `discard_plan`. Jobs carry `target` (dest account/bucket/prefix).
- Frontend: "Actions" menu when items are checked, `DestinationPicker` (account → bucket → folder, optional new folder), `ConflictConfirm` (shared with upload).
- Test helpers in `transfer/testkit.rs`: in-memory fake S3 with Range, If-Match, CopyObject, multipart, dropped connections.

### Usage dashboard (milestone 7)
- `usage.rs`: `get_usage(id, refresh)` POSTs one GraphQL query (reqwest, rustls) to `api.cloudflare.com/client/v4/graphql`:
  - `r2StorageAdaptiveGroups` (last 2 days, newest sample per bucket)
  - `r2OperationsAdaptiveGroups` (since month start UTC, classified A/B/free by `actionType`, unknown → A)
- Cached 10 min in `UsageCache` (also caches the token in memory). `time.rs` holds UTC date helpers.
- Optional per-account analytics token (Cloudflare API token, Account Analytics Read) in keychain user `<uuid>:analytics`; DB migration v2 adds only the flag `has_analytics`. `AccountInput.analyticsToken` / `clearAnalytics`; a new token is checked with a real query before saving.
- Frontend: `UsagePanel` on the Dashboard (meters vs each account's own free tier, never summed), token field in `AccountForm`.

### Updater and release (milestone 8)
- `tauri-plugin-updater` + `tauri-plugin-process` (desktop only), feed `github.com/jutionck/r2rack/releases/latest/download/latest.json`, Windows `installMode: passive`.
- `src/lib/updates.ts`: one quiet check 5 s after launch in production builds, manual check on About. `UpdateBanner` under `NetworkBanner`.
- CI passes the `TAURI_SIGNING_PRIVATE_KEY(_PASSWORD)` secrets and `--config src-tauri/tauri.release.conf.json` (createUpdaterArtifacts) on tags only.
- Releases are not pre-releases (`/releases/latest` skips them).
- In-app release notes: `src/lib/releaseNotes.ts` fetches the release body from the GitHub API (`latest.json` only carries CI's short `releaseBody`) and hides the "## Download" and "## First launch" sections and a paragraph starting with "**Updating:**". `WhatsNew` modal (lazy), "updated to X" strip once after an update (last version in localStorage `r2rack-last-version`).
- No paid code signing, by decision. Verified end to end on macOS: 0.2.0 → 0.3.0 via the banner (2026-12-09).
- Contributor setup: `CONTRIBUTING.md`, issue forms in `.github/ISSUE_TEMPLATE/` (blank issues off, questions → Discussions), PR template.

### Delete and rename (v0.3)
- `transfer/delete.rs`: one DeleteObject per key (free on R2), `file_slots` concurrency.
- Commands `plan_delete(account_id, bucket, base_prefix, selections, label)` and `plan_rename(account_id, bucket, key, new_name)` → `PlanSummary`, then the shared `start_plan`.
- Modes `rename` (copy inside R2 + delete via `copy::run`, refuses a taken name) and `delete`.
- `copy::Listing.markers` collects empty "folder/" markers; a move deletes them after every file moved, a rename recreates them under the new name (`copy::Markers`, `apply_markers`).
- The fake S3 answers ListObjectsV2 (one page).
- Frontend: Browser "Actions" menu (Copy to, Move to, Rename for one item, Delete), `DeleteConfirm`, `RenameDialog`; Transfers shows Renaming/Deleting.

### MCP server (v0.4)
- Same executable: `main.rs` runs `mcp::run()` when the first argument is `mcp` (stdio, `rmcp` 3, no default features).
- `mcp.rs` opens the app DB read-only from `dirs::data_dir()/dev.r2rack.app` (same as Tauri's app_data_dir) and builds its own `AppState`. Tools call the core functions split out of the commands (`accounts::load_client`, `browse::buckets/objects`, `objects::head/text/presign_get`, `usage::usage_for`).
- Opt-in: DB migration v3 `settings` table, key `mcp_enabled` (`db::get/set_setting`), checked on every tool call. Commands `get_mcp_settings` (enabled + `current_exe` path) / `set_mcp_enabled`; `McpCard` on About.
- Limits: 50 list calls per process (`LIST_BUDGET`), download links ≤ 24 h.
- One-click setup in `mcp_clients.rs`: commands `list_mcp_clients` / `connect_mcp_client(id)` / `disconnect_mcp_client(id)`; the webview passes only an id.
  - JSON configs (Claude Desktop, Cursor, Gemini, Windsurf: `mcpServers`; VS Code: `servers`; OpenCode: `mcp`) edited with serde_json `preserve_order`; files with comments are refused.
  - Codex TOML via `toml_edit`; Claude Code via `claude mcp add/remove --scope user` (CLI looked up in common paths, then a login shell).
  - One backup `<file>.r2rack-backup`, atomic write. `refresh_outdated` re-points connected clients at the current path on startup (release builds only, when MCP is on).
- Prompts (`#[prompt_router]`, shown as slash commands): usage, browse, find (≤ 10 listings), read, link. They only return instructions that use the tools.
- Smoke test: pipe `initialize` + `tools/list` JSON-RPC lines into `target/debug/r2rack mcp`.

### Saved queue, right-click menu and Migrate (v0.5)
- **Saved queue** (`transfer/journal.rs`):
  - DB migration v4 tables `jobs` (JSON `Job` snapshot + JSON `Spec`) and `job_done` (finished item keys: upload key, copy source key, delete key).
  - `Spec` (Download/Upload/Copy/Delete/…) replaced the in-memory `Work`; every job starts through `start()` → `resolve()` (accounts + clients) → `job_for()` → `launch()`, which skips keys in the done set.
  - One writer task batches `Msg`s per transaction; the ticker saves dirty snapshots every 2 s; `JobCtx::item_done` after each item.
  - On startup `transfer::restore` reloads jobs: unfinished → `Paused` (non-resumable → Canceled), keeps the last 100 finished.
  - Commands `pause_transfer` (cancel + paused flag → Paused), `resume_transfer` (Paused or Error → Queued, counters from the done set; downloads re-check the disk, ZIP/file start over). Cancel also ends paused jobs; clear removes rows.
  - Frontend: Pause/Resume/Retry on Transfers (action column fixed `w-44`), status `paused` (not counted in the sidebar badge).
- **Right-click menu** (native `@tauri-apps/api/menu`, see DESIGN): file/folder actions plus share links from `create_share_link` (presigned GET, 60 s–7 days), copied with `tauri-plugin-clipboard-manager` (`clipboard-manager:allow-write-text`; `navigator.clipboard` has no user gesture from a native menu).
- **Migrate page** (`src/pages/Migrate.tsx`, sidebar item after Transfers):
  - Local folder: `pick_upload_sources(true)`, optional "contents only" → `plan_upload(..., contents)` → `upload::scan(paths, prefix, contents)`.
  - Whole R2 bucket: `plan_copy` with base "" and selection "".
  - Destination via `DestinationPicker` (`title`, `streamNote`). Scan shows `PlanSummary.opsAll/opsNew` (estimated Class A/B from `upload::ops` / `copy::ops`), then `start_plan` and a live report from `useJob`.
- **S3-compatible source** (`s3_source.rs`):
  - `check_s3_source(input)` (one ListObjectsV2 max-keys 1) keeps `(SourceInfo, secret, client)` in `S3Sources` memory; `SourceInfo` (no secret) rides in `CopyRequest.src_external` and the saved Spec.
  - `start()` calls `s3_source::persist` (secret → keychain user `source:<id>`); `resolve` builds the client from memory or keychain with `pseudo_account()` (id `s3:<id>`, never a real account); the journal's `forget_source` deletes the secret when the job is done, canceled or cleared.
  - `r2_client::build_s3(endpoint, region, key, secret, path_style)` is shared with R2 `build`. Only copy (never move) from an external source.
- **Check after copying** (`transfer/verify.rs`):
  - `start_plan(plan_id, replace, verify)`; Migrate passes `verify: true` (uploads and plain copies only). `Job.verify` / `Job.verified`, status `Verifying`.
  - Lists the destination prefix once and compares every entry of the spec (not only this run's) by size, plus the MD5 ETag when both sides are single-part. Mismatches count as failed (`files_done` / `bytes_done` reduced) and `Msg::Undone` removes their `job_done` rows so Retry copies them again.
  - A failed listing ends the job as Error ("Everything was copied, but checking the destination failed").
- Themed `Select` in `ui.tsx` replaces native `<select>` (see DESIGN).

### Buckets, search, bucket settings, upload links (v0.6)
- **Bucket management** (`buckets.rs`):
  - `check_name` (3–63, `[a-z0-9-]`, alphanumeric ends; mirrored by `bucketNameError` in `BucketDialogs.tsx`), command `create_bucket(id, name)` (exists / access-denied messages), `delete_empty` (aborts listed multipart uploads, DeleteBucket; NoSuchBucket counts as done).
  - `transfer::plan_empty_bucket(account_id, bucket, delete_bucket)` lists the whole bucket into a `Spec::Delete` (`delete_bucket` flag, serde default false); after a delete job with no failures the bucket itself is deleted.
  - Frontend: tree account rows get a hover "+" (New bucket) and a native right-click menu (New bucket…, Reload bucket list); bucket rows get a hover "…" and right-click (Open, Empty bucket…, Delete bucket…). `NewBucketDialog` and `BucketConfirm` (type the name to delete) in `src/components/BucketDialogs.tsx`; the tree tracks its bucket jobs and reloads the list (and leaves a deleted open bucket) via `onWriteFinished`.
- **Search** (`search.rs`):
  - `search_objects(id, bucket, prefix, query, more, refresh)` lists the prefix recursively (no delimiter, folder markers skipped) into `SearchIndexes` (memory, keyed by account/bucket/prefix). `PASS_LIMIT` 100,000 objects per pass; `more` continues from the saved token.
  - Every whitespace-separated word must appear in the path below the prefix (case-insensitive); the first 1,000 matches are returned with the total and `listCalls`.
  - `forget_search(id, bucket)` is called from `transfers.ts` `upsertJob` when a write finishes (target bucket, plus the source bucket unless upload).
  - Browser: typing in Filter shows a bar "Filtering this folder only. Press Enter to search subfolders too" + "Search subfolders"; results replace the rows (name = path below the folder), with a bar (matches, files searched, list requests, Search further / Refresh / Back to folder); typing re-searches the index after 300 ms; clearing the filter leaves search.
- **Bucket settings** (`bucket_settings.rs`):
  - `get_bucket_settings(id, bucket)` → `{cors, lifecycle}` (missing configs read as empty), `save_bucket_cors` (empty list → DeleteBucketCors; methods limited to GET/PUT/POST/DELETE/HEAD), `save_bucket_lifecycle` (empty → DeleteBucketLifecycle).
  - Editable lifecycle rule = id, prefix filter, enabled, `expire_days`, `abort_upload_days`. Anything else (date, transitions, tag/and/size filters, noncurrent) marks it `locked`, and on save the original rule is re-read from the bucket by id and written back untouched.
  - Frontend: `src/components/BucketSettings.tsx` (tabs CORS / Lifecycle, each saves on its own, "Add rule for browser uploads" preset), opened from the bucket menu "Settings…".
- **Upload links** (`bucket_settings.rs`):
  - `create_upload_link(id, bucket, key, secs)` presigns a PUT (60 s–7 days) and returns `{link, corsReady, exists}`; `link` = `https://r2rack.jutionck.com/upload.html#` + the percent-encoded signed URL (the fragment never reaches the website).
  - `allow_upload_page(id, bucket)` appends a CORS rule (origin `https://r2rack.jutionck.com`, PUT, header content-type, expose ETag), keeping the other rules; any rule with PUT from that origin or `*` counts.
  - `site/upload.html` (static, noindex, no-referrer) accepts only https `*.r2.cloudflarestorage.com` URLs with `X-Amz-Signature`, shows the name and expiry from `X-Amz-Date` / `X-Amz-Expires`, XHR PUT with progress, 5 GB limit.
  - Frontend: `UploadLinkDialog`, opened from Upload → "Upload link…" and right-click on a folder or the empty area.
  - If the site domain changes, update `UPLOAD_ORIGIN` / `UPLOAD_PAGE`.

### Metadata, large preview, keyboard browsing (v0.7)
- **Headers** (`transfer/headers.rs`): `Headers` = content type / cache control / disposition / encoding / language + `x-amz-meta-*`.
  - Macros `headers_from!` for Head/GetObject outputs and `with_headers!` for Put/CreateMultipart/CopyObject builders.
  - `MetaChanges` per header: None keep / "" remove / value replace; `set_metadata`, `remove_metadata`, `replace_metadata`.
  - `validated()` = printable ASCII, ≤ 1024 per header, names `[a-z0-9-_]`, custom metadata ≤ 2 KB.
- **Metadata jobs** (`transfer/metadata.rs`): per file HEAD, apply, skip if unchanged, else CopyObject onto itself with `MetadataDirective::Replace` + `copy_source_if_match`; above 5 GiB `copy::multipart_copy` (same key).
  - Command `plan_metadata(account_id, bucket, base_prefix, selections, label, changes)` → `Spec::Metadata` / `Mode::Metadata` (files only, markers skipped), then `start_plan`.
  - `copy::multipart_copy` takes `Headers`, and large server copies plus cross-account stream copies carry every header (before: only Content-Type). `ObjectMeta` adds the four headers.
  - The fake S3 stores headers and answers HEAD, UploadPartCopy, copy If-Match and the metadata directive.
  - Frontend: `MetadataDialog` (Actions, right-click, FileDetail "Edit metadata", which reloads when a metadata job in its bucket finishes); Transfers shows Updating (`IN_PLACE` modes).
- **Large preview:** `Preview.tsx` (kind detection + `Preview` with `large`, shared with FileDetail), `QuickLook.tsx` (full window, items = files of the current rows incl. search results, HEAD for the Content-Type, keys in the capture phase so the Browser's Escape doesn't also fire). The Browser opens it with Space on the selected file (not while typing or with a dialog open), a double-click on a file row, or FileDetail's hover button; closing selects the last file shown.
- **Keyboard browsing:** `cursor` (row id) in ObjectView, window keydown (skipped in inputs, dialogs and QuickLook): Up/Down/Home/End move and open files in the panel, Enter opens a folder or QuickLook, Backspace / Cmd+Up goes to the parent; module `cameFrom` puts the cursor on the folder just left.

### Servers, sorting, date filter (v0.8)
- Also: list sorting (`src/lib/sort.ts`) and the date filter (`DateFilter`).
- **Servers** (`servers.rs`, russh 0.66 + russh-sftp 4, aws-lc-rs like the rest):
  - DB migration v5 table `servers` (no secrets; `host_key` = trusted SHA256 fingerprint, `has_secret`). Password / key passphrase in keychain user `server:<id>`.
  - Auth `key` (path only, `load_secret_key`, RSA picks the best hash), `agent` (SSH_AUTH_SOCK; on Windows the OpenSSH pipe, then Pageant), `password` (keyboard-interactive fallback).
  - Host key: `~/.ssh/known_hosts` first, else the stored fingerprint. Unknown/changed → `test_server` returns `unknownHost` / `changedHost` with the fingerprint, and the form's "Trust" saves it (Save tests first when nothing is trusted).
  - The `Servers` state keeps one SFTP connection per server (reconnects when dead).
  - Commands `list/create/update/delete_server`, `test_server`, `list_ssh_keys`, `pick_ssh_key`, `list_server_dir`, `server_file_info`, `server_text` (256 KB), `server_preview_link` (1 h token on the `srv` URI scheme with Range; `srv:` / `http://srv.localhost` in the CSP), `enqueue_server_download` (dest must come from `pick_destination`).
- **Server downloads** (`transfer/server_download.rs`): `Spec::ServerDownload` started by `launch_server` (no R2 client; job account = `servers::pseudo_account`, id `server:<id>`). Walks folders (links to files followed, links to folders inside a selection not), `.part` + rename, 30 s stall, keeps the remote mtime and skips local files with the same size and mtime.
- Frontend: `ServerForm`, Servers section on Accounts, Browser tree Servers group, `ServerView`; `Preview` / `QuickLook` take `serverId`.
- Real-server tests are `#[ignore]`: `R2RACK_SSH_TEST=<dir>` (see the `servers.rs` tests) with an sshd on 127.0.0.1:2222.

### Server to R2 (v0.9)
- `transfer/server_walk.rs`: `walk`, shared by server downloads and uploads (files with path/size/mtime/link plus every folder walked); `ConnSource::App(app, id)` or test `Fixed`.
- `transfer/upload.rs`: `put(ctx, client, part_slots, bucket, &Item)` with `Origin::Local(path)` or `Origin::Server { conns, path, mtime }`. Each part opens its own SFTP handle, seeks and reads with the 30 s stall; `check` compares size + mtime before reading and before PUT/Complete. `Item.headers` set on PUT/CreateMultipart.
- `transfer/server_upload.rs`: `ServerUploadRequest` (mode copy/move, server_id, base, selections, contents, account/bucket/prefix), `SrvEntry` (path = done key), `enumerate`, `run` (≤ 4 files per job; move = SFTP `remove_file` after each upload; links never deleted), `remove_empty_folders` (rmdir deepest first, only empty).
- `Spec::ServerUpload { req, entries, folders }`; `resolve` returns the server pseudo account + destination client; `launch(app, …)`.
- Command `plan_server_upload(req)` → `PlanSummary`, then `start_plan` (verify only for copy). Metadata `x-amz-meta-mtime`.
- Frontend: `ServerView` Actions/right-click Copy to R2… / Move to R2…, `ServerMoveConfirm`, `DestinationPicker` `fromServer` + optional `source`, `ActionMenu` component (moved out of Browser), Migrate source `server` (`ServerSource`).
- Real-server test `real_server_copy_and_move` (`R2RACK_SSH_TEST`).

### UI shell, polish and connection status
- Design system in `docs/DESIGN.md` (tokens + dark theme in `src/index.css`, primitives in `src/components/ui.tsx`), dark graphite sidebar, light/dark/system theme (`src/lib/theme.ts`).
- Native behavior: `src/lib/native.ts`, macOS overlay title bar in `src-tauri/tauri.macos.conf.json`.
- **Per-platform look** (DESIGN → Platforms): `native.ts` sets `<html data-platform="macos|windows|linux">` (`platform`; `isMac` stays the real system for window chrome). `src/index.css` overrides tokens per platform: fonts, radius (Windows 4/8), control height `--spacing-control` (`h-control` / `w-control`: 28 macOS, 32 Windows and Linux), thin scrollbars on Windows. Dialog buttons go in `DialogActions` (`ui.tsx`), which puts the main action first on Windows. Dev preview: `localStorage` `r2rack-platform`.
- **Window material:** the window is transparent on macOS (`tauri.macos.conf.json`: `windowEffects` `hudWindow`, needs `macOSPrivateApi` + the `macos-private-api` Cargo feature) and Windows (`tauri.windows.conf.json`). `initMaterial` (`native.ts`) sets `<html data-material>`: on macOS after the Rust command `window_material` confirms the real window, on Windows 11 after `setEffects(["micaDark"])` (permission `core:window:allow-set-effects`). CSS then makes the body transparent and the sidebar (`bg-shell-fill`) a tint over the backdrop; without the attribute everything stays solid (Windows 10, Linux, browser mocks). Mica has not been tried on a real Windows machine yet. Not done: a custom Windows title bar.
- Dialogs and full-window overlays render through `createPortal(…, document.body)`, so they cover the whole window and aren't clipped by the page area (the route wrapper in `App.tsx` animates).
- First-run screen `src/components/Welcome.tsx` (Dashboard with 0 accounts).
- About page `/about` (`src/pages/About.tsx`, links in `src/lib/project.ts`: repo with star/fork counts from the GitHub API cached 1 h in localStorage, Trakteer).
- Unslop polish pass done (sidebar spacing, 32px list rows, header actions = secondary buttons).
- **Connection status:** WKWebView `navigator.onLine` is unreliable, so `src-tauri/src/net.rs` `check_network` does a TCP connect to 1.1.1.1:443 (no R2 op); the frontend polls every 10 s online / 3 s offline (`src/lib/network.ts`, `NetworkBanner`). R2 network errors additionally mark "unstable" for 30 s.

## Website, Homebrew and stats

### Landing page
- `site/index.html` + `site/home.css`, static, no build. Deployed by `.github/workflows/pages.yml` to GitHub Pages at `r2rack.jutionck.com` (custom domain set in the repo's Pages settings; DNS CNAME `r2rack` → `jutionck.github.io` in Cloudflare, DNS only). The workflow copies `docs/screenshots/*.png` to `img/` and `public/icon.svg`.
- Layout: dark first, Apple-style. Centered hero with a large headline and the app screenshot, a figure row, a statement whose sentences light up on scroll, one full-width section per feature alternating black and `#f5f5f7`, a tile grid, AI, privacy, download, open source. Orange is the only accent. Download links are filled from the GitHub API `releases/latest`.
- Motion: sections and screenshots fade/rise in via IntersectionObserver, all off with reduced motion or without JS.
- Navbar (`nav.glass`, landing page and docs pages; theirs comes from `scripts/site-docs.mjs`; links Features, Migrate, AI assistants, Privacy, Docs, GitHub, Download): flat black like the hero at the top; once the page scrolls, a centered, fully rounded floating pill of dark glass (blur 24px, 74% opacity so links stay readable over light sections), keeping its 52px height so nothing shifts. The phone menu forces the flat bar; on phones (≤ 600px) the logo shows only the icon.
- Back to top: a round button bottom right after the first screen (JS only, hidden while the phone menu is open).
- Clips: the Browse, Sort and filter, Servers, Transfers and Migrate sections show short looping clips (`site/video/{search,filter,servers,transfers,migrate}.mp4`, H.264 2560×1600, ~0.3–0.5 MB each, posters = last frame as `.jpg`), recorded from the mock with a drawn cursor, frame by frame at 30 fps (the mock fakes `transfer-update` events for moving progress). They play muted only while on screen, never with reduced motion (poster instead). Posters are `data-poster`, set by JS only when a clip comes within 800px of the screen (a `<noscript>` image per clip covers no-JS), so the ~0.8 MB of posters doesn't load with the page. Upload links and Usage keep screenshots.
- Hero image: a `<picture>` with AVIF at 1280/1920/2560 wide (`site/img/browser-dark-*.avif`, committed, ~36–79 KB) and the PNG as fallback, `fetchpriority="high"`. When `docs/screenshots/browser-dark.png` changes, re-encode: `ffmpeg -i docs/screenshots/browser-dark.png -vf "scale=W:-2:flags=lanczos:out_color_matrix=bt709:out_range=pc,format=yuv420p10le" -color_primaries bt709 -color_trc iec61966-2-1 -colorspace bt709 -color_range pc -c:v libsvtav1 -crf 24 -preset 4 -frames:v 1 site/img/browser-dark-W.avif`.
- SEO/GEO: `site/robots.txt` (allow all, points to the sitemap), `site/sitemap.xml` (/, /docs, /mcp, /download-r2-bucket, /migrate-to-r2, /compare; add new public pages there), `site/llms.txt` (plain summary + links for AI search; keep it in step with features), JSON-LD `SoftwareApplication` in the landing page head (no version, so it can't go stale). Every public page has `og:image` (`img/browser-dark.png`) and `twitter:card`; the docs pages get theirs from `scripts/site-docs.mjs`.
- Demo video: `https://www.youtube.com/watch?v=iSsxHKDkHco` (YouTube). Linked, never embedded (no Google request on the page, matches the privacy section): hero "Watch the demo", README link row and thumbnail, `docs/GUIDE.md` Next steps, `site/llms.txt`.
- Docs: the navbar's "Docs" opens `/docs` (Get started: install, R2 token, account, analytics token, servers, costs, troubleshooting); the download section's note and the footer link there too. Docs pages share a "Docs" page switcher above the contents list.
- Accessibility (audit 2026-12-16): every page starts with a "Skip to content" link (`.skip`, to `#main`). Small text on light sections uses `#6e6e73` or darker, and the light-section accent `--brand-ink` is `#b34f0b`, so both pass 4.5:1 on `#f5f5f7`. Areas that scroll sideways carry `data-scroll`, `tabindex="0"`, `role="region"` and a unique label (on the docs pages `scripts/site-docs.mjs` sets these only where content actually overflows). The docs pages' navbar has the same targets as the landing page (AI assistants → `/#ai`) and marks Docs as current.
- IndexNow: key file `site/5822665b8ce7ebf2b0c2c463da36ec04.txt`; after every push deploy, `pages.yml` posts all sitemap URLs to `api.indexnow.org` (Bing, Yandex and others). A failed ping doesn't fail the deploy. Keep the key in the file name, the file's content and the workflow's `KEY` in step.
- Search engines: Google Search Console has the Domain property `jutionck.com` (verified by DNS, covers this subdomain) with `https://r2rack.jutionck.com/sitemap.xml` submitted (2026-12-16). Robots policy, decided 2026-12-16: allow every crawler, including AI training and AI search crawlers, so the app can be found and cited.
- The comparison page (`docs/COMPARE.md`) makes claims about rclone and Cyberduck: re-check them when either changes, and keep cells that can't be confirmed as "Not built in" rather than "No".
- `site/404.html`: GitHub Pages serves it for any missing path, at any depth, so its links and assets are absolute (`/home.css`, `/docs`). noindex, not in the sitemap.
- `site/home.css` also styles the docs pages (dark hero, the MCP guide's example questions as bubbles, then the guide on `#f5f5f7` with a sticky contents list that marks the section being read) and the upload page (plus a few page styles of its own).

### Screenshots
- `docs/screenshots/` (browser, dashboard, transfers, search, migrate, uploadlink, filter, servers; light and dark), captured from `dist` with a mock `__TAURI_INTERNALS__` and English sample data. Used by the README (light/dark via `<picture>`) and the website.

### CI
- `build.yml` skips pushes that only touch `site/`, `docs/`, `scripts/`, Markdown files, `LICENSE`, issue templates or the pages/homebrew/stats workflows, so the app is built only when code changes.

### Homebrew
- Tap repo `jutionck/homebrew-tap`, `Casks/r2rack.rb`: arch arm/intel → `_aarch64` / `_x64` .dmg, `auto_updates true`, `depends_on :macos`, zap of `~/Library/*/dev.r2rack.app`, caveats with the `xattr` command. Passes `brew audit --online --strict` and `brew style`.
- Homebrew requires `brew trust jutionck/tap` before loading the cask.
- `.github/workflows/homebrew.yml` runs when a release is published (or by hand with a tag): reads the .dmg SHA-256 digests from the release API and rewrites version + checksums in the tap with the secret `HOMEBREW_TAP_TOKEN` (fine-grained, Contents read/write on the tap only).
- Keep the .dmg names `r2rack_<v>_aarch64.dmg` / `_x64.dmg`.

### Download stats
- Unlisted `site/stats.html` (`/stats`, noindex, not linked from the site): live counts from the GitHub API (installers by OS and file type, by version, macOS updates = `.app.tar.gz`, update checks = `latest.json`, stars/forks/watchers), changes vs the snapshot from 7 days ago, and one main chart (Per day bars / Total line from `history.json` on the `stats` branch, with today's point live; By release bars, the default until two snapshots exist; 30 days / All).
- `.github/workflows/stats.yml` runs `scripts/stats-snapshot.mjs` daily (02:17 UTC, or by hand) and commits one entry per day to the `stats` branch only, never main. Each snapshot also stores `repo: {stars, forks, watchers}`.
- The page and the script classify files the same way; change both together.

## UI verification

- Without the real app: headless Chrome screenshots of `dist` with a fake `window.__TAURI_INTERNALS__` mock.
- Don't kill the user's running `pnpm tauri dev`.
