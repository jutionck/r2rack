//! Listing buckets and objects. Every call here is an R2 Class A operation,
//! so the frontend only triggers them on explicit navigation / refresh.

use aws_sdk_s3::primitives::DateTime;
use serde::Serialize;
use tauri::AppHandle;

use aws_sdk_s3::Client;

use crate::accounts::{Account, account_client};
use crate::error::{AppError, AppResult};
use crate::r2_client::classify;

/// Max keys per page (S3/R2 hard limit is 1000).
const PAGE_SIZE: i32 = 1000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BucketInfo {
    pub name: String,
    /// Epoch millis; `None` for manually entered buckets.
    pub created: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BucketList {
    pub buckets: Vec<BucketInfo>,
    /// "all" = from ListBuckets, "manual" = token is bucket-scoped, showing saved names.
    pub source: &'static str,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    /// Full prefix including trailing '/'.
    pub prefix: String,
    /// Display name (last path segment, no slash).
    pub name: String,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ObjectEntry {
    pub key: String,
    pub name: String,
    pub size: i64,
    pub last_modified: Option<i64>,
    pub etag: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectPage {
    pub folders: Vec<FolderEntry>,
    pub objects: Vec<ObjectEntry>,
    /// Pass back as `continuationToken` to load the next page.
    pub next_token: Option<String>,
}

fn millis(dt: &DateTime) -> i64 {
    dt.secs() * 1000 + i64::from(dt.subsec_nanos() / 1_000_000)
}

fn folder_entry(parent: &str, prefix: String) -> FolderEntry {
    let name = prefix[parent.len().min(prefix.len())..]
        .trim_end_matches('/')
        .to_string();
    FolderEntry { prefix, name }
}

/// Raw object from a listing: (key, size, last_modified, etag).
type RawObject = (String, i64, Option<i64>, Option<String>);

fn shape(parent: &str, prefixes: Vec<String>, objects: Vec<RawObject>) -> (Vec<FolderEntry>, Vec<ObjectEntry>) {
    let folders = prefixes
        .into_iter()
        .filter(|p| p.len() > parent.len())
        .map(|p| folder_entry(parent, p))
        .collect();
    let objects = objects
        .into_iter()
        // Skip the zero-byte "folder marker" object whose key equals the prefix itself.
        .filter(|(k, ..)| k != parent && k.len() > parent.len())
        .map(|(key, size, last_modified, etag)| ObjectEntry {
            name: key[parent.len()..].to_string(),
            key,
            size,
            last_modified,
            etag: etag.map(|e| e.trim_matches('"').to_string()),
        })
        .collect();
    (folders, objects)
}

#[tauri::command]
pub async fn list_buckets(app: AppHandle, id: String) -> AppResult<BucketList> {
    let (acc, client) = account_client(app, id).await?;
    buckets(&acc, &client).await
}

/// ListBuckets, falling back to the manually entered names for bucket-scoped tokens.
pub async fn buckets(acc: &Account, client: &Client) -> AppResult<BucketList> {
    match client.list_buckets().send().await {
        Ok(out) => {
            let mut buckets: Vec<BucketInfo> = out
                .buckets()
                .iter()
                .filter_map(|b| {
                    Some(BucketInfo {
                        name: b.name()?.to_string(),
                        created: b.creation_date().map(millis),
                    })
                })
                .collect();
            // Include manually entered names the listing didn't return (shouldn't happen, but harmless).
            for m in &acc.buckets {
                if !buckets.iter().any(|b| &b.name == m) {
                    buckets.push(BucketInfo { name: m.clone(), created: None });
                }
            }
            buckets.sort_by(|a, b| a.name.cmp(&b.name));
            Ok(BucketList { buckets, source: "all" })
        }
        Err(e) => {
            let f = classify(&e);
            if f.is_access_denied() && !acc.buckets.is_empty() {
                let buckets = acc
                    .buckets
                    .iter()
                    .map(|name| BucketInfo { name: name.clone(), created: None })
                    .collect();
                return Ok(BucketList { buckets, source: "manual" });
            }
            if f.is_access_denied() {
                return Err(AppError::Other(
                    "This token can't list buckets. Edit the account and enter the bucket names manually."
                        .into(),
                ));
            }
            Err(AppError::Other(f.message))
        }
    }
}

#[tauri::command]
pub async fn list_objects(
    app: AppHandle,
    id: String,
    bucket: String,
    prefix: String,
    continuation_token: Option<String>,
) -> AppResult<ObjectPage> {
    let (_, client) = account_client(app, id).await?;
    objects(&client, &bucket, &prefix, continuation_token, PAGE_SIZE).await
}

/// One ListObjectsV2 page with delimiter "/" (one Class A operation).
pub async fn objects(
    client: &Client,
    bucket: &str,
    prefix: &str,
    continuation_token: Option<String>,
    max_keys: i32,
) -> AppResult<ObjectPage> {
    let out = client
        .list_objects_v2()
        .bucket(bucket)
        .prefix(prefix)
        .delimiter("/")
        .max_keys(max_keys)
        .set_continuation_token(continuation_token)
        .send()
        .await
        .map_err(|e| AppError::Other(classify(&e).message))?;

    let prefixes = out
        .common_prefixes()
        .iter()
        .filter_map(|p| p.prefix().map(str::to_string))
        .collect();
    let objects = out
        .contents()
        .iter()
        .filter_map(|o| {
            Some((
                o.key()?.to_string(),
                o.size().unwrap_or(0),
                o.last_modified().map(millis),
                o.e_tag().map(str::to_string),
            ))
        })
        .collect();
    let (folders, objects) = shape(prefix, prefixes, objects);

    Ok(ObjectPage {
        folders,
        objects,
        next_token: if out.is_truncated() == Some(true) {
            out.next_continuation_token().map(str::to_string)
        } else {
            None
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shape_strips_parent_and_marker() {
        let (folders, objects) = shape(
            "photos/",
            vec!["photos/2024/".into(), "photos/raw/".into()],
            vec![
                ("photos/".into(), 0, None, None),
                ("photos/a.jpg".into(), 10, Some(1), Some("\"abc\"".into())),
            ],
        );
        assert_eq!(
            folders,
            vec![
                FolderEntry { prefix: "photos/2024/".into(), name: "2024".into() },
                FolderEntry { prefix: "photos/raw/".into(), name: "raw".into() },
            ]
        );
        assert_eq!(objects.len(), 1);
        assert_eq!(objects[0].name, "a.jpg");
        assert_eq!(objects[0].etag.as_deref(), Some("abc"));
    }

    #[test]
    fn shape_root() {
        let (folders, objects) = shape("", vec!["docs/".into()], vec![("readme.md".into(), 5, None, None)]);
        assert_eq!(folders[0].name, "docs");
        assert_eq!(objects[0].name, "readme.md");
    }
}
