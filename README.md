# r2rack

An open-source desktop app for managing many Cloudflare R2 accounts with API tokens, without logging in to the Cloudflare dashboard. Built with Tauri, Rust and React; runs on macOS, Windows and Linux.

> **Status: early development.** Browsing and downloading work. Upload, cross-account copy and the storage dashboard are planned. There are no signed release builds yet, so expect warnings from macOS Gatekeeper and Windows SmartScreen if you build or download one.

## Features

Available now:

- Add any number of R2 accounts, each with its own color, and test the connection before saving
- Browse buckets and folders across all accounts, with filtering and paginated listings
- Preview images, video, audio, PDFs and text files
- Download a single file, a whole folder (kept in sync: unchanged files are skipped), or many files as one ZIP
- A background transfer queue with progress, retries, resume for ZIP entries, and cancel
- Light and dark themes

Planned:

- Upload with drag and drop (multipart for large files)
- Copy and move between buckets and accounts
- Storage usage per account

## How your credentials are handled

- The Secret Access Key is stored in the operating system keychain (Keychain on macOS, Credential Manager on Windows, Secret Service on Linux). Account names and IDs are kept in a local SQLite database without the secret.
- r2rack has no server. The app signs requests locally and talks to `https://<account_id>.r2.cloudflarestorage.com` over HTTPS; files stream directly between your disk and R2.
- List operations are billed by Cloudflare as Class A operations, so r2rack never refreshes listings in the background. Listings are cached for the session and reloaded only when you ask.

## API tokens

Create a token in the Cloudflare dashboard under **R2 → Manage R2 API Tokens**.

- **Admin Read** (or Admin Read & Write) lets r2rack list every bucket in the account.
- A token scoped to specific buckets can't list buckets. Enter the bucket names manually when you add the account.

## Development

Prerequisites: [Rust](https://rustup.rs), Node.js, [pnpm](https://pnpm.io), and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```sh
pnpm install
pnpm tauri dev     # run the app
pnpm tauri build   # build installers
cd src-tauri && cargo test
```

The design system and copy rules are in [`docs/DESIGN.md`](docs/DESIGN.md); the roadmap is in [`docs/PLAN.md`](docs/PLAN.md).

## Contributing

Issues and pull requests are welcome. Commit messages follow [Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `docs:`, ...).

## Support

If r2rack is useful to you, you can support development on [Trakteer](https://trakteer.id/jutionck).

## Disclaimer

r2rack is not affiliated with Cloudflare. It is meant for people who legitimately manage several R2 accounts, such as personal, work and client accounts. Creating multiple free accounts to get around Cloudflare's free-tier limits may violate the [Cloudflare Terms of Service](https://www.cloudflare.com/terms/).

## License

[MIT](LICENSE)
