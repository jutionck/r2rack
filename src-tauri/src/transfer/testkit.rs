//! Test helpers: a minimal in-memory S3 endpoint and a job context.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use aws_sdk_s3::Client;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::upload::md5_b64;
use super::{Job, JobCtx, Mode, Status};

#[derive(Default)]
pub struct FakeS3 {
    /// "bucket/key" → body.
    pub objects: HashMap<String, Vec<u8>>,
    pub uploads: HashMap<String, BTreeMap<i32, Vec<u8>>>,
    pub bad_md5: usize,
    /// Keys whose first GET sends only half the body, then drops the connection.
    pub cut_once: Vec<String>,
    pub ranged_gets: usize,
    /// "bucket/key" → stored headers (content-type, cache-control, x-amz-meta-*, ...), lowercase names.
    pub headers: HashMap<String, Vec<(String, String)>>,
    /// Headers given when a multipart upload was created, applied on completion.
    pub pending: HashMap<String, Vec<(String, String)>>,
    /// CopyObject calls answered.
    pub copies: usize,
}

const STORED: [&str; 5] = ["content-type", "cache-control", "content-disposition", "content-encoding", "content-language"];

/// The headers of a request that R2 would store with the object.
fn stored(headers: &HashMap<String, String>) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> =
        headers.iter().filter(|(k, _)| STORED.contains(&k.as_str()) || k.starts_with("x-amz-meta-")).map(|(k, v)| (k.clone(), v.clone())).collect();
    out.sort();
    out
}

/// Response header lines for an object; Content-Type defaults to image/jpeg.
fn render(h: &[(String, String)]) -> String {
    let mut out: String = h.iter().map(|(k, v)| format!("{k}: {v}\r\n")).collect();
    if !h.iter().any(|(k, _)| k == "content-type") {
        out.push_str("Content-Type: image/jpeg\r\n");
    }
    out
}

pub fn etag(body: &[u8]) -> String {
    format!("\"{}\"", md5_b64(body).chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>())
}

fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            out.push(u8::from_str_radix(&s[i + 1..i + 3], 16).unwrap());
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap()
}

/// S3 subset: ListObjectsV2 (one page), Head, Get (Range, If-Match), Put (Content-MD5 checked),
/// CopyObject (If-Match, metadata directive), Delete,
/// multipart create/part/complete/abort. Path-style URLs.
pub async fn fake_s3() -> (Client, Arc<Mutex<FakeS3>>) {
    let state = Arc::new(Mutex::new(FakeS3::default()));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let st = state.clone();
    tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            let st = st.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                loop {
                    let head_end = loop {
                        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break i + 4;
                        }
                        let mut chunk = [0u8; 65536];
                        let n = sock.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                    };
                    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
                    let mut lines = head.lines();
                    let mut first = lines.next().unwrap().split(' ');
                    let (method, target) = (first.next().unwrap().to_string(), first.next().unwrap().to_string());
                    let headers: HashMap<String, String> = lines
                        .filter_map(|l| l.split_once(':'))
                        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
                        .collect();
                    let len: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
                    while buf.len() < head_end + len {
                        let mut chunk = [0u8; 65536];
                        let n = sock.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                    }
                    let body: Vec<u8> = buf[head_end..head_end + len].to_vec();
                    buf.drain(..head_end + len);

                    let (path, query) = target.split_once('?').unwrap_or((target.as_str(), ""));
                    let path = decode(path.trim_start_matches('/'));
                    let key = path.split_once('/').map(|(_, k)| k.to_string()).unwrap_or_default();
                    let q: HashMap<&str, &str> =
                        query.split('&').filter_map(|p| p.split_once('=').or(Some((p, "")))).collect();

                    // HEAD answers with the object's length but no body.
                    let mut head_len: Option<usize> = None;
                    // (status, extra headers, body, cut after this many body bytes)
                    let (status, extra, out, cut): (&str, String, Vec<u8>, Option<usize>) = {
                        let mut s = st.lock().unwrap();
                        let md5_ok = headers.get("content-md5").map(|m| *m == md5_b64(&body));
                        match (method.as_str(), q.get("uploadId"), q.contains_key("uploads")) {
                            ("PUT", None, false) | ("POST", Some(_), false)
                                if s.objects.contains_key(&path) && ["if-none-match", "cf-copy-destination-if-none-match"]
                                    .iter().any(|name| headers.get(*name).is_some_and(|value| value == "*")) => {
                                ("412 Precondition Failed", String::new(), b"<Error><Code>PreconditionFailed</Code></Error>".to_vec(), None)
                            }
                            ("GET", None, _) if q.contains_key("list-type") => {
                                // ListObjectsV2 without delimiter, one page.
                                let bucket = path.trim_end_matches('/');
                                let prefix = decode(q.get("prefix").copied().unwrap_or(""));
                                let max: usize = q.get("max-keys").and_then(|m| m.parse().ok()).unwrap_or(1000);
                                let full = format!("{bucket}/{prefix}");
                                let mut keys: Vec<(&String, &Vec<u8>)> =
                                    s.objects.iter().filter(|(k, _)| k.starts_with(&full)).collect();
                                keys.sort();
                                keys.truncate(max);
                                let mut xml = format!(
                                    "<ListBucketResult><Name>{bucket}</Name><KeyCount>{}</KeyCount><IsTruncated>false</IsTruncated>",
                                    keys.len()
                                );
                                for (k, v) in keys {
                                    let tag = etag(v).replace('"', "&quot;");
                                    xml.push_str(&format!(
                                        "<Contents><Key>{}</Key><Size>{}</Size><ETag>{tag}</ETag></Contents>",
                                        &k[bucket.len() + 1..],
                                        v.len()
                                    ));
                                }
                                xml.push_str("</ListBucketResult>");
                                ("200 OK", "Content-Type: application/xml\r\n".to_string(), xml.into_bytes(), None)
                            }
                            ("HEAD", None, _) => match s.objects.get(&path).cloned() {
                                None => ("404 Not Found", String::new(), Vec::new(), None),
                                Some(obj) => {
                                    head_len = Some(obj.len());
                                    let h = s.headers.get(&path).cloned().unwrap_or_default();
                                    ("200 OK", format!("ETag: {}\r\n{}", etag(&obj), render(&h)), Vec::new(), None)
                                }
                            },
                            ("GET", None, _) => match s.objects.get(&path).cloned() {
                                None => ("404 Not Found", String::new(), b"<Error><Code>NoSuchKey</Code></Error>".to_vec(), None),
                                Some(obj) if headers.get("if-match").is_some_and(|m| *m != etag(&obj)) => {
                                    ("412 Precondition Failed", String::new(), b"<Error><Code>PreconditionFailed</Code></Error>".to_vec(), None)
                                }
                                Some(obj) => {
                                    let from = headers
                                        .get("range")
                                        .and_then(|r| r.strip_prefix("bytes="))
                                        .and_then(|r| r.trim_end_matches('-').parse::<usize>().ok());
                                    let cut = match s.cut_once.iter().position(|k| *k == path) {
                                        Some(i) => {
                                            s.cut_once.remove(i);
                                            Some(obj.len() / 2)
                                        }
                                        None => None,
                                    };
                                    let tag = etag(&obj);
                                    let h = render(&s.headers.get(&path).cloned().unwrap_or_default());
                                    match from {
                                        Some(f) => {
                                            s.ranged_gets += 1;
                                            let extra = format!("ETag: {tag}\r\nContent-Range: bytes {f}-{}/{}\r\n{h}", obj.len() - 1, obj.len());
                                            ("206 Partial Content", extra, obj[f..].to_vec(), cut)
                                        }
                                        None => ("200 OK", format!("ETag: {tag}\r\n{h}"), obj, cut),
                                    }
                                }
                            },
                            ("PUT", None, _) if headers.contains_key("x-amz-copy-source") => {
                                let src = decode(&headers["x-amz-copy-source"]);
                                match s.objects.get(&src).cloned() {
                                    Some(obj) if headers.get("x-amz-copy-source-if-match").is_some_and(|m| *m != etag(&obj)) => {
                                        ("412 Precondition Failed", String::new(), b"<Error><Code>PreconditionFailed</Code></Error>".to_vec(), None)
                                    }
                                    Some(obj) => {
                                        let tag = etag(&obj);
                                        s.copies += 1;
                                        let h = if headers.get("x-amz-metadata-directive").is_some_and(|d| d == "REPLACE") {
                                            stored(&headers)
                                        } else {
                                            s.headers.get(&src).cloned().unwrap_or_default()
                                        };
                                        s.headers.insert(path.clone(), h);
                                        s.objects.insert(path, obj);
                                        ("200 OK", String::new(), format!("<CopyObjectResult><ETag>{tag}</ETag></CopyObjectResult>").into_bytes(), None)
                                    }
                                    None => ("404 Not Found", String::new(), b"<Error><Code>NoSuchKey</Code></Error>".to_vec(), None),
                                }
                            }
                            ("PUT", Some(id), _) if headers.contains_key("x-amz-copy-source") => {
                                // UploadPartCopy with a byte range.
                                let src = decode(&headers["x-amz-copy-source"]);
                                let n: i32 = q["partNumber"].parse().unwrap();
                                let obj = s.objects.get(&src).cloned().unwrap_or_default();
                                let (a, b) = headers["x-amz-copy-source-range"].trim_start_matches("bytes=").split_once('-').unwrap();
                                let (a, b): (usize, usize) = (a.parse().unwrap(), b.parse().unwrap());
                                s.uploads.get_mut(*id).unwrap().insert(n, obj[a..=b].to_vec());
                                ("200 OK", String::new(), format!("<CopyPartResult><ETag>\"p{n}\"</ETag></CopyPartResult>").into_bytes(), None)
                            }
                            ("PUT", _, _) if md5_ok != Some(true) => {
                                s.bad_md5 += 1;
                                ("400 Bad Request", String::new(), b"<Error><Code>BadDigest</Code></Error>".to_vec(), None)
                            }
                            ("PUT", None, _) => {
                                let tag = etag(&body);
                                s.headers.insert(path.clone(), stored(&headers));
                                s.objects.insert(path, body);
                                ("200 OK", format!("ETag: {tag}\r\n"), Vec::new(), None)
                            }
                            ("POST", None, true) => {
                                let id = format!("up{}", s.uploads.len() + 1);
                                s.uploads.insert(id.clone(), BTreeMap::new());
                                s.pending.insert(id.clone(), stored(&headers));
                                let x = format!("<InitiateMultipartUploadResult><Bucket>b</Bucket><Key>{key}</Key><UploadId>{id}</UploadId></InitiateMultipartUploadResult>");
                                ("200 OK", String::new(), x.into_bytes(), None)
                            }
                            ("PUT", Some(id), _) => {
                                let n: i32 = q["partNumber"].parse().unwrap();
                                s.uploads.get_mut(*id).unwrap().insert(n, body);
                                ("200 OK", format!("ETag: \"p{n}\"\r\n"), Vec::new(), None)
                            }
                            ("POST", Some(id), _) => {
                                let parts = s.uploads.remove(*id).unwrap();
                                let h = s.pending.remove(*id).unwrap_or_default();
                                s.headers.insert(path.clone(), h);
                                s.objects.insert(path, parts.into_values().flatten().collect());
                                let x = format!("<CompleteMultipartUploadResult><Key>{key}</Key><ETag>\"m\"</ETag></CompleteMultipartUploadResult>");
                                ("200 OK", String::new(), x.into_bytes(), None)
                            }
                            ("DELETE", Some(id), _) => {
                                s.uploads.remove(*id);
                                ("204 No Content", String::new(), Vec::new(), None)
                            }
                            ("DELETE", None, _) => {
                                s.objects.remove(&path);
                                ("204 No Content", String::new(), Vec::new(), None)
                            }
                            _ => ("400 Bad Request", String::new(), Vec::new(), None),
                        }
                    };
                    let head = format!("HTTP/1.1 {status}\r\n{extra}Content-Length: {}\r\n\r\n", head_len.unwrap_or(out.len()));
                    if sock.write_all(head.as_bytes()).await.is_err() {
                        return;
                    }
                    let send = cut.unwrap_or(out.len());
                    if sock.write_all(&out[..send]).await.is_err() || cut.is_some() {
                        return; // drop the connection mid-body
                    }
                }
            });
        }
    });
    let conf = aws_sdk_s3::Config::builder()
        .behavior_version(aws_sdk_s3::config::BehaviorVersion::latest())
        .region(aws_sdk_s3::config::Region::new("auto"))
        .endpoint_url(url)
        .credentials_provider(aws_credential_types::Credentials::new("k", "s", None, None, "t"))
        .force_path_style(true)
        .request_checksum_calculation(aws_sdk_s3::config::RequestChecksumCalculation::WhenRequired)
        .build();
    (Client::from_conf(conf), state)
}

pub fn ctx() -> Arc<JobCtx> {
    let job = Job {
        id: "t".into(),
        mode: Mode::Zip,
        label: String::new(),
        account_id: String::new(),
        account_name: String::new(),
        bucket: "b".into(),
        dest: String::new(),
        status: Status::Running,
        files_total: 0,
        files_done: 0,
        files_skipped: 0,
        files_failed: 0,
        bytes_total: 0,
        bytes_done: 0,
        bytes_skipped: 0,
        error: None,
        failures: Vec::new(),
        created_at: 0,
        finished_at: None,
        target: None,
        resumable: false,
        verify: false,
        verified: None,
        replace_existing: false,
        originals_retained: false,
    };
    Arc::new(JobCtx {
        id: "t".into(),
        job: Mutex::new(job),
        cancel: AtomicBool::new(false),
        paused: AtomicBool::new(false),
        dirty: AtomicBool::new(false),
        unsaved: AtomicBool::new(false),
        resume_lock: Default::default(),
        journal: None,
    })
}
