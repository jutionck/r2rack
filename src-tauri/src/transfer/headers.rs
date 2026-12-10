//! The HTTP headers and custom metadata R2 stores with an object, and the edits the
//! "Edit metadata" dialog asks for. Copies carry them over; metadata edits rewrite them.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// Custom metadata (keys plus values) R2 accepts per object. S3's limit; kept for both.
pub const MAX_METADATA_BYTES: usize = 2048;
const MAX_HEADER_LEN: usize = 1024;
const MAX_KEY_LEN: usize = 128;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Headers {
    pub content_type: Option<String>,
    pub cache_control: Option<String>,
    pub content_disposition: Option<String>,
    pub content_encoding: Option<String>,
    pub content_language: Option<String>,
    /// `x-amz-meta-*` without the prefix; keys are lowercase.
    pub metadata: BTreeMap<String, String>,
}

/// Builds `Headers` from a HeadObject or GetObject response (same accessor names).
macro_rules! headers_from {
    ($out:expr) => {{
        let out = $out;
        $crate::transfer::headers::Headers {
            content_type: out.content_type().map(str::to_string),
            cache_control: out.cache_control().map(str::to_string),
            content_disposition: out.content_disposition().map(str::to_string),
            content_encoding: out.content_encoding().map(str::to_string),
            content_language: out.content_language().map(str::to_string),
            metadata: out
                .metadata()
                .map(|m| m.iter().map(|(k, v)| (k.to_ascii_lowercase(), v.clone())).collect())
                .unwrap_or_default(),
        }
    }};
}
pub(crate) use headers_from;

/// Sets every header on a PutObject, CreateMultipartUpload or CopyObject builder.
macro_rules! with_headers {
    ($builder:expr, $h:expr) => {{
        let h: &$crate::transfer::headers::Headers = $h;
        $builder
            .set_content_type(h.content_type.clone())
            .set_cache_control(h.cache_control.clone())
            .set_content_disposition(h.content_disposition.clone())
            .set_content_encoding(h.content_encoding.clone())
            .set_content_language(h.content_language.clone())
            .set_metadata(h.metadata_map())
    }};
}
pub(crate) use with_headers;

impl Headers {
    pub fn metadata_map(&self) -> Option<HashMap<String, String>> {
        (!self.metadata.is_empty()).then(|| self.metadata.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
    }

    pub fn metadata_bytes(&self) -> usize {
        self.metadata.iter().map(|(k, v)| k.len() + v.len()).sum()
    }
}

/// What to change. For each header: `None` keeps it, an empty string removes it,
/// anything else replaces it. Content-Type can be replaced but not removed.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MetaChanges {
    pub content_type: Option<String>,
    pub cache_control: Option<String>,
    pub content_disposition: Option<String>,
    pub content_encoding: Option<String>,
    pub content_language: Option<String>,
    /// Custom metadata to add or overwrite.
    pub set_metadata: BTreeMap<String, String>,
    /// Custom metadata keys to remove.
    pub remove_metadata: Vec<String>,
    /// Start from no custom metadata (a single-file edit sends the whole list).
    pub replace_metadata: bool,
}

fn header_value(name: &str, v: &str) -> AppResult<()> {
    if v.len() > MAX_HEADER_LEN {
        return Err(AppError::Invalid(format!("{name} is too long (at most {MAX_HEADER_LEN} characters)")));
    }
    if !v.bytes().all(|b| (0x20..0x7f).contains(&b)) {
        return Err(AppError::Invalid(format!("{name} can only use plain ASCII letters, digits and punctuation")));
    }
    Ok(())
}

impl MetaChanges {
    /// Checks and normalizes the edit: trims values, lowercases metadata keys.
    pub fn validated(mut self) -> AppResult<Self> {
        for (name, field) in [
            ("Content-Type", &mut self.content_type),
            ("Cache-Control", &mut self.cache_control),
            ("Content-Disposition", &mut self.content_disposition),
            ("Content-Encoding", &mut self.content_encoding),
            ("Content-Language", &mut self.content_language),
        ] {
            if let Some(v) = field {
                *v = v.trim().to_string();
                header_value(name, v)?;
            }
        }
        if self.content_type.as_deref() == Some("") {
            return Err(AppError::Invalid("Content-Type can't be empty".into()));
        }
        let mut set = BTreeMap::new();
        for (k, v) in std::mem::take(&mut self.set_metadata) {
            let k = k.trim().to_ascii_lowercase();
            if k.is_empty() || k.len() > MAX_KEY_LEN || !k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
                return Err(AppError::Invalid(format!(
                    "\"{k}\" isn't a valid metadata name. Use letters, digits, - and _ (at most {MAX_KEY_LEN})"
                )));
            }
            let v = v.trim().to_string();
            header_value(&format!("The value of {k}"), &v)?;
            set.insert(k, v);
        }
        if set.iter().map(|(k, v)| k.len() + v.len()).sum::<usize>() > MAX_METADATA_BYTES {
            return Err(AppError::Invalid(format!("Custom metadata can be at most {MAX_METADATA_BYTES} bytes per file")));
        }
        self.set_metadata = set;
        self.remove_metadata = self.remove_metadata.iter().map(|k| k.trim().to_ascii_lowercase()).filter(|k| !k.is_empty()).collect();
        let unchanged = self.content_type.is_none()
            && self.cache_control.is_none()
            && self.content_disposition.is_none()
            && self.content_encoding.is_none()
            && self.content_language.is_none()
            && self.set_metadata.is_empty()
            && self.remove_metadata.is_empty()
            && !self.replace_metadata;
        if unchanged {
            return Err(AppError::Invalid("Nothing to change".into()));
        }
        Ok(self)
    }

    pub fn apply(&self, h: &Headers) -> Headers {
        let pick = |change: &Option<String>, current: &Option<String>| match change {
            None => current.clone(),
            Some(v) if v.is_empty() => None,
            Some(v) => Some(v.clone()),
        };
        let mut metadata = if self.replace_metadata { BTreeMap::new() } else { h.metadata.clone() };
        for k in &self.remove_metadata {
            metadata.remove(k);
        }
        metadata.extend(self.set_metadata.iter().map(|(k, v)| (k.clone(), v.clone())));
        Headers {
            content_type: pick(&self.content_type, &h.content_type),
            cache_control: pick(&self.cache_control, &h.cache_control),
            content_disposition: pick(&self.content_disposition, &h.content_disposition),
            content_encoding: pick(&self.content_encoding, &h.content_encoding),
            content_language: pick(&self.content_language, &h.content_language),
            metadata,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn current() -> Headers {
        Headers {
            content_type: Some("text/plain".into()),
            cache_control: Some("no-cache".into()),
            metadata: BTreeMap::from([("owner".into(), "ana".into()), ("team".into(), "web".into())]),
            ..Default::default()
        }
    }

    #[test]
    fn keeps_removes_and_replaces() {
        let c = MetaChanges {
            content_type: Some(" text/html ".into()),
            cache_control: Some(String::new()),
            content_disposition: Some("attachment".into()),
            set_metadata: BTreeMap::from([("Project".into(), "site".into())]),
            remove_metadata: vec!["team".into()],
            ..Default::default()
        }
        .validated()
        .unwrap();
        let h = c.apply(&current());
        assert_eq!(h.content_type.as_deref(), Some("text/html"));
        assert_eq!(h.cache_control, None);
        assert_eq!(h.content_disposition.as_deref(), Some("attachment"));
        assert_eq!(h.metadata, BTreeMap::from([("owner".into(), "ana".into()), ("project".into(), "site".into())]));
    }

    #[test]
    fn replacing_metadata_starts_empty() {
        let c = MetaChanges { replace_metadata: true, set_metadata: BTreeMap::from([("a".into(), "1".into())]), ..Default::default() }
            .validated()
            .unwrap();
        assert_eq!(c.apply(&current()).metadata, BTreeMap::from([("a".into(), "1".into())]));
        // Same values in, same headers out: the run skips such files.
        let same = MetaChanges { cache_control: Some("no-cache".into()), ..Default::default() }.validated().unwrap();
        assert_eq!(same.apply(&current()), current());
    }

    #[test]
    fn rejects_bad_edits() {
        let bad = |c: MetaChanges| c.validated().is_err();
        assert!(bad(MetaChanges::default()));
        assert!(bad(MetaChanges { content_type: Some(" ".into()), ..Default::default() }));
        assert!(bad(MetaChanges { cache_control: Some("max-age=1\r\nx: y".into()), ..Default::default() }));
        assert!(bad(MetaChanges { content_disposition: Some("attachment; filename=\"café.txt\"".into()), ..Default::default() }));
        assert!(bad(MetaChanges { set_metadata: BTreeMap::from([("bad key".into(), "v".into())]), ..Default::default() }));
        assert!(bad(MetaChanges { set_metadata: BTreeMap::from([("big".into(), "x".repeat(3000))]), ..Default::default() }));
    }
}
