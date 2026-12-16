# Get started with r2rack

Install the app, add your first R2 account and pick the right API token. It takes about five minutes, and you don't need to log in to the Cloudflare dashboard again afterwards.

Also on the website: [r2rack.jutionck.com/docs](https://r2rack.jutionck.com/docs).

## 1. Install

Download the installer for your system from the [Releases page](https://github.com/jutionck/r2rack/releases/latest).

| System | File |
|---|---|
| macOS, Apple silicon (M1 and later) | `r2rack_<version>_aarch64.dmg` |
| macOS, Intel | `r2rack_<version>_x64.dmg` |
| Windows 10 and 11 (64-bit) | `r2rack_<version>_x64-setup.exe` or the `.msi` |
| Linux, Debian and Ubuntu | `r2rack_<version>_amd64.deb` |
| Linux, Fedora and openSUSE | `r2rack-<version>-1.x86_64.rpm` |
| Linux, other distributions | `r2rack_<version>_amd64.AppImage` |

The installers are not code-signed, so macOS and Windows warn the first time you open r2rack. The steps below get past that once.

### macOS

With [Homebrew](https://brew.sh):

```sh
brew trust jutionck/tap
brew install --cask jutionck/tap/r2rack
```

Or open the `.dmg` and drag r2rack to the Applications folder.

If macOS says the app is damaged or can't be opened, run this once in Terminal:

```sh
xattr -dr com.apple.quarantine /Applications/r2rack.app
```

You can also go to **System Settings → Privacy & Security** and click **Open Anyway**.

The first time r2rack reads a saved account, macOS asks for keychain access. Choose **Always Allow**, or it asks again on every launch.

### Windows

Run the `.exe` installer (or the `.msi`). If SmartScreen shows "Windows protected your PC", click **More info**, then **Run anyway**.

The installer downloads Microsoft Edge WebView2 if it's missing. Windows 11 and up-to-date Windows 10 already have it.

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

r2rack keeps secrets in a keyring through the Secret Service API, such as GNOME Keyring or KWallet. Most desktops start one for you. The AppImage also needs FUSE 2 (`libfuse2`, or `libfuse2t64` on Ubuntu 24.04).

### Updates

r2rack checks for a new version a few seconds after it starts. When one is out, a strip at the top offers **Install and restart**. You can also check on the **About** page. Updates are signed, and r2rack refuses one whose signature doesn't match.

## 2. Create an R2 API token

r2rack talks to R2 with an R2 API token, the same kind any S3 tool uses. In the Cloudflare dashboard, go to **R2 → Manage R2 API Tokens → Create API token**, and choose the permission for what you want to do:

| What you want to do | Permission |
|---|---|
| Browse and download | **Admin Read** |
| Everything, including uploads, new buckets and bucket settings | **Admin Read & Write** |
| Work in some buckets only | **Object Read** or **Object Read & Write**, applied to those buckets |

After you create it, Cloudflare shows the **Access Key ID** and the **Secret Access Key** once. Keep the page open until you've added the account in r2rack.

- Copy and move need read access on the source and write access on the destination. R2 moves retain the source objects for manual review and deletion.
- Rename, delete and editing metadata need write access.
- A token limited to some buckets can't list buckets. Enter their names when you add the account (next step).

## 3. Add the account

In r2rack, open **Accounts** and click **Add account**:

| Field | What to enter |
|---|---|
| Name | Anything that tells your accounts apart, such as "Personal" or "Client: Northwind" |
| Account ID | 32 characters, shown in the Cloudflare dashboard on the R2 overview page, top right |
| Access Key ID and Secret Access Key | From the token you just created |
| Buckets (optional) | Only for a token limited to some buckets: their names, separated by commas |

Click **Test connection**, then **Save**. The account shows up on the Dashboard and in the Browser. Repeat for every account you manage; each one keeps its own token.

The Secret Access Key goes to your system's keychain (Keychain on macOS, Credential Manager on Windows, Secret Service on Linux). It is never written to a file or a database.

## 4. See usage (optional)

The Dashboard can show each account's storage and operations against its own free tier. Cloudflare serves those numbers through its Analytics API, which R2 API tokens can't read, so this needs a second token:

1. In Cloudflare, go to **My Profile → API Tokens → Create token**.
2. Choose **Start from scratch → Start with an Account policy** and pick that account.
3. Add the permission **Account Analytics → Read**.
4. Create the token and paste it into the account's **Analytics token** field in r2rack.

r2rack checks the token with one query before saving it, and keeps it in the keychain. Analytics queries are not R2 operations and cost nothing. The numbers refresh at most every 10 minutes, and storage comes from Cloudflare's periodic samples, so it can lag behind recent uploads.

## 5. Add a server (optional)

r2rack can also open a VPS, a NAS or any machine you reach over SSH, and copy or move its files into R2. Open **Accounts**, scroll to **Servers** and click **Add server**:

- **Host**, **Port** and **User name** as you'd give them to `ssh`.
- **Log in with**: a **Key file** (r2rack keeps only its path; the key stays where it is), your **SSH agent** (ssh-agent, 1Password, Secretive, or Pageant on Windows), or a **Password**. A password or key passphrase goes to the keychain.
- **Start folder (optional)**: the folder the Browser opens first.

Click **Test connection**. If the server is in your `~/.ssh/known_hosts`, r2rack uses that. Otherwise it shows the server's fingerprint: compare it with the output of `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server, then click **Trust**. If a trusted key ever changes, r2rack stops and asks again.

## What things cost

r2rack has no server and no subscription. Your only costs are R2's own prices, on each account's own bill and free tier:

- Listing a folder is a billed Class A operation, so r2rack never refreshes listings by itself. It reloads only when you click refresh.
- Uploads and copies are Class A operations, and downloads and previews are Class B.
- Deletes are free.
- Renaming an R2 object copies it to the new key. Review the copy before deleting the original.
- Editing metadata copies each changed file onto itself: one Class A operation per file. Files that already match are skipped.
- The Migrate page shows the estimated requests before anything is copied.

## Troubleshooting

**macOS says r2rack is damaged.** It isn't; it's the warning for apps that aren't code-signed. Run the `xattr` command from [Install](#1-install).

**macOS asks for keychain access on every launch.** Choose **Always Allow** instead of **Allow** the next time.

**The connection test says access is denied.** Check the Account ID and both keys. If the token is limited to some buckets, enter their names in **Buckets (optional)**.

**Uploads fail but browsing works.** The token is read-only. Create one with write access and edit the account.

**Usage shows no numbers.** The account needs an analytics token (see [See usage](#4-see-usage-optional)).

**On Linux, saving an account fails.** No keyring is running. Install and start GNOME Keyring or KWallet, then try again.

## Next steps

- Watch a walk through the app: [demo video on YouTube](https://www.youtube.com/watch?v=iSsxHKDkHco).
- Let Claude, Codex, Cursor and other AI assistants read your accounts: the [MCP guide](https://r2rack.jutionck.com/mcp).
- Download a whole bucket or folder at once: [download guide](https://r2rack.jutionck.com/download-r2-bucket).
- Move your data into R2 from S3, another account, a folder or a server: [migration guide](https://r2rack.jutionck.com/migrate-to-r2).
- See how r2rack compares with rclone and Cyberduck: [comparison](https://r2rack.jutionck.com/compare).
- Ask a question in [Discussions](https://github.com/jutionck/r2rack/discussions), or [report a bug](https://github.com/jutionck/r2rack/issues/new/choose).
