# r2rack

An open-source desktop app for managing many Cloudflare R2 accounts with API tokens, without logging in to the Cloudflare dashboard. Built with Tauri, Rust and React; runs on macOS, Windows and Linux.

[Website](https://r2rack.jutionck.com) · [Download](https://github.com/jutionck/r2rack/releases/latest) · [Get started](https://r2rack.jutionck.com/docs) · [Demo video](https://www.youtube.com/watch?v=iSsxHKDkHco) · [MCP guide](https://r2rack.jutionck.com/mcp) · [Discussions](https://github.com/jutionck/r2rack/discussions)

> Installers are not code-signed yet, so macOS and Windows warn on first launch. See [Install](#install) for the one-time steps.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/browser-dark.png">
  <img alt="r2rack browsing a bucket, with an image preview and file details on the right" src="docs/screenshots/browser-light.png">
</picture>

<table>
  <tr>
    <td>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-dark.png">
        <img alt="Dashboard with three accounts and storage and operations per account against its free tier" src="docs/screenshots/dashboard-light.png">
      </picture>
    </td>
    <td>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/transfers-dark.png">
        <img alt="Transfer queue with a migration uploading, a paused ZIP download, a copy between accounts and a folder sync that skipped unchanged files" src="docs/screenshots/transfers-light.png">
      </picture>
    </td>
  </tr>
</table>

<a href="https://www.youtube.com/watch?v=iSsxHKDkHco"><img alt="Watch the r2rack demo on YouTube" src="https://i.ytimg.com/vi/iSsxHKDkHco/hqdefault.jpg" width="480"></a>

[Watch the demo on YouTube](https://www.youtube.com/watch?v=iSsxHKDkHco)

## Contents

- [Features](#features)
- [Install](#install)
- [Getting started](#getting-started)
- [AI assistants (MCP)](#ai-assistants-mcp)
- [Privacy and security](#privacy-and-security)
- [Development](#development)
- [Contributing and support](#contributing-and-support)
- [Disclaimer](#disclaimer) · [License](#license)

## Features

### Accounts

- Add any number of R2 accounts, each with its own color, and test the connection before saving.
- See storage per bucket and operations this month for each account, compared with that account's own free tier (needs an optional [analytics token](#analytics-token-optional)).

### Browse and preview

- Browse buckets and folders across all accounts, with filtering and paginated listings.
- Search a folder and all its subfolders by name. The folder is listed once per session, so later searches cost no extra requests.
- Sort any folder by name, size or date, and show only the files changed on a day or in a period picked on a calendar (search results too).
- Preview images, video, audio, PDFs and text files in the side panel or full window (Space or double-click, arrow keys for the next file).
- Browse with the keyboard: arrow keys move through the list, Enter opens a folder or shows a file large, Backspace goes up.
- Right-click a file or folder for its actions.

### Transfers

- Download a single file, a whole folder (kept in sync: unchanged files are skipped), or many files as one ZIP.
- Upload files or folders with the Upload button or by dragging them onto the window. Large files go up in parts, and r2rack asks before replacing objects that already exist.
- Copy or move files and folders to another folder, bucket or account. Inside one account R2 copies on its side; between accounts the data streams through your computer.
- Rename files and folders, and delete them after a confirmation that shows how many files and how much data will go.
- Edit metadata (Content-Type, Cache-Control, Content-Disposition and custom metadata) for one file or a whole selection.
- Everything runs in a background queue with progress, retries, pause, resume and cancel. The queue survives restarts: unfinished transfers come back paused and continue with the files that aren't done yet, and failed files can be retried.

### Migrate

Copy into R2 from a folder on your computer, a folder on one of your servers over SSH, another R2 bucket, or a bucket on another S3-compatible service (Amazon S3, MinIO, Wasabi, Backblaze B2 and others).

- A scan shows how many files are already there and estimates the billed requests before anything is copied.
- The migration runs in the transfer queue, so it can be paused and survives restarts.
- Afterwards r2rack lists the destination and checks that every file arrived with the same size (and the same checksum where both sides have one). Files that don't match can be retried.

### Buckets and sharing

- Create, empty and delete buckets from the Browser. Deleting asks you to type the bucket name.
- Edit a bucket's CORS rules and lifecycle rules (delete files after a number of days, clean up unfinished uploads).
- Share a download link that works for 1 hour, 1 day or 7 days.
- Upload links let someone without r2rack send you one file. The link opens a page on r2rack.jutionck.com that uploads from their browser straight into your bucket. The signed address stays after the `#`, so the website never sees it. The bucket needs a CORS rule for that page, and r2rack offers to add it.

### Your servers

Add a VPS, a NAS or any machine with SSH, using a key file, your SSH agent or a password. Servers show up next to your R2 buckets in the Browser.

- Browse folders, preview files, and download files or whole folders to your computer.
- Copy or move files into a bucket. Files going to R2 pass through your computer. A move deletes each file from the server only after its upload succeeded, then removes the folders it emptied (never a folder that still holds anything, and never a link).
- r2rack checks the server's host key (from `~/.ssh/known_hosts`, or one you confirm on the first connection) before logging in.

### And also

- Optional read-only access for AI assistants through MCP, off by default (see [AI assistants](#ai-assistants-mcp)).
- Light and dark themes.

## Install

Download the installer for your system from the [Releases page](https://github.com/jutionck/r2rack/releases). The same steps, plus token setup and troubleshooting, are on the website: [Get started](https://r2rack.jutionck.com/docs).

| System | File |
|---|---|
| macOS, Apple silicon (M1 and later) | `r2rack_<version>_aarch64.dmg` |
| macOS, Intel | `r2rack_<version>_x64.dmg` |
| Windows 10 and 11 (64-bit) | `r2rack_<version>_x64-setup.exe` or `r2rack_<version>_x64_en-US.msi` |
| Linux, Debian and Ubuntu | `r2rack_<version>_amd64.deb` |
| Linux, Fedora and openSUSE | `r2rack-<version>-1.x86_64.rpm` |
| Linux, other distributions | `r2rack_<version>_amd64.AppImage` |

### macOS

With [Homebrew](https://brew.sh):

```sh
brew trust jutionck/tap
brew install --cask jutionck/tap/r2rack
```

Then allow the first launch (step 2 below). Or install by hand:

1. Open the `.dmg` and drag r2rack to the Applications folder.
2. Open r2rack. If macOS says the app is damaged or can't be opened, run this once in Terminal:

   ```sh
   xattr -dr com.apple.quarantine /Applications/r2rack.app
   ```

   You can also go to **System Settings → Privacy & Security** and click **Open Anyway**.
3. The first time r2rack reads a saved account, macOS asks for keychain access. Choose **Always Allow**.

### Windows

1. Run the `.exe` installer (or the `.msi`).
2. If SmartScreen shows "Windows protected your PC", click **More info**, then **Run anyway**.

The installer downloads Microsoft Edge WebView2 if it isn't installed. It is already included in Windows 11 and up-to-date Windows 10.

### Linux

```sh
# Debian, Ubuntu
sudo apt install ./r2rack_<version>_amd64.deb

# Fedora, openSUSE
sudo dnf install ./r2rack-<version>-1.x86_64.rpm

# Other distributions
chmod +x r2rack_<version>_amd64.AppImage
./r2rack_<version>_amd64.AppImage
```

r2rack stores secrets through the Secret Service API, so it needs a running keyring such as GNOME Keyring or KWallet. Most desktop environments start one automatically. The AppImage also needs FUSE 2 (`libfuse2`, or `libfuse2t64` on Ubuntu 24.04).

### Updates

r2rack checks GitHub Releases for a new version once, a few seconds after it starts, and you can check again on the About page. When one is out, a strip at the top offers **Install and restart**, and **What's new** shows the release notes without leaving the app. Updates are signed, and r2rack refuses any update whose signature doesn't match the project's key. On Linux, updating a `.deb` or `.rpm` install asks for your password.

## Getting started

Open **Accounts** and add an account: a name, the account ID (shown in the Cloudflare dashboard under R2, top right), and the Access Key ID and Secret Access Key of an R2 API token. Test the connection, then save.

### API tokens

Create a token in the Cloudflare dashboard under **R2 → Manage R2 API Tokens**.

| What you want to do | Token |
|---|---|
| Browse and download | **Admin Read** |
| Everything, including uploads, bucket creation and bucket settings | **Admin Read & Write** |
| Work in specific buckets only | A bucket-scoped token. It can't list buckets, so enter the bucket names when you add the account. Give it **Object Read & Write** to upload |

- Copy and move need read access on the source and write access on the destination. R2 moves retain the source objects for manual review and deletion because the API cannot delete a specific ETag atomically.
- Rename, delete and editing metadata need write access (**Object Read & Write** or **Admin Read & Write**).

What it costs on R2:
- Deletes are free.
- Renaming an R2 object copies it to the new key. Review the copy before deleting the original.
- Editing metadata copies each file onto itself inside R2: one Class A operation per file that changes. Files that already match are skipped.

### Analytics token (optional)

The usage dashboard reads Cloudflare's GraphQL Analytics API, which R2 API tokens can't access. To see storage and operations for an account:

1. In Cloudflare, go to **My Profile → API Tokens → Create token**.
2. Choose **Start from scratch → Start with an Account policy** and pick that account.
3. Add the permission **Account Analytics → Read**.
4. Paste the token in the account's **Analytics token** field in r2rack.

r2rack checks the token with one query before saving and stores it in the keychain like the secret key. Analytics queries are not R2 operations and are not billed. Results are cached for 10 minutes. Storage figures come from Cloudflare's periodic samples, so they can lag behind recent uploads.

## AI assistants (MCP)

r2rack can act as a read-only [MCP](https://modelcontextprotocol.io) server, so Claude Code, Claude Desktop, Codex, OpenCode, Cursor, Gemini CLI, Windsurf, VS Code and other MCP clients can answer questions like "which bucket holds last month's invoices" or "how close is my work account to the free tier".

Turn it on under **About → AI assistants (MCP)** and click **Connect** next to your client. Assistants can list files, read text files, create expiring download links and check usage. They can never upload, change or delete anything, and keys stay in the keychain.

Full guide, including manual setup for every client, the `/r2rack` shortcuts, costs and troubleshooting: [docs/MCP.md](docs/MCP.md) (also at [r2rack.jutionck.com/mcp](https://r2rack.jutionck.com/mcp)).

## Privacy and security

- **No server of ours.** The app signs requests locally and talks to `https://<account_id>.r2.cloudflarestorage.com` over HTTPS, plus `https://api.cloudflare.com` for usage analytics and `github.com` for update checks. Files stream directly between your disk and R2.
- **Secrets stay in the keychain.** The Secret Access Key and the optional analytics token are stored in the operating system keychain (Keychain on macOS, Credential Manager on Windows, Secret Service on Linux). Account names and IDs are kept in a local SQLite database without the secret.
- **Servers.** Passwords and key passphrases go to the keychain too. For key files r2rack keeps only the path; the key stays where it is. The trusted host key fingerprint is stored with the server.
- **Migrations from other services.** The Secret Access Key of another S3-compatible service is kept in memory. It is written to the keychain only while a migration job needs it (so a paused job can resume after a restart) and deleted when the job is done, canceled or cleared.
- **No surprise costs.** Cloudflare bills list operations as Class A operations, so r2rack never refreshes listings in the background. Listings are cached for the session and reloaded only when you ask.

## Development

Prerequisites: [Rust](https://rustup.rs), Node.js, [pnpm](https://pnpm.io), and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```sh
pnpm install
pnpm tauri dev     # run the app
pnpm tauri build   # build installers
cd src-tauri && cargo test
```

The design system and copy rules are in [`docs/DESIGN.md`](docs/DESIGN.md); the roadmap is in [`docs/PLAN.md`](docs/PLAN.md).

### Releasing

1. Set the same version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
2. Commit, then tag and push: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. CI builds every installer, signs the update bundles and attaches them with `latest.json` to a draft release. Review it on GitHub, check that the tag is `vX.Y.Z`, and publish. Releases are not marked as pre-releases, because the updater only reads the latest full release.

Signing update bundles needs the repository secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (from `pnpm tauri signer generate`). The matching public key is in `src-tauri/tauri.conf.json`. Only tag builds create update bundles (`src-tauri/tauri.release.conf.json`), so local builds and pull requests don't need the key.

## Contributing and support

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the setup, how the code is organized and the ground rules. Questions and ideas go to [Discussions](https://github.com/jutionck/r2rack/discussions).

If r2rack is useful to you, you can support development on [Trakteer](https://trakteer.id/jutionck).

## Disclaimer

r2rack is not affiliated with Cloudflare. It is meant for people who legitimately manage several R2 accounts, such as personal, work and client accounts. Creating multiple free accounts to get around Cloudflare's free-tier limits may violate the [Cloudflare Terms of Service](https://www.cloudflare.com/terms/).

## License

[MIT](LICENSE)
