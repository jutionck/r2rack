# r2rack

Open-source Tauri v2 desktop app (React + TS + Tailwind v4 frontend, Rust backend) to manage **multiple Cloudflare R2 accounts** via API tokens — no dashboard login.

Full plan & architecture: `docs/PLAN.md` (8 milestones).

## Status
- [x] Milestone 1 — scaffold (Tauri v2, React, Tailwind, sidebar layout w/ placeholder pages Dashboard/Browser/Transfers), CI build matrix (`.github/workflows/build.yml`), README + MIT license.
- [x] Milestone 2 — account management. Rust: `accounts.rs` (CRUD + commands `list/create/update/delete_account`, `test_connection` for unsaved form, `test_account` for saved), `db.rs` (rusqlite bundled, `user_version` migrations, DB at app_data_dir/r2rack.db), `secrets.rs` (keyring v4, service `dev.r2rack.app`, user = account uuid), `r2_client.rs` (S3 client factory + per-account cache + error classification). Test = ListBuckets; on AccessDenied falls back to ListObjectsV2 on manually entered buckets (bucket-scoped tokens). Frontend: `/accounts` page + `AccountForm` modal, Dashboard shows account cards. `cargo test` (keychain test is `#[ignore]`, run with `--include-ignored`).
- [x] Milestone 3 — Browser. Rust `browse.rs`: `list_buckets` (falls back to manual bucket names on AccessDenied), `list_objects` (delimiter `/`, 1000/page, continuation token). Frontend: account→bucket tree, breadcrumb, client-side filter, virtualized list (`@tanstack/react-virtual`), manual "load more" + refresh only. Listings cached in memory per session (`src/lib/browseCache.ts`) to save Class A ops; `forgetAccount` on edit/delete.
- [x] Milestone 4 — transfer queue + bulk download. Rust `transfer/`: `mod.rs` (global queue, max 3 jobs / 6 files in flight, `transfer-update` events every 250 ms, commands `enqueue_download/list_transfers/cancel_transfer/clear_transfers`; jobs in memory only), `download.rs` (modes file/folder/zip; retry 3x w/ backoff; `.part` then rename; folder sync skips size+MD5 match, size-only for multipart ETags; ZIP = async_zip STORE streaming, Zip64), `paths.rs` (key → safe path, neutralizes `..`/Windows chars). Also `objects.rs` (head/presign/text preview). Frontend: `lib/transfers.ts` store, `lib/download.ts`, Transfers page, Browser checkboxes + Download menu, sidebar badge, Dashboard cards open Browser.
- [x] Milestone 5 — upload. Rust `transfer/upload.rs`: `scan` (dropped folders keep their name, skips .DS_Store/Thumbs.db/desktop.ini/._*, follows file symlinks only), `existing` (list per dropped folder, HEAD per single file), single PUT ≤ 8 MiB else multipart (8 MiB parts, grows to stay < 9,000 parts, 4 parts/file, global 8 parts in memory), Content-MD5 on every request, abort multipart on failure/cancel. Client uses `RequestChecksumCalculation::WhenRequired`. Commands `pick_upload_sources`, `plan_upload` → `UploadPlan` (existing keys), `start_upload(plan_id, replace)`, `discard_upload`. Drops handled in `lib.rs` `on_window_event` (emits `files-dropped` with a token). Frontend: Upload menu + drop overlay + `UploadConfirm` (Replace / Skip existing / Cancel) in Browser; folder reloads once when an upload into it finishes (`onUploadFinished`).
- [ ] 6 Cross-account copy · 7 Quota dashboard · 8 Release
- Published: repo `jutionck/r2rack` (public), release v0.1.0 (2026-12-07) with installers for macOS arm/x64, Windows exe/msi, Linux deb/rpm/AppImage built by CI. Release flow: bump version in package.json + tauri.conf.json + Cargo.toml, push tag `vX.Y.Z`, CI makes a draft, write notes, check the draft's tag field is `vX.Y.Z` before Publish (v0.1.0 got published as `untagged-…` and had to be re-pointed).
- README has screenshots in `docs/screenshots/` (light/dark via `<picture>`), captured from `dist` with a mock `__TAURI_INTERNALS__` and English sample data.

- UI polish + native pass done: design system in `docs/DESIGN.md` (tokens + dark theme in `src/index.css`, primitives in `src/components/ui.tsx`), dark graphite sidebar, light/dark/system theme (`src/lib/theme.ts`), native behavior (`src/lib/native.ts`, macOS overlay title bar in `src-tauri/tauri.macos.conf.json`), connection status (`src/lib/network.ts`, `NetworkBanner`). First-run screen `src/components/Welcome.tsx` (Dashboard with 0 accounts). About page `/about` (`src/pages/About.tsx`, links in `src/lib/project.ts`: repo `jutionck/r2rack` with star/fork from the GitHub API cached 1 h in localStorage, Trakteer). Renamed r2desk → r2rack (name taken on GitHub); identifier `dev.r2rack.app`. Unslop polish pass done (sidebar spacing, 32px list rows, header actions = secondary buttons).
- Connection status: WKWebView `navigator.onLine` is unreliable, so `src-tauri/src/net.rs` `check_network` does a TCP connect to 1.1.1.1:443 (no R2 op); frontend polls every 10 s online / 3 s offline. R2 network errors additionally mark "unstable" for 30 s.
- UI verification without the real app: headless Chrome screenshots of `dist` with a fake `window.__TAURI_INTERNALS__` mock. Don't kill the user's running `pnpm tauri dev`.

## Rules
- Keep the docs current in the same change: when behavior, features, UI patterns or the roadmap change, update `CLAUDE.md` (status/rules), `README.md` (user-facing features, install, tokens), `docs/PLAN.md` (milestones) and `docs/DESIGN.md` (components, layers, copy) as needed.
- Follow `docs/DESIGN.md` for any UI change (semantic color tokens only, type scale, copy rules).
- User communicates in Indonesian, but everything in the project is English: UI copy, Rust error messages, docs, README, commits (open source for a worldwide audience). Numbers in en-US format (`2.2 GB`, `1,240 files`) via `src/lib/format.ts`. Copy rules in `docs/DESIGN.md` → Copy.
- Commits follow Conventional Commits (`feat(scope): …`, `fix: …`, `docs: …`), no Claude co-author/attribution lines.
- Secrets ONLY in OS keychain — never in SQLite, files, or logs.
- Position as "manage many R2 accounts", NOT "combine free accounts to bypass 10 GB" (Cloudflare ToS risk).
- All transfers stream in Rust directly disk <-> R2; no server in between.
- Download destinations are picked by the Rust command `pick_destination` (native dialog); `enqueue_download` rejects any `dest` not picked there. Don't re-add `dialog:` permissions to JS.
- Upload sources never come from JS: only paths from `pick_upload_sources` or a native window drop are stored in Rust (`Transfers::add_sources`), and the webview gets a token plus names.
- Opener is scoped to github.com, trakteer.id, developers.cloudflare.com in `capabilities/default.json`; add a URL there before linking to a new site.
- Transfer robustness (audit 2026-12): per-chunk 30 s stall timeout + cancel polling (`next_chunk`/`until_canceled`), ZIP entries resume via ranged GET + If-Match, local paths de-duplicated case-insensitively (`paths::make_unique`), Windows reserved names prefixed `_`, `.part` files random-named + `create_new`. Selection downloads are always wrapped in a folder. Keychain is read only on client-cache miss.
- List operations are R2 Class A ops — avoid aggressive auto-refresh.

## Commands
- `pnpm tauri dev` — run app · `pnpm build` — frontend build · `cd src-tauri && cargo build`
- Rust may need `. "$HOME/.cargo/env"` in older shells.
