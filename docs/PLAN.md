# r2rack: plan and architecture

How r2rack came about, how it is built, and what has shipped. For how it looks and reads, see [DESIGN.md](DESIGN.md); for the AI assistant server, see [MCP.md](MCP.md).

- [Why r2rack exists](#why-r2rack-exists)
- [Stack](#stack)
- [Architecture](#architecture)
- [Technical decisions](#technical-decisions)
- [Roadmap](#roadmap)
- [Server to R2 (v0.9.0)](#server-to-r2-v090)
- [Verification](#verification)

## Why r2rack exists

The Cloudflare R2 dashboard can't download a folder or bucket in one go, and every visit needs a dashboard login. That gets painful with several Cloudflare accounts. Existing tools (rclone, Cyberduck, S3 Browser) are generic S3 clients: they are technical, they don't show R2 usage per account, and they don't show many accounts in one view.

The goal is an open-source desktop app (macOS, Windows, Linux) where you:

- add many R2 accounts with API tokens, without a dashboard login
- see the buckets of every account in one place
- download folders and buckets in bulk, as a folder or a ZIP
- watch each account's storage and operations against its own free tier
- upload files and move them between buckets and accounts

**Positioning:** "manage many R2 accounts easily", never "combine free accounts". Spreading data over free accounts to get around the limits may break Cloudflare's Terms of Service, so the README carries a disclaimer.

**Name:** r2rack, renamed from the working name r2desk, which was taken on GitHub.

## Stack

- **Tauri v2:** a Rust backend and a React, Vite, TypeScript and Tailwind v4 frontend.
- **Rust crates:**
  - `aws-sdk-s3` (endpoint `https://<account_id>.r2.cloudflarestorage.com`, region `auto`)
  - `tokio`, `async_zip` (streaming ZIP to disk)
  - `keyring` (Keychain, Credential Manager, Secret Service)
  - `rusqlite` (accounts, servers, saved transfer jobs)
  - `reqwest` (Cloudflare GraphQL Analytics)
  - `russh` and `russh-sftp` (servers over SSH)
  - `rmcp` (the MCP server)
- **Key principle:** every transfer runs in Rust and streams straight between disk (or a server over SFTP) and R2. Nothing passes through a server of ours, and credentials never leave the device.

## Architecture

```
src-tauri/src/
  accounts.rs, secrets.rs   account CRUD; secrets in the keychain, the rest in SQLite
  db.rs                     SQLite and its migrations
  r2_client.rs              S3 client per account (cached), error messages
  browse.rs, search.rs      listings (prefix + delimiter = folder), recursive search
  objects.rs                file info, previews, share links
  buckets.rs                create and delete buckets
  bucket_settings.rs        CORS, lifecycle rules, upload links
  servers.rs                SSH/SFTP servers
  s3_source.rs              other S3-compatible services as a migration source
  usage.rs                  storage and operations from Cloudflare GraphQL Analytics
  mcp.rs, mcp_clients.rs    read-only MCP server, one-click client setup
  net.rs                    connection check
  transfer/
    mod.rs                  the global queue: limits, pause, resume, cancel, progress events
    journal.rs              saved jobs, so the queue survives restarts
    download.rs             folder sync and ZIP (STORE, streaming)
    upload.rs               single PUT up to 8 MiB, multipart above (Content-MD5 on every request)
    copy.rs                 same account: CopyObject / UploadPartCopy; other accounts: streamed GET → PUT
    delete.rs, metadata.rs  deletes, metadata edits (CopyObject onto itself)
    server_walk.rs          walks server folders for downloads and uploads
    server_download.rs      server → this computer
    server_upload.rs        server → R2 (copy and move)
    verify.rs               checks the destination after a migration
    paths.rs                safe local paths
    testkit.rs              in-memory fake S3 for the tests
src/
  pages/                    Dashboard, Browser, Transfers, Migrate, Accounts, About
  components/               shared primitives in ui.tsx, dialogs, panels
  lib/                      typed command wrappers (api.ts), transfer store, formatting
site/                       the website (static)
```

## Technical decisions

1. **Token permissions.** `ListBuckets` needs an R2 token with Admin Read (or Admin Read & Write). A bucket-scoped token can't list buckets, so the account form takes bucket names by hand as a fallback.
2. **Usage numbers come from GraphQL Analytics only.**
   - An optional per-account Cloudflare API token with "Account Analytics: Read", stored in the keychain and checked with a real query before saving.
   - `r2StorageAdaptiveGroups` gives the latest size and object count per bucket; `r2OperationsAdaptiveGroups` gives operations since the start of the month (UTC), split into Class A, Class B and free by action type.
   - Summing object sizes with `ListObjectsV2` was dropped: it costs Class A operations and gets slow on large buckets.
   - Each account is shown against its own free tier (10 GB-month, 1M Class A, 10M Class B). Nothing is summed across accounts. Bars turn red from 80%. Results are cached 10 minutes; refresh is manual.
3. **Bulk download has two modes.** Sync to a local folder, skipping files whose size and ETag already match; or a ZIP in STORE mode (no compression), streamed so it doesn't use much memory.
4. **Cross-account transfers stream through the app.** S3 has no server-side copy between accounts, so the app streams a GET into a PUT or multipart upload. Inside one account it uses CopyObject, and UploadPartCopy above 5 GB.
5. **Secrets only in the OS keychain.** Never in plain files, SQLite or logs.
6. **No paid code signing.** The README documents the Gatekeeper and SmartScreen steps instead.

## Roadmap

### The first eight milestones (v0.1.0 and v0.2.0)

| # | Milestone | Notes |
|---|---|---|
| 1 | Scaffold | Tauri v2, React, Tailwind; CI build matrix for macOS, Windows and Linux |
| 2 | Accounts | Keychain, "Test connection" |
| 3 | Browser | All accounts → buckets → folders, virtualized list for thousands of objects |
| 4 | Transfers and bulk download | Queue with progress; folder and ZIP downloads |
| 5 | Upload | Drag and drop, multipart; asks before replacing (Replace / Skip existing / Cancel) |
| 6 | Copy and move | Server-side inside one account, streamed between accounts; a move deletes each original only after its copy succeeded |
| 7 | Usage dashboard | Storage per bucket and Class A/B operations this month, per account, with an optional analytics token |
| 8 | Release | README, Terms of Service disclaimer, MIT license, signed updates from GitHub Releases (one quiet check at startup, "Check for updates" on About) |

All eight are done.

### Releases since

| Version | Date | What shipped |
|---|---|---|
| v0.3.0 | 2026-12-09 | Delete files and folders (confirmation with file count and size; folder markers last) and rename (copy inside R2 + delete, refuses a taken name). Move and rename clean up empty folder markers |
| v0.4.0 | 2026-12-09 | Read-only MCP server: the same executable run as `r2rack mcp`, opt-in on About, seven tools, 50 listings per session, `/r2rack` prompts and one-click Connect for 8 clients. Guide in `docs/MCP.md` |
| v0.5.0 | 2026-12-10 | Migration wizard (local folder, R2 bucket, S3-compatible service) with a scan and request estimate, a transfer queue that survives restarts (pause, resume, retry failed files), a check of the destination afterwards, and a native right-click menu with share links. Very large S3 migrations get a pointer to Cloudflare Super Slurper |
| v0.6.0 | 2026-12-10 | Bucket management (create, empty, delete), search below a folder, bucket settings (CORS, lifecycle), upload links |
| v0.6.1 | 2026-12-10 | The Dashboard no longer counts paused transfers |
| v0.7.0 | 2026-12-10 | Edit metadata, full-window preview, Homebrew tap updated by a workflow on release |
| v0.8.0 | 2026-12-10 | Servers over SSH (browse, preview, download), sorting, the date filter, keyboard browsing |
| v0.9.0 | 2026-12-11 | Copy and move from a server into R2, and a server as a Migrate source (see below) |
| v0.9.1 | 2026-12-11 | Dialogs open over the whole window (they could slide under the sidebar), one content width for every page, same-length progress bars in Transfers and Migrate |

### Next

- More package managers: winget, Scoop, AUR.
- Small items are tracked as `good first issue` on GitHub.

## Server to R2 (v0.9.0)

The design as built, kept for reference.

### What the user gets

- **Browser:** with a server open, check files or folders, then **Actions → Copy to R2…** or **Move to R2…** (also on right-click, and "Copy to R2" in the detail panel). `DestinationPicker` picks account, bucket and folder; a copy with existing keys gets `ConflictConfirm`. The job runs in Transfers like any other: pause, resume after a restart, retry failed files.
- **Migrate:** a fourth source, **Server**. Pick a server and browse to a folder (optionally its contents only). Scan shows files, size, what already exists and the estimated billed requests, then it runs as one saved job and checks the destination afterwards (size only). Migrate only copies.
- **Data path:** server → this computer → R2, because SFTP can't push to S3 by itself. The picker and Migrate say so: "Files pass through this computer, so the speed depends on both connections."

### Move deletes on the server

Move is the first time r2rack writes to a server (decided: yes).

- Each file is deleted with SFTP `remove` only after its upload finished. A failed delete fails that file ("copied, but it could not be deleted from the server"), so Retry uploads it again and tries the delete again.
- After a move with no failures, the walked folders that are now empty are removed with `rmdir`, deepest first. A folder that still holds anything stays.
- A link to a file is uploaded as the file it points to, but a move never deletes the link or its target.
- A move always asks first (`ServerMoveConfirm`): server name, file count and size, and Skip existing / Replace and move when keys already exist.

### Rust

1. **Shared walk** (`transfer/server_walk.rs`): `walk(conn, selections, canceled)` returns the files (path, size, mtime, reached through a link) and every folder walked. Links to files are followed, links to folders inside a selection are not. `ConnSource` gives jobs the app's SFTP connection per server (or a fixed one in tests) and drops a dead one after a failure. `server_download.rs` uses it too.
2. **Upload engine** (`transfer/upload.rs`): `put(ctx, client, part_slots, bucket, item)` takes an `Item` (origin, key, size, `Headers`). The origin is a local file or a server file (`Origin::Server`). Server parts open their own handle, seek and read (30 s stall timeout per read), so parts of one file read in parallel.
3. **Changed files:** the file is checked (size, and for a server the modified time) before the first read and again before the PUT or CompleteMultipartUpload. A difference fails the file with "The file changed on the server while it was copying".
4. **Spec and job** (`transfer/server_upload.rs`, `journal.rs`, `mod.rs`): `Spec::ServerUpload { req, entries, folders }`. `resolve()` gives the server's pseudo account as the source and the destination client. `job_done` holds the remote path; a resumed job skips finished files, and a half-done multipart starts that file over. At most 4 files of one job are read at once.
5. **Plan step:** `plan_server_upload(req)` → `PlanSummary`, then the shared `start_plan(plan_id, replace, verify)`. Keys are the remote path below `base` under the destination prefix; with `contents` and one folder, below that folder. Names over 1,024 bytes are rejected.
6. **Headers:** Content-Type from the file name; the server's modified time as `x-amz-meta-mtime` (Unix seconds, the key rclone uses).

### Frontend

- `ServerView.tsx`: Actions menu, right-click entries, Copy to R2 in the detail panel, `ServerMoveConfirm`, lists again when a move from this server finishes. `ActionMenu` moved into `src/components/ActionMenu.tsx`.
- `DestinationPicker.tsx`: `source` optional, `fromServer` for the pass-through and move notes.
- `Migrate.tsx`: source kind `server` with `ServerSource` (server select, folder browser, contents only).

### Tests

- Unit: key mapping (nested folders, contents only, the root folder, spaces, non-ASCII), request checks, headers.
- `real_server_copy_and_move` (ignored, needs `R2RACK_SSH_TEST`): a folder with a multipart file into the fake S3, a move that deletes the files and the emptied folders, and a file that changes after planning. Run with `USER=<you> R2RACK_SSH_TEST=<dir> cargo test real_server_ -- --ignored` against an sshd on 127.0.0.1:2222.

## Verification

- **Rust tests** run against the in-memory fake S3 (`transfer/testkit.rs`): listing, folder and ZIP downloads, multipart uploads, copies, cross-account transfers, dropped connections.
- **By hand on real R2:** two test accounts, each with a bucket holding nested folders, a file over 100 MB and about 1,000 small files. Check that:
  - a downloaded folder matches the source (compare checksums)
  - the ZIP opens correctly
  - cross-account transfers work
  - the usage numbers match the Cloudflare dashboard
  - no secret appears in SQLite or logs
- **CI** builds the installers on macOS, Windows and Linux for every change to the code.
