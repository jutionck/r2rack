# R2 Multi-Account Manager — Desktop App (Tauri, open source)

## Context
The Cloudflare R2 dashboard has no way to download a folder or bucket in one go, and every access needs a dashboard login. That gets painful when you have several Cloudflare accounts. Existing tools (rclone, Cyberduck, S3 Browser) are generic S3 clients: they are technical, they don't show R2 quota per account, and they don't show many accounts in one view.

Goal: an open-source desktop app (macOS/Windows/Linux) where you:
- add many R2 accounts with API tokens (no dashboard login),
- see all buckets from all accounts in one dashboard,
- bulk download as a folder or ZIP,
- monitor storage use per account against the 10 GB free tier,
- upload files and transfer them between buckets or accounts.

Positioning: "manage many R2 accounts easily", **not** "combine free accounts". Splitting data across free accounts to get around the limit may break Cloudflare's ToS, so the README should include a disclaimer.

Project name: r2rack (renamed from the working name r2desk, which is taken on GitHub).

## Stack
- **Tauri v2**: Rust backend plus a frontend of React, Vite, TypeScript, Tailwind and shadcn/ui.
- **Rust crates**: `aws-sdk-s3` (endpoint `https://<account_id>.r2.cloudflarestorage.com`, region `auto`), `tokio`, `async_zip` (streaming ZIP to disk), `keyring` (OS Keychain / Credential Manager / libsecret), `rusqlite` (metadata and quota cache), `reqwest` (Cloudflare GraphQL API).
- **Key principle**: every transfer runs in Rust and streams straight to or from disk. Nothing goes through a server, and credentials never leave the device.

## Architecture
```
src-tauri/src/
  accounts.rs   – account CRUD; secret in the keychain, metadata (name, account_id, color) in SQLite
  r2_client.rs  – S3 client factory per account (Client cached per account id)
  browse.rs     – list buckets, list objects (paginated, prefix/delimiter = folder)
  transfer/
    queue.rs    – job queue global (concurrency limit, pause/cancel, retry w/ backoff)
    download.rs – folder sync (keeps structure) and ZIP mode (STORE, streaming)
    upload.rs   – single PUT up to 8 MiB, multipart above that (Content-MD5 on every request)
    copy.rs     – same account: CopyObject/UploadPartCopy; across accounts: stream GET→PUT/multipart, resuming the GET
  usage.rs      – storage per bucket and operations this month from Cloudflare GraphQL Analytics, cached 10 min
  events.rs     – emit progress to the frontend (tauri::Emitter)
src/ (React)
  pages: Dashboard (account cards + usage meters), Browser (account→bucket→folder tree), Transfers (queue)
```

## Important technical notes
1. **Token permissions**: `ListBuckets` needs an R2 token with "Admin Read & Write" (or Admin Read) permission. A bucket-scoped token can't list buckets. Onboarding should explain this and let the user add bucket names manually as a fallback.
2. **Quota monitoring**:
   - Decided: Cloudflare GraphQL Analytics only. An optional per-account Cloudflare API token with "Account Analytics: Read" (keychain, checked with a real query before it is saved). `r2StorageAdaptiveGroups` gives the latest size and object count per bucket, `r2OperationsAdaptiveGroups` the operations since the start of the month (UTC), split into Class A, Class B and free by action type. Summing object sizes with `ListObjectsV2` was dropped: it costs Class A operations and gets slow on large buckets.
   - Each account is shown against its own free tier (10 GB-month, 1M Class A, 10M Class B). Nothing is summed across accounts.
   - Bars such as "8.8 GB 88%", red from 80%. Results are cached 10 minutes in Rust; refresh is manual.
3. **Bulk download**: two modes. (a) Sync to a local folder, skipping files whose size and ETag already match. (b) ZIP using STORE mode (no compression), streamed so it doesn't eat RAM. Concurrency defaults to 4–8 parallel transfers.
4. **Cross-account transfer**: S3 has no server-side copy between accounts, so the app streams GET to a multipart PUT through itself (bytes flow through the user's internet). Within one account, use CopyObject; above 5 GB, use UploadPartCopy.
5. **Security**: secrets only live in the OS keychain, never in plain files or logs. Exporting and importing the account config should be encrypted with a password, or exclude secrets entirely.

## Milestones
1. **Done.** Scaffold Tauri v2 + React + Tailwind; CI build matrix (GitHub Actions `tauri-action`) for mac/win/linux.
2. **Done.** Account management + keychain + "Test connection".
3. **Done.** Browser: all accounts → buckets → folders (virtualized list for thousands of objects).
4. **Done.** Transfer queue + bulk download (folder and ZIP) with a progress UI.
5. **Done.** Upload (drag and drop) + multipart; asks before replacing existing objects (Replace / Skip existing / Cancel).
6. **Done.** Copy/move between buckets and accounts; server-side within one account, streamed between accounts, asks before replacing, a move deletes each original only after its copy succeeded.
7. **Done.** Usage dashboard from Cloudflare GraphQL Analytics: storage per bucket and Class A/B operations this month, per account, with an optional analytics token.
8. **Done.** Release: README (English only, by decision), ToS disclaimer, MIT license, Tauri updater, GitHub Releases. v0.1.0 and v0.2.0 are on GitHub Releases with installers for all three systems, English README with install guide and screenshots, disclaimer and MIT license. Updater done: tauri-plugin-updater with the GitHub `latest.json` feed, signed with a free minisign key (secrets in CI, update bundles only on tag builds), one quiet check at startup plus "Check for updates" on About. Code signing: decided not to pay for it (Apple Developer $99/year, Windows certificate); the README documents the Gatekeeper and SmartScreen steps instead.

## After the eight milestones (v0.3.0 and later)
- **Done.** Delete files and folders (confirmation with file count and size; one free DeleteObject per key, folder markers last) and rename (copy inside R2 + delete, refuses a taken name, a folder with several files asks first). Move and rename also clean up empty folder markers.
- **Done (v0.4.0).** Read-only MCP server: the same executable run as `r2rack mcp` (stdio, `rmcp`), opt-in on About, tools list_accounts / list_buckets / list_objects / get_object_info / read_text_file / create_download_link / get_usage, 50 listings per session, `/r2rack` prompts (usage, browse, find, read, link) and one-click Connect for 8 clients. Guide in `docs/MCP.md` and on the website. Core functions were split from the Tauri commands so both share them.
- **Done (v0.5.0).** Migration wizard into R2 from a local folder, another S3-compatible service, or another R2 account (whole bucket). Step 1 done: the transfer queue survives restarts (jobs and finished items in SQLite), with pause, resume and retry of failed files. Step 2 done: the Migrate page for a local folder (optionally its contents only) and a whole R2 bucket, with a scan that shows files, size, what already exists and an estimate of billed requests, then runs as one saved transfer job with a live report. Step 3 done: S3-compatible sources (endpoint, region, bucket, optional folder, path-style), checked with one list call; the secret stays in memory and goes into the keychain only while a migration job needs it. Large S3 migrations (100 GB or 1 million files) show a pointer to Super Slurper. Step 4 done: after copying, a migration lists the destination once and checks every file is there with the same size (and the same MD5 where both sides have one); files that don't match count as failed and Retry copies them again. Released 2026-12-10. Very large S3 migrations get pointed to Cloudflare Super Slurper instead.
- **Done.** Native right-click menu in the Browser, with share links that work for 1 hour, 1 day or 7 days.
- **Done (v0.6.0).** Bucket management: create a bucket, empty one (a normal delete job in Transfers), and delete one (empties it, aborts unfinished multipart uploads, then DeleteBucket; asks for the bucket name).
- **Done (v0.6.0).** Search below a folder: one recursive listing into a session index (up to 100,000 files per pass, "Search further" continues), words matched anywhere in the path, results act like normal rows. Indexes are dropped when a write into the bucket finishes.
- **Done (v0.6.0).** Bucket settings: CORS rules (origins, methods, headers, max age, a preset for browser uploads) and lifecycle rules (folder, on/off, delete after N days, cancel unfinished uploads after N days). Rules with parts r2rack can't edit are kept unchanged.
- **Done (v0.6.0).** Upload links: a presigned PUT for one file name (1 hour, 1 day or 7 days) wrapped in `r2rack.jutionck.com/upload.html#<signed url>`. The static page uploads from the recipient's browser (up to 5 GB, one PUT); the bucket needs a CORS rule allowing PUT from that origin, which r2rack adds on request next to the existing rules.
- **Done (v0.7 work).** Edit metadata: Content-Type, Cache-Control, Content-Disposition, Content-Encoding, Content-Language and custom `x-amz-meta-*` values, for one file (current values shown) or many files and folders (only filled-in fields change, plus remove options). Each file gets a HEAD, then a CopyObject onto itself with the new headers (If-Match on the version read); files already matching are skipped; above 5 GiB the copy goes in parts. Runs as a saved transfer job. Copies (large server-side and between accounts) now carry all these headers, not only Content-Type.
- **Done (v0.7 work).** Homebrew tap `jutionck/homebrew-tap` with an r2rack cask, updated by a workflow when a release is published.
- **Done (v0.7 work).** Large preview: Space, double-click or "Open large" shows the file full window; arrow keys move through the files of the folder; text, images, video, audio and PDF.
- **Done (v0.7 work).** Servers over SSH (SFTP), read only: `servers.rs` (russh + russh-sftp), login by key file, SSH agent or password (secrets in the keychain), host key checked against `known_hosts` or a fingerprint trusted in the form. Browser tree has a Servers group; `ServerView` browses, previews (text, plus media through the `srv` URI scheme with Range) and downloads files or folders as saved transfer jobs (`Spec::ServerDownload`).
- Next: copy and move from a server into R2 (and a server as a Migrate source). Then more package managers (winget, Scoop, AUR). Small items are tracked as `good first issue` on GitHub.

## Verification
- **Integration tests in Rust** against a local **MinIO** (S3-compatible, Docker) for list, download (folder/ZIP), multipart upload, copy and cross-"account" transfer (two MinIO credentials or instances).
- **Manual end-to-end** on real R2: two test Cloudflare accounts, each with one bucket holding nested folders, a file over 100 MB and about 1,000 small files. Check that:
  - the downloaded folder structure is identical (compare checksums),
  - the ZIP opens correctly,
  - cross-account transfer works,
  - the quota number matches the dashboard,
  - secrets don't appear in SQLite or logs.
- `pnpm tauri build` succeeds on all three OSes in CI.
