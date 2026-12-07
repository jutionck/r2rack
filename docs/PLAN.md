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
  quota.rs      – usage per bucket/account, cached
  events.rs     – emit progress to the frontend (tauri::Emitter)
src/ (React)
  pages: Dashboard (account cards + quota bars), Browser (account→bucket→folder tree), Transfers (queue)
```

## Important technical notes
1. **Token permissions**: `ListBuckets` needs an R2 token with "Admin Read & Write" (or Admin Read) permission. A bucket-scoped token can't list buckets. Onboarding should explain this and let the user add bucket names manually as a fallback.
2. **Quota monitoring**:
   - Default: sum object sizes via `ListObjectsV2`, cached in SQLite with a manual refresh button. Warning: List is a **Class A** operation (1M/month free), so it shouldn't refresh automatically too often.
   - Optional (more accurate, cheaper): a Cloudflare API token with "Account Analytics: Read", queried through GraphQL `r2StorageAdaptiveGroups`.
   - Show a bar such as "7.2 / 10 GB", with a warning at ≥ 80%.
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
7. Quota dashboard (listing + optional GraphQL).
8. Release: README (English only, by decision), ToS disclaimer, MIT license, Tauri updater, GitHub Releases. Partly done: v0.1.0 is on GitHub Releases with installers for all three systems, English README with install guide and screenshots, disclaimer and MIT license. Still open: updater, code signing. macOS signing and notarization need an Apple Developer account ($99/year); without one, document the Gatekeeper workaround.

## Verification
- **Integration tests in Rust** against a local **MinIO** (S3-compatible, Docker) for list, download (folder/ZIP), multipart upload, copy and cross-"account" transfer (two MinIO credentials or instances).
- **Manual end-to-end** on real R2: two test Cloudflare accounts, each with one bucket holding nested folders, a file over 100 MB and about 1,000 small files. Check that:
  - the downloaded folder structure is identical (compare checksums),
  - the ZIP opens correctly,
  - cross-account transfer works,
  - the quota number matches the dashboard,
  - secrets don't appear in SQLite or logs.
- `pnpm tauri build` succeeds on all three OSes in CI.
