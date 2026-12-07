//! Turning object keys into safe local paths / ZIP entry names.
//! Keys are untrusted: they may contain "..", absolute paths, backslashes or
//! characters that are invalid on Windows.

use std::path::{Path, PathBuf};

fn clean_segment(seg: &str) -> String {
    let mut s: String = seg
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    // Windows strips trailing dots/spaces; make the name stable everywhere.
    while s.ends_with('.') || s.ends_with(' ') {
        s.pop();
    }
    if s.is_empty() || s == ".." {
        s = "_".into();
    }
    s
}

/// Split a relative key into safe path segments. Returns `None` if nothing is left
/// (e.g. the key was only slashes).
pub fn segments(rel: &str) -> Option<Vec<String>> {
    let parts: Vec<String> = rel
        .split('/')
        .filter(|p| !p.is_empty() && *p != ".")
        .map(clean_segment)
        .collect();
    (!parts.is_empty()).then_some(parts)
}

/// Relative name for `key` given the stripped `base` prefix and optional wrapper folder.
pub fn relative(key: &str, base: &str, wrap: Option<&str>) -> Option<Vec<String>> {
    let rel = key.strip_prefix(base).unwrap_or(key);
    let mut parts = segments(rel)?;
    if let Some(w) = wrap.and_then(segments) {
        parts.splice(0..0, w);
    }
    Some(parts)
}

pub fn local_path(dest: &Path, parts: &[String]) -> PathBuf {
    let mut p = dest.to_path_buf();
    p.extend(parts);
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traversal_is_neutralized() {
        assert_eq!(segments("../../etc/passwd").unwrap(), vec!["_", "_", "etc", "passwd"]);
        assert_eq!(segments("/abs//./x").unwrap(), vec!["abs", "x"]);
        assert_eq!(segments("a\\..\\b").unwrap(), vec!["a_.._b"]);
        assert!(segments("///").is_none());
    }

    #[test]
    fn windows_unsafe_chars() {
        assert_eq!(segments("re:port?.txt").unwrap(), vec!["re_port_.txt"]);
        assert_eq!(segments("dir. /f").unwrap(), vec!["dir", "f"]);
    }

    #[test]
    fn relative_with_base_and_wrap() {
        assert_eq!(relative("photos/2024/a.jpg", "photos/", None).unwrap(), vec!["2024", "a.jpg"]);
        assert_eq!(relative("a.jpg", "", Some("my-bucket")).unwrap(), vec!["my-bucket", "a.jpg"]);
        let p = local_path(Path::new("/tmp/out"), &relative("x/y.txt", "", None).unwrap());
        assert!(p.starts_with("/tmp/out"));
    }
}
