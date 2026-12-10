//! Create and delete buckets through R2's S3 API (needs an Admin Read & Write token).
//! Emptying a bucket is a normal delete job (`transfer::plan_empty_bucket`), which can
//! delete the bucket itself once every object is gone.

use aws_sdk_s3::Client;
use aws_sdk_s3::error::ProvideErrorMetadata;
use tauri::AppHandle;

use crate::accounts::account_client;
use crate::error::{AppError, AppResult};
use crate::r2_client::classify;

/// R2 bucket names: 3 to 63 lowercase letters, digits and hyphens, starting and
/// ending with a letter or digit.
pub fn check_name(name: &str) -> AppResult<()> {
    let ok_chars = name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    let ok_ends = name.starts_with(|c: char| c.is_ascii_alphanumeric()) && name.ends_with(|c: char| c.is_ascii_alphanumeric());
    if !(3..=63).contains(&name.len()) {
        return Err(AppError::Invalid("A bucket name has 3 to 63 characters".into()));
    }
    if !ok_chars {
        return Err(AppError::Invalid("Use only lowercase letters, numbers and hyphens".into()));
    }
    if !ok_ends {
        return Err(AppError::Invalid("A bucket name starts and ends with a letter or number".into()));
    }
    Ok(())
}

fn denied(action: &str) -> AppError {
    AppError::Invalid(format!(
        "This token can't {action} buckets. Edit the account and use an Admin Read & Write token"
    ))
}

#[tauri::command]
pub async fn create_bucket(app: AppHandle, id: String, name: String) -> AppResult<()> {
    let name = name.trim().to_string();
    check_name(&name)?;
    let (_, client) = account_client(app, id).await?;
    match client.create_bucket().bucket(&name).send().await {
        Ok(_) => Ok(()),
        Err(e) => match e.code() {
            Some("BucketAlreadyExists" | "BucketAlreadyOwnedByYou") => {
                Err(AppError::Invalid(format!("A bucket named {name} already exists")))
            }
            _ if classify(&e).is_access_denied() => Err(denied("create")),
            _ => Err(AppError::Other(classify(&e).message)),
        },
    }
}

/// Delete an empty bucket. Unfinished multipart uploads are aborted first, since
/// they also keep a bucket from being deleted.
pub async fn delete_empty(client: &Client, bucket: &str) -> AppResult<()> {
    let uploads = client.list_multipart_uploads().bucket(bucket).send().await;
    if let Ok(out) = uploads {
        for u in out.uploads() {
            if let (Some(key), Some(upload_id)) = (u.key(), u.upload_id()) {
                let _ = client.abort_multipart_upload().bucket(bucket).key(key).upload_id(upload_id).send().await;
            }
        }
    }
    match client.delete_bucket().bucket(bucket).send().await {
        Ok(_) => Ok(()),
        Err(e) => match e.code() {
            Some("BucketNotEmpty") => Err(AppError::Invalid(format!(
                "{bucket} isn't empty. Something was added while it was being emptied; empty it again"
            ))),
            Some("NoSuchBucket") => Ok(()),
            _ if classify(&e).is_access_denied() => Err(denied("delete")),
            _ => Err(AppError::Other(classify(&e).message)),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bucket_names() {
        for ok in ["abc", "photos-2026", "a1b", &"a".repeat(63)] {
            assert!(check_name(ok).is_ok(), "{ok}");
        }
        for bad in ["ab", "Photos", "my_bucket", "-abc", "abc-", "a.b.c", &"a".repeat(64), "bücket"] {
            assert!(check_name(bad).is_err(), "{bad}");
        }
    }
}
