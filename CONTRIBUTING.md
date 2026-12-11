# Contributing to r2rack

Thanks for your interest. Bug reports, ideas, docs fixes and pull requests are all welcome, and you don't need to be a Rust expert to help.

- [Ways to help](#ways-to-help)
- [Set up the project](#set-up-the-project)
- [Find your way around the code](#find-your-way-around-the-code)
- [Ground rules](#ground-rules)
- [Open a pull request](#open-a-pull-request)
- [Docs and the website](#docs-and-the-website)
- [Getting help](#getting-help)

> **Never share secrets.** Don't paste an R2 Secret Access Key, an API token, a server password or a private key in an issue, a log, a screenshot or a pull request. Blur account IDs and bucket names in screenshots if they're private.

## Ways to help

| You want to | Do this |
|---|---|
| Report a bug | Use the [bug report form](https://github.com/jutionck/r2rack/issues/new?template=bug_report.yml). Include your OS, the r2rack version (shown on the About page) and the steps to reproduce |
| Suggest a feature | Use the [feature request form](https://github.com/jutionck/r2rack/issues/new?template=feature_request.yml), or start a thread in [Discussions](https://github.com/jutionck/r2rack/discussions) if it's still an idea |
| Write code | Pick an issue. Ones labeled [`good first issue`](https://github.com/jutionck/r2rack/labels/good%20first%20issue) are small and self-contained. Comment on the issue before you start so two people don't work on the same thing |
| Improve the docs | Fix typos, unclear install steps or anything that confused you. Small docs fixes don't need an issue first |

For a larger change (a new feature, a new dependency, a change to how transfers work), open an issue or a discussion first, so we can agree on the approach before you spend time on it.

## Set up the project

### 1. Install the prerequisites

- [Rust](https://rustup.rs) (stable)
- Node.js (LTS) and [pnpm](https://pnpm.io)
- The [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS

### 2. Run the app

```sh
pnpm install
pnpm tauri dev        # opens the app with hot reload
```

You need at least one Cloudflare R2 account to try it. The free tier is enough. Use a test bucket, not production data, while you develop.

### 3. Run the checks

These are the same checks a pull request needs to pass:

```sh
pnpm typecheck                # TypeScript
cd src-tauri
cargo test                    # Rust tests
cargo clippy --all-targets    # Rust lints
```

Most transfer tests run against an in-memory fake S3 (`src-tauri/src/transfer/testkit.rs`), so they need no account and no network.

A few tests are marked `#[ignore]` because they need something real: the OS keychain, an MCP client config, or an SSH server. You only need them when you change that area:

- **Keychain:** `cargo test -- --ignored secrets`
- **SSH servers:** start an `sshd` on `127.0.0.1:2222` for your user and set `R2RACK_SSH_TEST` to a folder holding `host_key.pub`, `client_key`, `client_key_pw` (passphrase `secret-pass`) and a `data/` folder. Then run `cargo test -- --ignored server`. See the comment above `test_dir` in `src-tauri/src/servers.rs`.

## Find your way around the code

```
src/                        React + TypeScript UI
  pages/                    Dashboard, Browser, Transfers, Migrate, Accounts, About
  components/               ui.tsx holds the shared primitives (Button, Notice, Select, ...)
  lib/api.ts                typed wrappers for every Rust command
  lib/transfers.ts          transfer queue store, fed by "transfer-update" events
  lib/format.ts             sizes, counts and dates in en-US format
src-tauri/src/              Rust backend
  accounts.rs, secrets.rs   accounts in SQLite, secrets in the OS keychain
  db.rs                     SQLite and its migrations
  r2_client.rs              S3 client per account, error messages
  browse.rs, search.rs      listings and recursive search
  objects.rs                file info, previews, share links
  buckets.rs                create and delete buckets
  bucket_settings.rs        CORS, lifecycle rules, upload links
  servers.rs                SSH/SFTP servers
  s3_source.rs              other S3-compatible services as a Migrate source
  usage.rs                  Cloudflare GraphQL Analytics (usage dashboard)
  mcp.rs, mcp_clients.rs    read-only MCP server and one-click client setup
  transfer/                 the queue: download, upload, copy/move, delete, metadata,
                            server transfers, checks after a migration
  transfer/journal.rs       saves jobs so the queue survives restarts
  transfer/testkit.rs       in-memory fake S3 used by the tests
docs/                       PLAN.md (architecture, roadmap), DESIGN.md (UI and copy), MCP.md
site/                       the website (static HTML, no build step)
```

## Ground rules

These keep r2rack safe and cheap to run. Pull requests that break them will be asked to change.

**Security**
- **Secrets only in the OS keychain.** Never write a secret, token or password to SQLite, a file or a log, and never put one in an error message.
- **Paths are picked in Rust.** Local files to upload and download destinations come only from a native dialog or a window drop handled in Rust. The webview gets a token, never a path it can choose.
- **No server in between.** Files stream directly between the computer and R2 (or a server over SFTP). Don't add a backend or a third-party service to the data path.
- **MCP stays read-only.** No MCP tool may upload, change or delete anything, write the database, or return a key or token.

**Cost**
- **Be careful with Class A operations.** R2 bills List calls, so don't add background refreshes or polling of listings. Reload only when the user asks.

**UI and copy**
- **Follow [`docs/DESIGN.md`](docs/DESIGN.md):** semantic color tokens, the type scale and the copy rules (sentence case, no trailing periods in labels, no exclamation marks).
- **Numbers in en-US format** through `src/lib/format.ts` (`2.2 GB`, `1,240 files`).
- **Everything in English:** UI text, error messages, docs and commit messages.

**Positioning**
- r2rack is for managing many R2 accounts you legitimately have (personal, work, clients). Don't describe or build it as a way to combine free accounts to get around Cloudflare's limits.

## Open a pull request

1. Fork the repo and create a branch from `main`.
2. Make one change per pull request. Small ones get reviewed faster.
3. Add or update tests for Rust changes where you can. The fake S3 covers ranges, `If-Match`, multipart uploads, server-side copies and dropped connections.
4. Update the docs in the same pull request if you change behavior: `README.md`, and where it applies `docs/PLAN.md`, `docs/DESIGN.md` or `docs/MCP.md`.
5. Run the [checks](#3-run-the-checks).
6. Open the pull request and fill in the template. For UI changes, attach screenshots (light and dark if you can).

CI builds the app on macOS, Windows and Linux for every pull request that touches code.

### Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org): a type, an optional scope, and a short summary in the imperative.

```
feat(browser): sort by date modified
fix(upload): retry a part after a dropped connection
docs: clarify the Linux keyring step
ci: skip the app build for docs-only changes
```

Common types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `ci`, `chore`.

## Docs and the website

- The website's docs pages are generated from Markdown: `docs/GUIDE.md` (Get started, at `/docs`) and `docs/MCP.md` (MCP guide, at `/mcp`). Edit the Markdown, run `pnpm site:docs`, and commit the Markdown and the generated `site/*.html` together.
- The rest of `site/` is plain HTML and CSS with no build step. Open `site/index.html` in a browser to check a change.

## Getting help

Stuck on setup or not sure where something belongs? Ask in [Discussions](https://github.com/jutionck/r2rack/discussions), or comment on the issue you're working on.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
