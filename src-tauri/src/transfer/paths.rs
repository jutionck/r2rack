//! Turning object keys into safe local paths / ZIP entry names.
//! Keys are untrusted: they may contain "..", absolute paths, backslashes or
//! characters that are invalid on Windows.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// Device names Windows refuses as file names, with or without an extension.
const RESERVED: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1",
    "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn is_reserved(seg: &str) -> bool {
    let stem = seg.split('.').next().unwrap_or("").trim_end();
    RESERVED.iter().any(|r| r.eq_ignore_ascii_case(stem))
}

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
    if is_reserved(&s) {
        s.insert(0, '_');
    }
    s
}

/// Make `parts` unique among the paths already `taken`. Compared case-insensitively,
/// because macOS and Windows file systems are: `A.txt` and `a.txt` would be one file.
/// A collision becomes `name (2).ext`, `name (3).ext`, ...
pub fn make_unique(mut parts: Vec<String>, taken: &mut HashSet<String>) -> Vec<String> {
    let key = |p: &[String]| p.join("/").to_lowercase();
    if taken.insert(key(&parts)) {
        return parts;
    }
    let Some(last) = parts.pop() else { return parts };
    let (stem, ext) = match last.rfind('.') {
        Some(i) if i > 0 => last.split_at(i),
        _ => (last.as_str(), ""),
    };
    let mut n = 2;
    loop {
        let mut cand = parts.clone();
        cand.push(format!("{stem} ({n}){ext}"));
        if taken.insert(key(&cand)) {
            return cand;
        }
        n += 1;
    }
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
    fn windows_reserved_names() {
        assert_eq!(segments("con/NUL.txt/aux.tar.gz/console").unwrap(), vec!["_con", "_NUL.txt", "_aux.tar.gz", "console"]);
    }

    #[test]
    fn collisions_get_a_suffix() {
        let mut taken = HashSet::new();
        let v = |s: &str| s.split('/').map(String::from).collect::<Vec<_>>();
        assert_eq!(make_unique(v("d/A.txt"), &mut taken), v("d/A.txt"));
        assert_eq!(make_unique(v("d/a.txt"), &mut taken), v("d/a (2).txt"));
        assert_eq!(make_unique(v("d/a.txt"), &mut taken), v("d/a (3).txt"));
        assert_eq!(make_unique(v("d/.env"), &mut taken), v("d/.env"));
        assert_eq!(make_unique(v("d/.env"), &mut taken), v("d/.env (2)"));
    }

    #[test]
    fn relative_with_base_and_wrap() {
        assert_eq!(relative("photos/2024/a.jpg", "photos/", None).unwrap(), vec!["2024", "a.jpg"]);
        assert_eq!(relative("a.jpg", "", Some("my-bucket")).unwrap(), vec!["my-bucket", "a.jpg"]);
        let p = local_path(Path::new("/tmp/out"), &relative("x/y.txt", "", None).unwrap());
        assert!(p.starts_with("/tmp/out"));
    }
}
