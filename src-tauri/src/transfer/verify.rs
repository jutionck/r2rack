//! After a migration, check the destination: every copied file must be there with the
//! same size, and the same MD5 ETag where both sides have one (single-part objects).
//! One listing of the target folder (a Class A operation per 1,000 keys), no downloads.
//! Every request already carried Content-MD5, so R2 checked each body on arrival.

use std::collections::HashMap;

use aws_sdk_s3::Client;

use super::JobCtx;
use super::download::Fail;
use super::upload::call;

/// One file that should now be at the destination.
pub struct Expect {
    pub key: String,
    pub size: u64,
    pub etag: Option<String>,
    /// The key the journal recorded as done (upload key, copy source key).
    pub done_key: String,
}

pub struct Mismatch {
    pub expect: Expect,
    pub reason: String,
}

/// Plain MD5 ETag without quotes, or None for multipart ("…-N") ETags.
fn md5_etag(e: &str) -> Option<String> {
    let e = e.trim_matches('"').to_ascii_lowercase();
    (!e.contains('-') && !e.is_empty()).then_some(e)
}

/// Files under `prefix` that are missing or differ.
pub async fn run(ctx: &JobCtx, client: &Client, bucket: &str, prefix: &str, expects: Vec<Expect>) -> Result<Vec<Mismatch>, Fail> {
    let mut found: HashMap<String, (u64, Option<String>)> = HashMap::new();
    let mut token: Option<String> = None;
    loop {
        let page = call(
            ctx,
            client
                .list_objects_v2()
                .bucket(bucket)
                .prefix(prefix)
                .set_continuation_token(token.take())
                .send(),
        )
        .await?;
        for o in page.contents() {
            if let Some(k) = o.key() {
                found.insert(k.to_string(), (o.size().unwrap_or(0).max(0) as u64, o.e_tag().and_then(md5_etag)));
            }
        }
        match page.next_continuation_token() {
            Some(t) if page.is_truncated() == Some(true) => token = Some(t.to_string()),
            _ => break,
        }
    }

    let mut out = Vec::new();
    for e in expects {
        let reason = match found.get(&e.key) {
            None => Some("missing at the destination".to_string()),
            Some((size, _)) if *size != e.size => Some(format!("size differs ({size} bytes, expected {})", e.size)),
            Some((_, Some(have))) => match e.etag.as_deref().and_then(md5_etag) {
                Some(want) if *have != want => Some("content differs (MD5)".to_string()),
                _ => None,
            },
            _ => None,
        };
        if let Some(reason) = reason {
            out.push(Mismatch { expect: e, reason });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transfer::testkit::{ctx, etag, fake_s3};

    #[test]
    fn etags() {
        assert_eq!(md5_etag("\"ABCdef\"").as_deref(), Some("abcdef"));
        assert_eq!(md5_etag("\"abc-3\""), None);
        assert_eq!(md5_etag("\"\""), None);
    }

    #[tokio::test]
    async fn finds_missing_and_different() {
        let (client, st) = fake_s3().await;
        {
            let mut s = st.lock().unwrap();
            s.objects.insert("b/dst/ok.txt".into(), b"hello".to_vec());
            s.objects.insert("b/dst/short.txt".into(), b"hi".to_vec());
            s.objects.insert("b/dst/changed.txt".into(), b"world".to_vec());
        }
        let exp = |key: &str, size, etag: Option<&str>| Expect {
            key: format!("dst/{key}"),
            size,
            etag: etag.map(str::to_string),
            done_key: key.into(),
        };
        let hello = etag(b"hello");
        let expects = vec![
            exp("ok.txt", 5, Some(&hello)),
            exp("short.txt", 5, None),
            exp("changed.txt", 5, Some(&hello)),
            exp("gone.txt", 1, None),
        ];
        let bad = run(&ctx(), &client, "b", "dst/", expects).await.ok().unwrap();
        let mut keys: Vec<_> = bad.iter().map(|m| (m.expect.done_key.as_str(), m.reason.as_str())).collect();
        keys.sort();
        assert_eq!(
            keys,
            vec![
                ("changed.txt", "content differs (MD5)"),
                ("gone.txt", "missing at the destination"),
                ("short.txt", "size differs (2 bytes, expected 5)"),
            ]
        );
    }
}
