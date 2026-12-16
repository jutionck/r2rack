# r2rack, rclone and Cyberduck for Cloudflare R2

rclone, Cyberduck and r2rack can all read and write Cloudflare R2 with an R2 API token. They're built for different jobs: rclone for scripts and servers across many storage services, Cyberduck as a general file browser for many protocols, and r2rack as a desktop app for people who manage several R2 accounts. This page helps you pick, and many people use more than one.

Also on the website: [r2rack.jutionck.com/compare](https://r2rack.jutionck.com/compare).

## Short answer

- **Pick rclone** to sync or copy on a schedule, on a server or in CI, to mount a bucket as a drive, or to work with dozens of storage services from one tool.
- **Pick Cyberduck** for one familiar file browser across FTP, SFTP, WebDAV, S3, R2 and other services, on macOS or Windows.
- **Pick r2rack** to see and work across several R2 accounts in one window, with R2's costs and per-account free tier in view, on macOS, Windows or Linux.

## At a glance

| What | rclone | Cyberduck | r2rack |
|---|---|---|---|
| Made for | Many storage services, scripts and servers | Many protocols and storage services | Cloudflare R2 |
| How you use it | Command line, plus a web GUI (`rclone gui`) | Desktop app, plus a command-line tool (`duck`) | Desktop app |
| Systems | macOS, Windows, Linux and more | macOS and Windows (the CLI also on Linux) | macOS, Windows, Linux |
| Several R2 accounts | One remote per account in its config | One bookmark per account | All accounts in one tree |
| Mount a bucket as a drive | Yes | With Mountain Duck, a separate app | No |
| Scheduled sync | Yes, with your system's scheduler | Not built in | No |
| Usage per account against the R2 free tier | Not built in | Not built in | Yes, with an analytics token |
| Estimate billed R2 requests before copying | Not built in (a dry run lists the files) | Not built in | Yes, on the Migrate page |
| Open source | Yes (MIT) | Yes (GPL-3.0) | Yes (MIT) |

## Where r2rack is different

r2rack does fewer things than rclone or Cyberduck, and only for R2. In return:

- **Several accounts at once.** Every R2 account you add shows in one tree, each with its own token and color, and you can copy or move between them.
- **Costs in view.** Listing is a billed Class A operation on R2, so r2rack never lists in the background. The Migrate page estimates the requests before anything is copied, and the Dashboard shows each account's storage and operations against its own free tier.
- **R2 bucket settings.** Create, empty and delete buckets, and edit CORS and lifecycle rules, without the Cloudflare dashboard.
- **Upload links.** Let someone without an account upload one file into your bucket from their browser.
- **Your servers next to your buckets.** Browse a VPS over SSH and copy or move its files into R2.
- **AI assistants.** An optional, read-only MCP server lets Claude, Codex, Cursor and others answer questions about your buckets.

## Where rclone or Cyberduck is the better fit

- **Automation.** r2rack has no command line and no scheduler. For nightly backups or CI jobs, use rclone.
- **Other services.** r2rack works with R2 only (plus servers over SSH and other S3 services as a migration source). For Google Drive, Dropbox, Azure or FTP, use rclone or Cyberduck.
- **Mounting.** To open a bucket in Finder or Explorer as a drive, use `rclone mount` or Mountain Duck.

## Using them together

All three use standard R2 API tokens, so you can use the same bucket from each. A common setup is rclone on a server for scheduled backups into R2, and r2rack on your computer to look through those backups, check usage and download what you need.

## Next steps

- [Get started with r2rack](https://r2rack.jutionck.com/docs)
- [Download a whole bucket or folder](https://r2rack.jutionck.com/download-r2-bucket)
- [Migrate to R2](https://r2rack.jutionck.com/migrate-to-r2)
