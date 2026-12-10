//! Search a folder and everything below it by name. The first search lists the folder
//! recursively (one Class A operation per 1,000 objects) into an in-memory index kept
//! for the session; later searches in it cost nothing. A pass stops after `PASS_LIMIT`
//! objects and can be continued.

use std::collections::HashMap;
use std::sync::Mutex;

use aws_sdk_s3::Client;
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::accounts::account_client;
use crate::browse::ObjectEntry;
use crate::error::{AppError, AppResult};
use crate::r2_client::classify;

/// Objects listed per pass before asking to continue.
const PASS_LIMIT: usize = 100_000;
/// Matches returned; the count says how many there are in total.
const MAX_MATCHES: usize = 1_000;

struct Indexed {
    key: String,
    size: i64,
    last_modified: Option<i64>,
}

#[derive(Default)]
struct Index {
    objects: Vec<Indexed>,
    /// Where listing stopped; None once the folder is fully listed.
    next: Option<String>,
    complete: bool,
    built_at: i64,
}

/// Indexes keyed by account, bucket and folder.
#[derive(Default)]
pub struct SearchIndexes(Mutex<HashMap<(String, String, String), Index>>);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    /// Name is the path below the searched folder.
    pub matches: Vec<ObjectEntry>,
    pub match_count: usize,
    /// Objects in the index (searched).
    pub scanned: usize,
    /// The whole folder is indexed; otherwise `more` continues listing.
    pub complete: bool,
    /// List requests this call made (Class A).
    pub list_calls: u32,
    pub indexed_at: i64,
}

async fn list_pass(client: &Client, bucket: &str, prefix: &str, index: &mut Index) -> AppResult<u32> {
    let mut calls = 0;
    let mut token = index.next.take();
    let stop_at = index.objects.len() + PASS_LIMIT;
    loop {
        let page = client
            .list_objects_v2()
            .bucket(bucket)
            .prefix(prefix)
            .set_continuation_token(token.take())
            .send()
            .await
            .map_err(|e| AppError::Other(classify(&e).message))?;
        calls += 1;
        for o in page.contents() {
            if let Some(k) = o.key().filter(|k| !k.ends_with('/')) {
                index.objects.push(Indexed {
                    key: k.to_string(),
                    size: o.size().unwrap_or(0),
                    last_modified: o.last_modified().map(|d| d.secs() * 1000),
                });
            }
        }
        match page.next_continuation_token() {
            Some(t) if page.is_truncated() == Some(true) => {
                if index.objects.len() >= stop_at {
                    index.next = Some(t.to_string());
                    return Ok(calls);
                }
                token = Some(t.to_string());
            }
            _ => {
                index.complete = true;
                return Ok(calls);
            }
        }
    }
}

fn find(index: &Index, prefix: &str, query: &str) -> (Vec<ObjectEntry>, usize) {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    let mut count = 0;
    let mut out = Vec::new();
    for o in &index.objects {
        let rel = &o.key[prefix.len().min(o.key.len())..];
        let lower = rel.to_lowercase();
        // Every word must appear somewhere in the path below the folder.
        if words.iter().all(|w| lower.contains(w.as_str())) {
            count += 1;
            if out.len() < MAX_MATCHES {
                out.push(ObjectEntry {
                    key: o.key.clone(),
                    name: rel.to_string(),
                    size: o.size,
                    last_modified: o.last_modified,
                    etag: None,
                });
            }
        }
    }
    (out, count)
}

/// Search `prefix` and below for `query`. `more` lists the next pass of a partial index;
/// `refresh` rebuilds it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn search_objects(
    app: AppHandle,
    indexes: State<'_, SearchIndexes>,
    id: String,
    bucket: String,
    prefix: String,
    query: String,
    more: bool,
    refresh: bool,
) -> AppResult<SearchResult> {
    if query.trim().is_empty() {
        return Err(AppError::Invalid("Type something to search for".into()));
    }
    let key = (id.clone(), bucket.clone(), prefix.clone());
    let mut index = {
        let mut all = indexes.0.lock().unwrap();
        match all.remove(&key) {
            Some(i) if !refresh => i,
            _ => Index::default(),
        }
    };
    let mut calls = 0;
    if index.built_at == 0 || (more && !index.complete) {
        let (_, client) = account_client(app, id).await?;
        let result = list_pass(&client, &bucket, &prefix, &mut index).await;
        match result {
            Ok(c) => calls = c,
            // Keep what was listed before the error only if it was a continuation.
            Err(e) if index.built_at == 0 => return Err(e),
            Err(e) => {
                indexes.0.lock().unwrap().insert(key, index);
                return Err(e);
            }
        }
        if index.built_at == 0 {
            index.built_at = crate::transfer::now_ms();
        }
    }
    let (matches, match_count) = find(&index, &prefix, &query);
    let result = SearchResult {
        matches,
        match_count,
        scanned: index.objects.len(),
        complete: index.complete,
        list_calls: calls,
        indexed_at: index.built_at,
    };
    indexes.0.lock().unwrap().insert(key, index);
    Ok(result)
}

/// Something was written to the bucket; its indexes are stale.
#[tauri::command]
pub fn forget_search(indexes: State<'_, SearchIndexes>, id: String, bucket: String) {
    indexes.0.lock().unwrap().retain(|(a, b, _), _| !(a == &id && b == &bucket));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transfer::testkit::fake_s3;

    #[tokio::test]
    async fn indexes_and_matches_words_in_paths() {
        let (client, st) = fake_s3().await;
        {
            let mut s = st.lock().unwrap();
            for k in ["docs/2026/Invoice-March.pdf", "docs/2026/photos/beach.jpg", "docs/readme.txt", "docs/empty/", "other/invoice.pdf"] {
                s.objects.insert(format!("b/{k}"), vec![1, 2, 3]);
            }
        }
        let mut index = Index::default();
        let calls = list_pass(&client, "b", "docs/", &mut index).await.unwrap();
        assert_eq!(calls, 1);
        assert!(index.complete);
        assert_eq!(index.objects.len(), 3, "folder markers are skipped");

        let (m, n) = find(&index, "docs/", "invoice");
        assert_eq!(n, 1);
        assert_eq!(m[0].name, "2026/Invoice-March.pdf");
        let (_, n) = find(&index, "docs/", "2026 JPG");
        assert_eq!(n, 1);
        let (_, n) = find(&index, "docs/", "docs");
        assert_eq!(n, 0, "the searched folder's own path doesn't match");
    }
}
