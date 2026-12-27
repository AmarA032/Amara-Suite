use crate::settings::data_dir;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_ITEMS: usize = 24;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub tool: String,
    pub input_name: String,
    pub output_path: String,
    pub output_name: String,
    pub summary: String,
    pub before_bytes: u64,
    pub after_bytes: u64,
    pub timestamp: u64,
}

pub struct HistoryStore {
    path: PathBuf,
    pub items: Vec<HistoryEntry>,
}

impl HistoryStore {
    pub fn load() -> Self {
        let path = data_dir().join("history_v4.json");
        let mut items = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<HistoryEntry>>(&s).ok())
            .unwrap_or_default();
        // Older versions saved the full download URL, including private query strings.
        let mut changed = false;
        for item in &mut items {
            if item.tool == "download" && !item.input_name.is_empty() {
                item.input_name.clear();
                changed = true;
            }
        }
        let store = Self { path, items };
        if changed { let _ = store.save(); }
        store
    }

    pub fn push(&mut self, mut entry: HistoryEntry) {
        if entry.tool == "download" { entry.input_name.clear(); }
        if entry.timestamp == 0 {
            entry.timestamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
        }
        self.items.retain(|i| i.output_path != entry.output_path);
        self.items.insert(0, entry);
        if self.items.len() > MAX_ITEMS {
            self.items.truncate(MAX_ITEMS);
        }
        let _ = self.save();
    }

    fn save(&self) -> Result<(), String> {
        let data = serde_json::to_vec_pretty(&self.items).map_err(|e| e.to_string())?;
        fs::write(&self.path, data).map_err(|e| e.to_string())
    }

    pub fn clear(&mut self) -> Result<(), String> {
        fs::write(&self.path, "[]").map_err(|e| e.to_string())?;
        self.items.clear();
        Ok(())
    }
}

pub fn reveal_in_folder(path: &str) -> Result<(), String> {
    let p = PathBuf::from(path);
    if !p.exists() {
        return Err(format!("Path does not exist: {path}"));
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .args(["/select,", &p.to_string_lossy()])
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        let target = p.parent().unwrap_or(&p);
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", &p.to_string_lossy()])
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
}
