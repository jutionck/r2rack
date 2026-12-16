# Migrate to Cloudflare R2

The **Migrate** page in r2rack copies files into an R2 bucket from a folder on your computer, a folder on one of your servers over SSH, another R2 bucket (in any of your accounts), or a bucket on another S3-compatible service such as Amazon S3, MinIO, Wasabi or Backblaze B2. Before anything is copied it shows what's already there and estimates the billed requests; afterwards it checks that every file arrived.

Also on the website: [r2rack.jutionck.com/migrate-to-r2](https://r2rack.jutionck.com/migrate-to-r2).

## Before you start

- Add the R2 account you're migrating into, with a token that can write to the destination bucket (**Admin Read & Write**, or **Object Read & Write** on that bucket). See the [Get started guide](https://r2rack.jutionck.com/docs).
- To migrate from a server, add it under **Accounts → Servers** first.
- To migrate from another S3 service, have its access key, secret key and bucket name ready.

## 1. Choose the source

Open **Migrate** and pick one of four sources:

| Source | What you pick |
|---|---|
| **This computer** | A folder, or a mounted drive |
| **Server** | One of your servers, then a folder on it |
| **R2 bucket** | A whole bucket, in any account you added |
| **Other S3 service** | Endpoint (empty for Amazon S3), region, access key, secret key, bucket, and optionally one folder in it |

For a folder on this computer or a server, **Copy what's inside the folder, without the folder itself** puts its files straight into the destination instead of under a folder with the same name.

An S3 source is checked with one listing before you go on. Its secret key stays in memory, and goes into your system's keychain only while a migration needs it; r2rack deletes it when that migration is done, canceled or cleared.

## 2. Choose the destination

Pick the account, the bucket and optionally a folder in it. You can create a new folder in the picker.

## 3. Check and start

Click **Scan**. r2rack goes through the source and lists the destination once. Nothing is copied yet. The scan shows:

- **Files**: how many the source has, and how much data,
- **Already there**: how many have the same name at the destination,
- **Estimated requests**: the R2 operations the migration will take.

By default files that are already there are skipped, and the estimate counts only the rest. You can choose to replace them instead, and the estimate updates. Then start it.

## While it runs

A migration is one job in **Transfers**. You can pause and resume it, and if r2rack or the computer restarts, it comes back paused and continues with the files that aren't done yet. Large files go up in parts, and every upload request carries a checksum that R2 verifies.

How the data travels depends on the source:

- **From another bucket in the same R2 account**, R2 copies on its side, so the data doesn't pass through your computer.
- **From another R2 account, a server or another S3 service**, the data streams through your computer. Your connection sets the speed.

A migration only copies. The source stays as it was.

## The check afterwards

When the copying is done, r2rack lists the destination once and compares every file with the source: the same size, and the same checksum where both sides have one. A file that doesn't match counts as failed, and **Retry failed** copies it again. The report on the Migrate page shows how many files were copied, skipped (already there) and failed, and how many were checked at the destination.

## What it costs

R2 bills the destination account, against that account's own free tier:

- Each file copied into R2 is one Class A operation, or a few more for a large file sent in parts.
- Listing the destination for the scan and the check is one Class A operation per 1,000 files.
- Reading from R2 (an R2 source) is one Class B operation per file. R2 doesn't charge for data going out.

Another S3 service bills its own requests and data transfer out. Check its pricing before moving a lot of data.

## Very large S3 migrations

From 100 GB or 1 million files, the Migrate page points to Cloudflare's [Super Slurper](https://developers.cloudflare.com/r2/data-migration/super-slurper/), which copies from S3 to R2 inside Cloudflare's network, without your computer in the middle. r2rack still works for those sizes, but a migration of that size takes as long as your connection needs.

## Next steps

- Get files back out: [download a whole bucket or folder](https://r2rack.jutionck.com/download-r2-bucket).
- Compare r2rack with other tools: [r2rack, rclone and Cyberduck](https://r2rack.jutionck.com/compare).
