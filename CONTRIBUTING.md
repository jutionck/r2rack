# Contributing to r2rack

Thanks for your interest. Bug reports, ideas and pull requests are all welcome, and you don't need to be a Rust expert to help.

## Ways to help

- **Report a bug** with the [bug report form](https://github.com/jutionck/r2rack/issues/new?template=bug_report.yml). Include your OS, the r2rack version (About page) and the steps to reproduce.
- **Suggest a feature** with the [feature request form](https://github.com/jutionck/r2rack/issues/new?template=feature_request.yml), or start a thread in [Discussions](https://github.com/jutionck/r2rack/discussions) if it's still an idea.
- **Pick up an issue.** Issues labeled [`good first issue`](https://github.com/jutionck/r2rack/labels/good%20first%20issue) are small and self-contained. Comment on the issue before you start so two people don't work on the same thing.
- **Improve the docs**, including typos and unclear install steps.

Never paste an R2 Secret Access Key or API token in an issue, a log or a screenshot.

## Development setup

Prerequisites: [Rust](https://rustup.rs) (stable), Node.js (LTS), [pnpm](https://pnpm.io), and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```sh
pnpm install
pnpm tauri dev        # run the app with hot reload
pnpm typecheck        # TypeScript
cd src-tauri
cargo test            # Rust tests (the keychain test is ignored by default)
cargo clippy --all-targets
```

You need at least one Cloudflare R2 account to try the app. The free tier is enough. Use a test bucket, not production data, while you develop.

## How the code is organized

```
src/                    React + TypeScript UI
  pages/                Dashboard, Browser, Transfers, Accounts, About
  components/           ui.tsx holds the shared primitives (Button, Notice, ProgressBar, ...)
  lib/api.ts            typed wrappers for every Rust command
  lib/transfers.ts      transfer queue store, fed by "transfer-update" events
src-tauri/src/          Rust backend
  accounts.rs           account CRUD; metadata in SQLite, secrets in the OS keychain
  r2_client.rs          S3 client per account, error messages
  browse.rs, objects.rs listing, metadata, previews
  transfer/             queue, download (folder/ZIP), upload, copy/move, safe local paths
  transfer/testkit.rs   in-memory fake S3 used by the transfer tests
  usage.rs              Cloudflare GraphQL Analytics (usage dashboard)
docs/PLAN.md            architecture and roadmap
docs/DESIGN.md          design system, components and copy rules
```

## Ground rules

These keep r2rack safe and cheap to run. Pull requests that break them will be asked to change.

- **Secrets only in the OS keychain.** Never write a secret or token to SQLite, a file or a log, and never put one in an error message.
- **Transfers stay in Rust.** Files stream directly between disk and R2. Local paths are only ever picked by a native dialog or a window drop in Rust; the webview gets a token, never a path it can choose.
- **Be careful with Class A operations.** R2 bills List calls, so don't add background refreshes or polling of listings.
- **UI follows [`docs/DESIGN.md`](docs/DESIGN.md):** semantic color tokens, the type scale, and the copy rules (sentence case, no trailing periods in labels, numbers in en-US format via `src/lib/format.ts`).
- **Everything in the project is in English:** UI text, error messages, docs and commit messages.
- **Keep docs current.** If you change behavior or add a feature, update `README.md` and, where it applies, `docs/PLAN.md` and `docs/DESIGN.md` in the same pull request.

## Pull requests

1. Fork the repo and create a branch from `main`.
2. Keep each pull request to one change. Small ones get reviewed faster.
3. Add or update tests for Rust changes where you can. The fake S3 in `transfer/testkit.rs` covers ranges, `If-Match`, multipart and dropped connections.
4. Make sure `pnpm typecheck`, `cargo test` and `cargo clippy --all-targets` pass. CI builds on macOS, Windows and Linux.
5. For UI changes, add a screenshot (light and dark if you can) to the pull request.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org): `feat(browser): ...`, `fix(upload): ...`, `docs: ...`, `ci: ...`.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
