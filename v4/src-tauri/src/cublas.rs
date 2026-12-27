//! Windows x64 cuBLAS for the bundled Whisper CUDA 11.8 build.
//! Hashes are for the individual DLLs from NVIDIA's 11.11.3.6 redistributable.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub const URL: &str = "https://developer.download.nvidia.com/compute/cuda/redist/libcublas/windows-x86_64/libcublas-windows-x86_64-11.11.3.6-archive.zip";

#[derive(Clone, Copy)]
pub struct Library {
    pub name: &'static str,
    pub compressed: u64,
    size: u64,
    hash: &'static str,
}

const LIBS: [Library; 2] = [
    Library {
        name: "cublas64_11.dll",
        compressed: 61_234_227,
        size: 88_668_160,
        hash: "8ca516b96b29c2fba2344909a896bc1cd7951f6cd11fe595a8a3929c02cccbed",
    },
    Library {
        name: "cublasLt64_11.dll",
        compressed: 359_362_389,
        size: 544_070_144,
        hash: "3d06ca4e4893adb7a153ecd23a540e92817c967312b44646d8c3f91b089196e6",
    },
];

pub fn directory() -> PathBuf {
    crate::ai_engine::find_whisper_cli(true)
        .filter(|(kind, _)| kind == "cuda")
        .and_then(|(_, exe)| exe.parent().map(Path::to_owned))
        .unwrap_or_else(|| crate::settings::data_dir().join("whisper").join("cuda"))
}

pub fn missing(dir: &Path) -> Vec<Library> {
    let paths = std::env::var_os("PATH").unwrap_or_default();
    let mut search: Vec<_> = std::env::split_paths(&paths)
        .filter(|p| p.is_absolute())
        .collect();
    if let Some(root) = std::env::var_os("SystemRoot") {
        search.push(PathBuf::from(root).join("System32"));
    }
    missing_in(dir, &search)
}

fn missing_in(dir: &Path, search: &[PathBuf]) -> Vec<Library> {
    LIBS.into_iter()
        .filter(|lib| {
            // A local DLL shadows PATH. Detect truncated copies without hashing
            // hundreds of megabytes every time the user opens a tool.
            if let Ok(meta) = dir.join(lib.name).metadata() {
                return !meta.is_file() || meta.len() != lib.size;
            }
            !search.iter().any(|p| p.join(lib.name).is_file())
        })
        .collect()
}

pub fn filter_kind(files: &[Library]) -> &'static str {
    match files {
        [lib] => lib.name,
        _ => "whisper_cublas",
    }
}

pub fn zip_entry(kind: &str, name: &str) -> Option<PathBuf> {
    let filename = name.strip_prefix("libcublas-windows-x86_64-11.11.3.6-archive/bin/")?;
    LIBS.iter()
        .find(|lib| lib.name == filename && (kind == "whisper_cublas" || lib.name == kind))
        .map(|lib| PathBuf::from(lib.name))
}

pub fn publish(
    stage: &Path,
    dest: &Path,
    files: &[Library],
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    for lib in files {
        if cancel.load(Ordering::Relaxed) {
            return Err("CANCELLED".into());
        }
        let path = stage.join(lib.name);
        if path.metadata().map_err(|e| e.to_string())?.len() != lib.size
            || !crate::ai_engine::verify_sha256(&path, lib.hash)?
        {
            return Err(format!("SHA-256 verification failed for {}", lib.name));
        }
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("CANCELLED".into());
    }
    for lib in files {
        std::fs::rename(stage.join(lib.name), dest.join(lib.name))
            .map_err(|e| format!("{}: {e}", lib.name))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detect_missing_and_filter_archive() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path();
        assert_eq!(missing_in(p, &[]).len(), 2);
        let lib = LIBS[0];
        let f = std::fs::File::create(p.join(lib.name)).unwrap();
        assert_eq!(missing_in(p, &[]).len(), 2);
        f.set_len(lib.size).unwrap();
        let missing = missing_in(p, &[]);
        assert_eq!(missing.len(), 1);
        assert_eq!(missing[0].name, LIBS[1].name);
        let kind = filter_kind(&missing);
        let prefix = "libcublas-windows-x86_64-11.11.3.6-archive/bin/";
        assert!(zip_entry(kind, &format!("{prefix}{}", lib.name)).is_none());
        assert!(zip_entry(kind, &format!("{prefix}{}", LIBS[1].name)).is_some());
        assert!(zip_entry(kind, "../cublasLt64_11.dll").is_none());
        let other = tempfile::tempdir().unwrap();
        std::fs::write(other.path().join(LIBS[1].name), b"system").unwrap();
        assert!(missing_in(p, &[other.path().into()]).is_empty());
    }

    #[test]
    #[ignore = "needs both NVIDIA DLLs installed in the app directory"]
    fn local_verified_install() {
        let dest = tempfile::tempdir_in(directory().parent().unwrap()).unwrap();
        for lib in LIBS {
            let stage = tempfile::tempdir_in(dest.path()).unwrap();
            std::fs::hard_link(directory().join(lib.name), stage.path().join(lib.name)).unwrap();
            publish(
                stage.path(),
                dest.path(),
                &[lib],
                &Arc::new(AtomicBool::new(false)),
            )
            .unwrap();
        }
        assert!(missing_in(dest.path(), &[]).is_empty());
        assert!(missing(&directory()).is_empty());
    }

    #[test]
    fn cancellation_and_bad_hash_leave_destination_untouched() {
        let stage = tempfile::tempdir().unwrap();
        let dest = tempfile::tempdir().unwrap();
        let lib = Library { size: 3, ..LIBS[0] };
        std::fs::write(stage.path().join(lib.name), b"bad").unwrap();
        std::fs::write(dest.path().join(lib.name), b"old").unwrap();
        for cancelled in [false, true] {
            let flag = Arc::new(AtomicBool::new(cancelled));
            let err = publish(stage.path(), dest.path(), &[lib], &flag).unwrap_err();
            assert_eq!(err == "CANCELLED", cancelled);
            assert_eq!(std::fs::read(dest.path().join(lib.name)).unwrap(), b"old");
        }
    }
}
