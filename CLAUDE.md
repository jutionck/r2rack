# r2desk

Open-source Tauri v2 desktop app (React + TS + Tailwind v4 frontend, Rust backend) to manage **multiple Cloudflare R2 accounts** via API tokens — no dashboard login.

Full plan & architecture: `docs/PLAN.md` (8 milestones).

## Status
- [x] Milestone 1 — scaffold (Tauri v2, React, Tailwind, sidebar layout w/ placeholder pages Dashboard/Browser/Transfers), CI build matrix (`.github/workflows/build.yml`), README + MIT license.
- [x] Milestone 2 — account management. Rust: `accounts.rs` (CRUD + commands `list/create/update/delete_account`, `test_connection` for unsaved form, `test_account` for saved), `db.rs` (rusqlite bundled, `user_version` migrations, DB at app_data_dir/r2desk.db), `secrets.rs` (keyring v4, service `dev.r2desk.app`, user = account uuid), `r2_client.rs` (S3 client factory + per-account cache + error classification). Test = ListBuckets; on AccessDenied falls back to ListObjectsV2 on manually entered buckets (bucket-scoped tokens). Frontend: `/accounts` page + `AccountForm` modal, Dashboard shows account cards. `cargo test` (keychain test is `#[ignore]`, run with `--include-ignored`).
- [x] Milestone 3 — Browser. Rust `browse.rs`: `list_buckets` (falls back to manual bucket names on AccessDenied), `list_objects` (delimiter `/`, 1000/page, continuation token). Frontend: account→bucket tree, breadcrumb, client-side filter, virtualized list (`@tanstack/react-virtual`), manual "load more" + refresh only. Listings cached in memory per session (`src/lib/browseCache.ts`) to save Class A ops; `forgetAccount` on edit/delete.
- [ ] 4 Bulk download (folder/ZIP) · 5 Upload · 6 Cross-account copy · 7 Quota dashboard · 8 Release

## Rules
- User communicates in Indonesian; UI copy currently Indonesian.
- Secrets ONLY in OS keychain — never in SQLite, files, or logs.
- Position as "manage many R2 accounts", NOT "combine free accounts to bypass 10 GB" (Cloudflare ToS risk).
- All transfers stream in Rust directly disk <-> R2; no server in between.
- List operations are R2 Class A ops — avoid aggressive auto-refresh.

## Commands
- `pnpm tauri dev` — run app · `pnpm build` — frontend build · `cd src-tauri && cargo build`
- Rust may need `. "$HOME/.cargo/env"` in older shells.
