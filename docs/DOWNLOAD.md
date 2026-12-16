# Download a whole R2 bucket or folder

The Cloudflare dashboard downloads one file at a time. r2rack downloads a whole bucket, a folder or any selection in one go: as a folder on your computer that keeps the same structure, or as one ZIP file.

Also on the website: [r2rack.jutionck.com/download-r2-bucket](https://r2rack.jutionck.com/download-r2-bucket).

## Before you start

You need r2rack and an R2 account added to it. The [Get started guide](https://r2rack.jutionck.com/docs) takes about five minutes. For downloads, an R2 API token with **Admin Read** is enough, or **Object Read** on the buckets you want.

## Download a whole bucket

1. Open **Browser** and click the bucket in the tree on the left.
2. With nothing checked, click **Download bucket** in the toolbar.
3. Choose **To folder…** or **As ZIP…**, then pick where it goes.

The download runs in **Transfers**, so you can keep working. Inside a folder the same button reads **Download folder** and downloads only that folder and everything below it.

## Download a selection

Check the files and folders you want, then click **Download N items** (for example **Download 3 items**). You can also right-click a folder, or several checked items, and choose **Download to folder…** or **Download as ZIP…**. Right-click a single file for **Download…**. A selection is always saved inside one new folder, so it never mixes with files already in the place you picked.

## Folder or ZIP

| What | To folder | As ZIP |
|---|---|---|
| Result | The same folders and files on your disk | One `.zip` file |
| Running it again | Skips files that are already there and unchanged | Builds the whole ZIP again |
| Best for | Backups you update, large buckets, working with the files | Sending or archiving a set of files |

A folder download compares each file with the one on your disk and skips it when they match, so running the same download later only fetches what's new or changed. ZIP files are written as they download, without compression (most bucket content, such as images, video and archives, is already compressed), and work above 4 GB.

## Large buckets and interruptions

- **Pause and resume.** Pause a download in Transfers and resume it later. If you quit r2rack or the computer restarts, the download comes back paused. A folder download continues with the files that aren't done yet; a ZIP starts over.
- **Dropped connections.** Each file is retried up to three times. A file is written under a temporary name first and only gets its real name when it's complete, so a cut-off download never leaves a half file that looks finished.
- **Speed.** r2rack downloads several files at once. Your own connection is usually the limit.

## What it costs

R2 doesn't charge for data going out. A download costs R2 operations, on that account's own bill and free tier:

- **Listing** the bucket or folder: one Class A operation per 1,000 files.
- **Each file** read: one Class B operation.

A bucket with 10,000 files is about 10 Class A and 10,000 Class B operations. r2rack never lists anything by itself in the background; it lists only when you open a folder, refresh or start a download.

## File names on your computer

Object keys can hold characters that your computer doesn't allow in file names. r2rack makes them safe: `..` in a key can't climb out of the folder you picked, characters Windows refuses are replaced, names Windows reserves (such as `CON`) get a `_` in front, and two keys that differ only in upper and lower case get separate files on systems that ignore case.

## Next steps

- Copy the files somewhere else instead: [migrate to R2](https://r2rack.jutionck.com/migrate-to-r2) from another bucket, a server or another S3 service.
- Compare r2rack with other tools: [r2rack, rclone and Cyberduck](https://r2rack.jutionck.com/compare).
