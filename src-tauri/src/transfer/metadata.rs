//! Edit the headers and custom metadata of existing objects. R2 can't change them in
//! place: each object is copied onto itself with the new headers (CopyObject with
//! MetadataDirective REPLACE, Class A), pinned to the version just read (If-Match).
//! Objects already matching the edit are left alone, so a re-run costs only HEADs.

use std::sync::Arc;

use aws_sdk_s3::Client;
use aws_sdk_s3::types::MetadataDirective;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::JobCtx;
use super::copy::{COPY_OBJECT_LIMIT, Side, copy_source, multipart_copy};
use super::download::{Fail, with_retry};
use super::headers::{MAX_METADATA_BYTES, MetaChanges, headers_from, with_headers};
use super::upload::call;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct MetaEntry {
    pub key: String,
    pub size: u64,
}

pub async fn run(
    ctx: &Arc<JobCtx>,
    client: &Client,
    bucket: &str,
    file_slots: Arc<Semaphore>,
    entries: Vec<MetaEntry>,
    changes: MetaChanges,
) {
    let changes = Arc::new(changes);
    let mut set = JoinSet::new();
    for e in entries {
        if ctx.canceled() {
            break;
        }
        let Ok(permit) = file_slots.clone().acquire_owned().await else { break };
        let (ctx, side, changes) = (ctx.clone(), Side { client: client.clone(), bucket: bucket.to_string() }, changes.clone());
        set.spawn(async move {
            let _permit = permit;
            if ctx.canceled() {
                return;
            }
            match edit(&ctx, &side, &e.key, &changes).await {
                Ok(()) => {
                    ctx.update(|j| {
                        j.files_done += 1;
                        j.bytes_done += e.size;
                    });
                    ctx.item_done(&e.key);
                }
                Err(Fail::Canceled) => {}
                Err(Fail::Retryable(m) | Fail::Fatal(m)) => ctx.fail(format!("{}: {m}", e.key)),
            }
        });
        while set.try_join_next().is_some() {}
    }
    while set.join_next().await.is_some() {}
}

async fn edit(ctx: &Arc<JobCtx>, side: &Side, key: &str, changes: &MetaChanges) -> Result<(), Fail> {
    let head = with_retry(ctx, || call(ctx, side.client.head_object().bucket(&side.bucket).key(key).send())).await?;
    let before = headers_from!(&head);
    let after = changes.apply(&before);
    if after == before {
        return Ok(());
    }
    if after.metadata_bytes() > MAX_METADATA_BYTES {
        return Err(Fail::Fatal(format!("custom metadata would be over {MAX_METADATA_BYTES} bytes")));
    }
    let size = head.content_length().unwrap_or(0).max(0) as u64;
    let etag = head.e_tag().map(str::to_string);
    if size > COPY_OBJECT_LIMIT {
        // Parts report their own progress; take the size off again so it's counted once.
        multipart_copy(ctx, side, key, side, key, size, etag, &after).await?;
        ctx.add_bytes(-(size as i64));
        return Ok(());
    }
    let source = copy_source(&side.bucket, key);
    with_retry(ctx, || {
        call(
            ctx,
            with_headers!(side.client.copy_object().bucket(&side.bucket).key(key), &after)
                .copy_source(&source)
                .set_copy_source_if_match(etag.clone())
                .metadata_directive(MetadataDirective::Replace)
                .send(),
        )
    })
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::transfer::testkit::{ctx, fake_s3};

    #[tokio::test]
    async fn rewrites_headers_and_skips_files_already_right() {
        let (client, state) = fake_s3().await;
        {
            let mut s = state.lock().unwrap();
            s.objects.insert("b/site/a.css".into(), b"body{}".to_vec());
            s.objects.insert("b/site/b.css".into(), b"p{}".to_vec());
            s.headers.insert("b/site/a.css".into(), vec![("content-type".into(), "text/plain".into()), ("x-amz-meta-owner".into(), "ana".into())]);
            s.headers.insert(
                "b/site/b.css".into(),
                vec![("content-type".into(), "text/css".into()), ("cache-control".into(), "public, max-age=3600".into())],
            );
        }
        let changes = MetaChanges {
            content_type: Some("text/css".into()),
            cache_control: Some("public, max-age=3600".into()),
            set_metadata: BTreeMap::new(),
            ..Default::default()
        }
        .validated()
        .unwrap();
        let job = ctx();
        let entries = vec![MetaEntry { key: "site/a.css".into(), size: 6 }, MetaEntry { key: "site/b.css".into(), size: 3 }];
        run(&job, &client, "b", Arc::new(Semaphore::new(4)), entries, changes).await;
        let j = job.snapshot();
        assert_eq!((j.files_done, j.files_failed, j.bytes_done), (2, 0, 9));
        let s = state.lock().unwrap();
        let a = &s.headers["b/site/a.css"];
        assert!(a.contains(&("content-type".into(), "text/css".into())));
        assert!(a.contains(&("cache-control".into(), "public, max-age=3600".into())));
        // Custom metadata the edit didn't touch stays.
        assert!(a.contains(&("x-amz-meta-owner".into(), "ana".into())));
        assert_eq!(s.objects["b/site/a.css"], b"body{}");
        // b.css already matched, so it wasn't copied.
        assert_eq!(s.copies, 1);
    }
}
