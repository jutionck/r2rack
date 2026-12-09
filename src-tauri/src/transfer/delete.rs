//! Delete objects and folders. DeleteObject is free on R2, so each key gets its own
//! request (no batch call whose billing class is unclear), several at a time.

use std::sync::Arc;

use aws_sdk_s3::Client;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::JobCtx;
use super::download::{Fail, with_retry};
use super::upload::call;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DelEntry {
    pub key: String,
    pub size: u64,
}

pub async fn run(ctx: &Arc<JobCtx>, client: &Client, bucket: &str, file_slots: Arc<Semaphore>, entries: Vec<DelEntry>) {
    let mut set = JoinSet::new();
    for e in entries {
        if ctx.canceled() {
            break;
        }
        let Ok(permit) = file_slots.clone().acquire_owned().await else { break };
        let (ctx, client, bucket) = (ctx.clone(), client.clone(), bucket.to_string());
        set.spawn(async move {
            let _permit = permit;
            if ctx.canceled() {
                return;
            }
            let done = with_retry(&ctx, || call(&ctx, client.delete_object().bucket(&bucket).key(&e.key).send())).await;
            match done {
                Ok(_) => {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transfer::testkit::{ctx, fake_s3};

    #[tokio::test]
    async fn deletes_every_key() {
        let (client, state) = fake_s3().await;
        {
            let mut s = state.lock().unwrap();
            s.objects.insert("b/f/a.txt".into(), b"aaa".to_vec());
            s.objects.insert("b/f/".into(), Vec::new());
            s.objects.insert("b/keep.txt".into(), b"k".to_vec());
        }
        let job = ctx();
        let entries = vec![
            DelEntry { key: "f/a.txt".into(), size: 3 },
            DelEntry { key: "f/".into(), size: 0 },
        ];
        run(&job, &client, "b", Arc::new(Semaphore::new(4)), entries).await;
        let j = job.snapshot();
        assert_eq!((j.files_done, j.files_failed, j.bytes_done), (2, 0, 3));
        let s = state.lock().unwrap();
        assert!(!s.objects.contains_key("b/f/a.txt"));
        assert!(!s.objects.contains_key("b/f/"));
        assert!(s.objects.contains_key("b/keep.txt"));
    }
}
