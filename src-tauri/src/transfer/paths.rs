//! Turning object keys into safe local paths / ZIP entry names.
//! Keys are untrusted: they may contain "..", absolute paths, backslashes or
//! characters that are invalid on Windows.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::io;
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, OpenOptions};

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

/// An opened parent directory and one filename. Keep all operations relative to
/// this handle, including the final rename if an ancestor is replaced mid-download.
pub struct Destination {
    parent: Dir,
    name: PathBuf,
}

pub fn open_root(path: &Path) -> io::Result<Dir> {
    Dir::open_ambient_dir(path, cap_std::ambient_authority())
}

impl Destination {
    pub fn selected(path: &Path) -> io::Result<Self> {
        let name = path.file_name().ok_or_else(|| io::Error::other("Missing filename"))?;
        Ok(Self { parent: open_root(path.parent().unwrap_or(Path::new(".")))?, name: name.into() })
    }

    pub fn in_folder(root: &Dir, parts: &[String]) -> io::Result<Self> {
        let (name, dirs) = parts.split_last().ok_or_else(|| io::Error::other("Missing filename"))?;
        let mut parent = root.try_clone()?;
        for segment in dirs {
            parent = match parent.open_dir_nofollow(segment) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    match parent.create_dir(segment) {
                        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
                        _ => parent.open_dir_nofollow(segment)?,
                    }
                }
                other => other?,
            };
            #[cfg(windows)]
            {
                use cap_fs_ext::OsMetadataExt;
                const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
                if parent.dir_metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                    return Err(io::Error::other("Download folder contains a reparse point"));
                }
            }
        }
        Ok(Self { parent, name: name.into() })
    }

    pub fn existing(&self) -> io::Result<std::fs::File> {
        self.parent.open_with(&self.name, OpenOptions::new().read(true).follow(FollowSymlinks::No))
            .map(|f| f.into_std())
    }

    pub fn create_part(&self) -> io::Result<(PathBuf, tokio::fs::File)> {
        let part = PathBuf::from(format!(".{}.part", uuid::Uuid::new_v4()));
        let file = self.parent.open_with(&part, OpenOptions::new().write(true).create_new(true))?;
        Ok((part, tokio::fs::File::from_std(file.into_std())))
    }

    pub fn commit(&self, part: &Path) -> io::Result<()> {
        self.parent.rename(part, &self.parent, &self.name)
    }

    pub fn discard(&self, part: &Path) {
        let _ = self.parent.remove_file(part);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn refuses_a_linked_subdirectory() {
        let path = std::env::temp_dir().join(format!("r2rack-dir-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        std::os::unix::fs::symlink(".", path.join("alias")).unwrap();
        let root = open_root(&path).unwrap();
        assert!(Destination::in_folder(&root, &["alias".into(), "file".into()]).is_err());
        assert!(Destination::in_folder(&root, &["regular".into(), "file".into()]).is_ok());
        std::fs::remove_dir_all(path).unwrap();
    }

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
    }
}
