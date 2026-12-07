# r2rack

Open-source desktop app to manage **multiple Cloudflare R2 accounts** from one place — no dashboard login needed.

- One dashboard for all accounts and buckets
- Bulk download folders/buckets (to a folder or as ZIP)
- Upload, and copy/move between buckets and accounts
- Storage usage per account vs. the free tier

Credentials (R2 API tokens) are stored in your OS keychain and never leave your machine. All transfers go directly between your computer and Cloudflare.

> **Status:** early development (milestone 1 — scaffold).

## Disclaimer

r2rack is not affiliated with Cloudflare. It is meant for people who legitimately manage several R2 accounts (e.g. personal + work + clients). Creating multiple free accounts to circumvent Cloudflare's free-tier limits may violate the [Cloudflare Terms of Service](https://www.cloudflare.com/terms/) — please don't.

## Development

Prerequisites: [Rust](https://rustup.rs), Node.js, pnpm, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```sh
pnpm install
pnpm tauri dev     # run the app
pnpm tauri build   # build installers
```

## License

MIT
