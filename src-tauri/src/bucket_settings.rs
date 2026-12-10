//! A bucket's CORS rules and lifecycle rules, through R2's S3 API.
//!
//! Lifecycle rules r2rack can edit: a folder (prefix), on/off, delete files after N days,
//! abort unfinished uploads after N days. A rule with anything else (a date, a storage
//! class transition, tags, size filters) is shown as `locked` and saved back unchanged.

use aws_sdk_s3::Client;
use aws_sdk_s3::error::ProvideErrorMetadata;
use aws_sdk_s3::types::{
    AbortIncompleteMultipartUpload, BucketLifecycleConfiguration, CorsConfiguration, CorsRule as SdkCors,
    ExpirationStatus, LifecycleExpiration, LifecycleRule as SdkRule, LifecycleRuleFilter,
};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::accounts::account_client;
use crate::error::{AppError, AppResult};
use crate::r2_client::classify;

const METHODS: [&str; 5] = ["GET", "PUT", "POST", "DELETE", "HEAD"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CorsRule {
    pub allowed_origins: Vec<String>,
    pub allowed_methods: Vec<String>,
    #[serde(default)]
    pub allowed_headers: Vec<String>,
    #[serde(default)]
    pub expose_headers: Vec<String>,
    pub max_age_seconds: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleRule {
    pub id: String,
    /// Folder the rule applies to; empty means the whole bucket.
    pub prefix: String,
    pub enabled: bool,
    pub expire_days: Option<i32>,
    pub abort_upload_days: Option<i32>,
    /// Has parts r2rack doesn't edit; saved back exactly as it was.
    #[serde(default)]
    pub locked: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BucketSettings {
    pub cors: Vec<CorsRule>,
    pub lifecycle: Vec<LifecycleRule>,
}

fn fail<E, R>(e: &aws_sdk_s3::error::SdkError<E, R>, what: &str) -> AppError
where
    E: ProvideErrorMetadata + std::error::Error + 'static,
    R: std::fmt::Debug,
{
    let f = classify(e);
    if f.is_access_denied() {
        AppError::Invalid(format!(
            "This token can't {what}. Edit the account and use an Admin Read & Write token"
        ))
    } else {
        AppError::Other(f.message)
    }
}

fn from_sdk_cors(r: &SdkCors) -> CorsRule {
    CorsRule {
        allowed_origins: r.allowed_origins().to_vec(),
        allowed_methods: r.allowed_methods().to_vec(),
        allowed_headers: r.allowed_headers().to_vec(),
        expose_headers: r.expose_headers().to_vec(),
        max_age_seconds: r.max_age_seconds(),
    }
}

fn rule_prefix(r: &SdkRule) -> Option<String> {
    match r.filter() {
        Some(f) if f.tag().is_some() || f.and().is_some() || f.object_size_greater_than().is_some() || f.object_size_less_than().is_some() => None,
        Some(f) => Some(f.prefix().unwrap_or_default().to_string()),
        #[allow(deprecated)]
        None => Some(r.prefix().unwrap_or_default().to_string()),
    }
}

fn from_sdk_rule(r: &SdkRule, i: usize) -> LifecycleRule {
    let exp = r.expiration();
    let prefix = rule_prefix(r);
    let locked = prefix.is_none()
        || exp.is_some_and(|e| e.date().is_some() || e.expired_object_delete_marker().is_some())
        || !r.transitions().is_empty()
        || !r.noncurrent_version_transitions().is_empty()
        || r.noncurrent_version_expiration().is_some();
    LifecycleRule {
        id: r.id().map_or_else(|| format!("rule-{}", i + 1), str::to_string),
        prefix: prefix.unwrap_or_default(),
        enabled: *r.status() == ExpirationStatus::Enabled,
        expire_days: exp.and_then(|e| e.days()),
        abort_upload_days: r.abort_incomplete_multipart_upload().and_then(|a| a.days_after_initiation()),
        locked,
    }
}

async fn read_lifecycle(client: &Client, bucket: &str) -> AppResult<Vec<SdkRule>> {
    match client.get_bucket_lifecycle_configuration().bucket(bucket).send().await {
        Ok(out) => Ok(out.rules().to_vec()),
        Err(e) if e.code() == Some("NoSuchLifecycleConfiguration") => Ok(Vec::new()),
        Err(e) => Err(fail(&e, "read bucket settings")),
    }
}

#[tauri::command]
pub async fn get_bucket_settings(app: AppHandle, id: String, bucket: String) -> AppResult<BucketSettings> {
    let (_, client) = account_client(app, id).await?;
    let cors = match client.get_bucket_cors().bucket(&bucket).send().await {
        Ok(out) => out.cors_rules().iter().map(from_sdk_cors).collect(),
        Err(e) if e.code() == Some("NoSuchCORSConfiguration") => Vec::new(),
        Err(e) => return Err(fail(&e, "read bucket settings")),
    };
    let lifecycle = read_lifecycle(&client, &bucket).await?.iter().enumerate().map(|(i, r)| from_sdk_rule(r, i)).collect();
    Ok(BucketSettings { cors, lifecycle })
}

fn check_cors(rules: &[CorsRule]) -> AppResult<()> {
    for (i, r) in rules.iter().enumerate() {
        let n = i + 1;
        if r.allowed_origins.iter().all(|o| o.trim().is_empty()) {
            return Err(AppError::Invalid(format!("Rule {n}: add at least one origin, or * for any")));
        }
        if r.allowed_methods.is_empty() {
            return Err(AppError::Invalid(format!("Rule {n}: choose at least one method")));
        }
        if let Some(m) = r.allowed_methods.iter().find(|m| !METHODS.contains(&m.as_str())) {
            return Err(AppError::Invalid(format!("Rule {n}: {m} isn't a method R2 allows")));
        }
        if r.max_age_seconds.is_some_and(|s| s < 0) {
            return Err(AppError::Invalid(format!("Rule {n}: max age can't be negative")));
        }
    }
    Ok(())
}

fn clean(list: &[String]) -> Vec<String> {
    list.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

#[tauri::command]
pub async fn save_bucket_cors(app: AppHandle, id: String, bucket: String, rules: Vec<CorsRule>) -> AppResult<()> {
    check_cors(&rules)?;
    let (_, client) = account_client(app, id).await?;
    if rules.is_empty() {
        return match client.delete_bucket_cors().bucket(&bucket).send().await {
            Ok(_) => Ok(()),
            Err(e) => Err(fail(&e, "change bucket settings")),
        };
    }
    let sdk: Vec<SdkCors> = rules
        .iter()
        .map(|r| {
            SdkCors::builder()
                .set_allowed_origins(Some(clean(&r.allowed_origins)))
                .set_allowed_methods(Some(r.allowed_methods.clone()))
                .set_allowed_headers(Some(clean(&r.allowed_headers)).filter(|v| !v.is_empty()))
                .set_expose_headers(Some(clean(&r.expose_headers)).filter(|v| !v.is_empty()))
                .set_max_age_seconds(r.max_age_seconds)
                .build()
                .map_err(|e| AppError::Other(e.to_string()))
        })
        .collect::<AppResult<_>>()?;
    let conf = CorsConfiguration::builder()
        .set_cors_rules(Some(sdk))
        .build()
        .map_err(|e| AppError::Other(e.to_string()))?;
    client
        .put_bucket_cors()
        .bucket(&bucket)
        .cors_configuration(conf)
        .send()
        .await
        .map_err(|e| fail(&e, "change bucket settings"))?;
    Ok(())
}

fn check_lifecycle(rules: &[LifecycleRule]) -> AppResult<()> {
    let mut ids = std::collections::HashSet::new();
    for r in rules {
        let name = if r.id.trim().is_empty() { "A rule" } else { r.id.as_str() };
        if r.id.trim().is_empty() {
            return Err(AppError::Invalid("Every rule needs a name".into()));
        }
        if !ids.insert(r.id.trim()) {
            return Err(AppError::Invalid(format!("Two rules are named {name}")));
        }
        if r.locked {
            continue;
        }
        if r.expire_days.is_none() && r.abort_upload_days.is_none() {
            return Err(AppError::Invalid(format!("{name}: choose what the rule does")));
        }
        if r.expire_days.is_some_and(|d| d < 1) || r.abort_upload_days.is_some_and(|d| d < 1) {
            return Err(AppError::Invalid(format!("{name}: days start at 1")));
        }
        if !r.prefix.is_empty() && r.prefix.starts_with('/') {
            return Err(AppError::Invalid(format!("{name}: the folder can't start with /")));
        }
    }
    Ok(())
}

fn to_sdk_rule(r: &LifecycleRule) -> AppResult<SdkRule> {
    let err = |e: aws_sdk_s3::error::BuildError| AppError::Other(e.to_string());
    SdkRule::builder()
        .id(r.id.trim())
        .status(if r.enabled { ExpirationStatus::Enabled } else { ExpirationStatus::Disabled })
        .filter(LifecycleRuleFilter::builder().prefix(r.prefix.trim()).build())
        .set_expiration(r.expire_days.map(|d| LifecycleExpiration::builder().days(d).build()))
        .set_abort_incomplete_multipart_upload(
            r.abort_upload_days.map(|d| AbortIncompleteMultipartUpload::builder().days_after_initiation(d).build()),
        )
        .build()
        .map_err(err)
}

#[tauri::command]
pub async fn save_bucket_lifecycle(app: AppHandle, id: String, bucket: String, rules: Vec<LifecycleRule>) -> AppResult<()> {
    check_lifecycle(&rules)?;
    let (_, client) = account_client(app, id).await?;
    // Locked rules are taken from the bucket as it is now, untouched.
    let current = read_lifecycle(&client, &bucket).await?;
    let mut sdk = Vec::with_capacity(rules.len());
    for r in &rules {
        if r.locked {
            let original = current
                .iter()
                .enumerate()
                .find(|(i, c)| from_sdk_rule(c, *i).id == r.id)
                .map(|(_, c)| c.clone())
                .ok_or_else(|| AppError::Invalid(format!("{} changed on Cloudflare's side. Close and open the settings again", r.id)))?;
            sdk.push(original);
        } else {
            sdk.push(to_sdk_rule(r)?);
        }
    }
    if sdk.is_empty() {
        client
            .delete_bucket_lifecycle()
            .bucket(&bucket)
            .send()
            .await
            .map_err(|e| fail(&e, "change bucket settings"))?;
        return Ok(());
    }
    let conf = BucketLifecycleConfiguration::builder()
        .set_rules(Some(sdk))
        .build()
        .map_err(|e| AppError::Other(e.to_string()))?;
    client
        .put_bucket_lifecycle_configuration()
        .bucket(&bucket)
        .lifecycle_configuration(conf)
        .send()
        .await
        .map_err(|e| fail(&e, "change bucket settings"))?;
    Ok(())
}

// --- Upload links ----------------------------------------------------------
// A presigned PUT alone needs a tool like curl, so the link opens a static page on the
// r2rack website that uploads from the recipient's browser. The signed URL travels in
// the fragment (after "#"), which browsers never send to the website.

const UPLOAD_ORIGIN: &str = "https://r2rack.jutionck.com";
const UPLOAD_PAGE: &str = "https://r2rack.jutionck.com/upload.html";
/// SigV4 presigned URLs are limited to 7 days.
const LINK_MAX_SECS: u64 = 7 * 24 * 3600;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadLink {
    pub link: String,
    /// The bucket's CORS lets the upload page send files.
    pub cors_ready: bool,
    /// A file with this key exists and would be replaced.
    pub exists: bool,
}

/// Percent-encode everything except unreserved characters (RFC 3986).
fn encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn allows_upload_page(rules: &[SdkCors]) -> bool {
    rules.iter().any(|r| {
        r.allowed_methods().iter().any(|m| m == "PUT")
            && r.allowed_origins().iter().any(|o| o == "*" || o.trim_end_matches('/') == UPLOAD_ORIGIN)
    })
}

async fn cors_rules(client: &Client, bucket: &str) -> AppResult<Vec<SdkCors>> {
    match client.get_bucket_cors().bucket(bucket).send().await {
        Ok(out) => Ok(out.cors_rules().to_vec()),
        Err(e) if e.code() == Some("NoSuchCORSConfiguration") => Ok(Vec::new()),
        Err(e) => Err(fail(&e, "read bucket settings")),
    }
}

/// A link that lets anyone upload one file as `key` until it expires.
#[tauri::command]
pub async fn create_upload_link(app: AppHandle, id: String, bucket: String, key: String, secs: u64) -> AppResult<UploadLink> {
    if key.is_empty() || key.ends_with('/') || key.split('/').any(|p| p == "..") {
        return Err(AppError::Invalid("Enter a file name".into()));
    }
    let (_, client) = account_client(app, id).await?;
    let config = aws_sdk_s3::presigning::PresigningConfig::expires_in(std::time::Duration::from_secs(secs.clamp(60, LINK_MAX_SECS)))
        .map_err(|e| AppError::Other(e.to_string()))?;
    let signed = client
        .put_object()
        .bucket(&bucket)
        .key(&key)
        .presigned(config)
        .await
        .map_err(|e| AppError::Other(classify(&e).message))?;
    let cors_ready = cors_rules(&client, &bucket).await.map(|r| allows_upload_page(&r)).unwrap_or(false);
    let exists = client.head_object().bucket(&bucket).key(&key).send().await.is_ok();
    Ok(UploadLink {
        link: format!("{UPLOAD_PAGE}#{}", encode_component(signed.uri())),
        cors_ready,
        exists,
    })
}

/// Add a CORS rule that lets the upload page PUT files, keeping the existing rules.
#[tauri::command]
pub async fn allow_upload_page(app: AppHandle, id: String, bucket: String) -> AppResult<()> {
    let (_, client) = account_client(app, id).await?;
    let mut rules = cors_rules(&client, &bucket).await?;
    if allows_upload_page(&rules) {
        return Ok(());
    }
    rules.push(
        SdkCors::builder()
            .allowed_origins(UPLOAD_ORIGIN)
            .allowed_methods("PUT")
            .allowed_headers("content-type")
            .expose_headers("ETag")
            .max_age_seconds(3600)
            .build()
            .map_err(|e| AppError::Other(e.to_string()))?,
    );
    let conf = CorsConfiguration::builder()
        .set_cors_rules(Some(rules))
        .build()
        .map_err(|e| AppError::Other(e.to_string()))?;
    client
        .put_bucket_cors()
        .bucket(&bucket)
        .cors_configuration(conf)
        .send()
        .await
        .map_err(|e| fail(&e, "change bucket settings"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(id: &str) -> LifecycleRule {
        LifecycleRule {
            id: id.into(),
            prefix: "tmp/".into(),
            enabled: true,
            expire_days: Some(30),
            abort_upload_days: None,
            locked: false,
        }
    }

    #[test]
    fn lifecycle_round_trip_and_checks() {
        let r = rule("Delete tmp");
        let back = from_sdk_rule(&to_sdk_rule(&r).unwrap(), 0);
        assert_eq!(back, r);
        assert!(check_lifecycle(std::slice::from_ref(&r)).is_ok());
        assert!(check_lifecycle(&[r.clone(), r.clone()]).is_err(), "duplicate names");
        let mut empty = rule("x");
        empty.expire_days = None;
        assert!(check_lifecycle(&[empty]).is_err(), "a rule must do something");
        let mut zero = rule("y");
        zero.expire_days = Some(0);
        assert!(check_lifecycle(&[zero]).is_err());

        // A rule with a date is locked.
        let dated = SdkRule::builder()
            .id("dated")
            .status(ExpirationStatus::Enabled)
            .filter(LifecycleRuleFilter::builder().prefix("").build())
            .expiration(LifecycleExpiration::builder().date(aws_sdk_s3::primitives::DateTime::from_secs(0)).build())
            .build()
            .unwrap();
        assert!(from_sdk_rule(&dated, 0).locked);
    }

    #[test]
    fn upload_page_rules() {
        assert_eq!(encode_component("a b/c?d=1&e"), "a%20b%2Fc%3Fd%3D1%26e");
        let rule = |origin: &str, method: &str| {
            SdkCors::builder().allowed_origins(origin).allowed_methods(method).build().unwrap()
        };
        assert!(allows_upload_page(&[rule("https://r2rack.jutionck.com/", "PUT")]));
        assert!(allows_upload_page(&[rule("*", "PUT")]));
        assert!(!allows_upload_page(&[rule("https://r2rack.jutionck.com", "GET")]));
        assert!(!allows_upload_page(&[rule("https://example.com", "PUT")]));
    }

    #[test]
    fn cors_checks() {
        let ok = CorsRule {
            allowed_origins: vec!["https://example.com".into()],
            allowed_methods: vec!["GET".into(), "PUT".into()],
            allowed_headers: vec!["*".into()],
            expose_headers: vec!["ETag".into()],
            max_age_seconds: Some(3600),
        };
        assert!(check_cors(std::slice::from_ref(&ok)).is_ok());
        let mut bad = ok.clone();
        bad.allowed_origins = vec![" ".into()];
        assert!(check_cors(&[bad]).is_err());
        let mut bad = ok;
        bad.allowed_methods = vec!["PATCH".into()];
        assert!(check_cors(&[bad]).is_err());
    }
}
