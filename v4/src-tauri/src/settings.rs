use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeDef {
    pub id: String,
    pub dark: bool,
    pub bg: String,
    pub side: String,
    pub surface: String,
    pub surface2: String,
    pub border: String,
    pub text: String,
    pub muted: String,
    pub accent: String,
    pub accent2: String,
    pub on_accent: String,
    pub glow: Vec<String>,
}

fn th(
    id: &str,
    dark: bool,
    bg: &str,
    side: &str,
    surface: &str,
    surface2: &str,
    border: &str,
    text: &str,
    muted: &str,
    accent: &str,
    accent2: &str,
    on_accent: &str,
    glow: &[&str],
) -> ThemeDef {
    ThemeDef {
        id: id.into(),
        dark,
        bg: bg.into(),
        side: side.into(),
        surface: surface.into(),
        surface2: surface2.into(),
        border: border.into(),
        text: text.into(),
        muted: muted.into(),
        accent: accent.into(),
        accent2: accent2.into(),
        on_accent: on_accent.into(),
        glow: glow.iter().map(|s| (*s).into()).collect(),
    }
}

/// Exact 15 themes from `amara/theme.py` + the `ufuk` Horizon palette.
pub fn all_themes() -> Vec<ThemeDef> {
    vec![
        th("graphite", true, "#18191c", "#141518", "#1f2125", "#272a2f", "#353940", "#ebe9e4", "#9d9a94", "#d8394e", "#a9bccf", "#ffffff", &["#2c3036", "#35232a", "#212b35"]),
        th("crimson", true, "#060203", "#0c0405", "#150709", "#1f0b10", "#3a141d", "#f6ecee", "#9c8086", "#e0193f", "#ff5c77", "#ffffff", &["#7a0c22", "#b0102f", "#2a0409"]),
        th("bordo", true, "#080305", "#0e0508", "#1a0910", "#260f18", "#45182a", "#f6ebe4", "#a8928a", "#d1234d", "#e6b35a", "#ffffff", &["#5e0f26", "#7c1a33", "#5a3a10"]),
        th("amara_dark", true, "#08080f", "#0f0f18", "#15151f", "#1e1e2c", "#2b2b40", "#ecebf5", "#8b8aa3", "#7556f0", "#9cc0ff", "#ffffff", &["#4c1d95", "#1e3a8a", "#2e1065"]),
        th("mt_violet", true, "#070716", "#0c0c22", "#12122a", "#1a1a38", "#2c2c5a", "#e8e6ff", "#8f8cc4", "#7c3aed", "#b9a4ff", "#ffffff", &["#4c1d95", "#312e81", "#701a75"]),
        th("neon", true, "#04050b", "#080b16", "#0d1120", "#151a2e", "#232d4d", "#e6fdff", "#7d8fb8", "#ff2bd6", "#00ffd5", "#24061e", &["#86198f", "#0e7490", "#3b0764"]),
        th("ocean", true, "#040c14", "#081420", "#0d1b29", "#142637", "#21405a", "#e6f4ff", "#7fa4c0", "#0ea5e9", "#5eead4", "#021721", &["#075985", "#115e59", "#1e3a8a"]),
        th("sunset", true, "#0d0709", "#160c10", "#1e1217", "#2a1820", "#42252f", "#fff0ea", "#b38d93", "#ff5f45", "#ff8fb3", "#240d0a", &["#9a3412", "#9d174d", "#78350f"]),
        th("acid", true, "#060705", "#090b07", "#10130d", "#171b13", "#283020", "#eef5e2", "#8c9781", "#c6f432", "#62d8ff", "#0c1200", &["#3f5c00", "#0d4a52", "#5d7d06"]),
        th("cobalt", true, "#04050a", "#07080f", "#0d0f18", "#141725", "#252a40", "#eef1fb", "#8a91ad", "#4766ff", "#c9d3ea", "#ffffff", &["#1a2a9e", "#0b1240", "#3a3f5c"]),
        th("ember", true, "#070504", "#0b0806", "#14100c", "#1c1611", "#33271c", "#fbefe4", "#a4927f", "#ff6a00", "#ffc23d", "#1a0a00", &["#7a2e00", "#5c3a00", "#3d1300"]),
        th("amoled", true, "#000000", "#030304", "#0b0b0e", "#141419", "#24242c", "#f0f0f0", "#8a8a94", "#bb86fc", "#03dac6", "#1a1323", &["#1e0b3d", "#022420", "#000000"]),
        th("contrast", true, "#000000", "#000000", "#0b0b0b", "#161616", "#f2f2f2", "#ffffff", "#d0d0d0", "#ffd400", "#00e5ff", "#000000", &[]),
        th("porcelain", false, "#f3f1ee", "#ebe8e4", "#ffffff", "#f2f0ed", "#d9d4cd", "#141212", "#6f6a66", "#b3122f", "#141212", "#ffffff", &["#f6d5db", "#e7e2dc", "#fbe9d7"]),
        th("uwu", false, "#fff0f6", "#ffe3ee", "#ffffff", "#ffeef5", "#f5c3d7", "#4a2340", "#8c5f80", "#d12a74", "#7c3aed", "#ffffff", &["#ffbcd9", "#e2cfff", "#ffd9e8"]),
    ]
}

pub fn ufuk_theme() -> ThemeDef {
    th("ufuk", true, "#000000", "#050506", "#111113", "#1a1a1d", "#2a2a2e", "#f5f5f7", "#8e8e93", "#f5f5f7", "#a1a1a6", "#000000", &[])
}

/// Special backdrops with palettes independent of the standard theme.
pub fn special_themes() -> Vec<ThemeDef> {
    vec![
        th("earth", true, "#000000", "#04060a", "#0d1118", "#141a24", "#222c3c", "#f2f6fb", "#8b98ab", "#60a5fa", "#fbbf64", "#030b16", &[]),
        th("moon", true, "#000000", "#050507", "#101114", "#181a1f", "#2a2d35", "#f4f6fa", "#9095a0", "#d6deec", "#8fa1be", "#07080b", &[]),
        th("cloud", false, "#cee3f4", "#dcecf8", "#eef6fc", "#e1f0fa", "#adc8dd", "#203c54", "#435e76", "#326990", "#527fa0", "#ffffff", &[]),
    ]
}

pub fn data_dir() -> PathBuf {
    let base = dirs::config_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."));
    let dir = base.join("AmaraSuite");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn desktop_dir() -> PathBuf {
    dirs::desktop_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn default_settings() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("language".into(), Value::String(String::new()));
    m.insert("theme".into(), Value::String("graphite".into()));
    m.insert("glass".into(), Value::Bool(true));
    m.insert("live_bg".into(), Value::Bool(false));
    m.insert("visualizer".into(), Value::Bool(true));
    m.insert("immersive_active_bar".into(), Value::Bool(true));
    m.insert("active_bar_style".into(), Value::String("glass".into()));
    m.insert("moon_halftone".into(), Value::Bool(true));
    m.insert("viz_sensitivity".into(), Value::from(70));
    m.insert("particles".into(), Value::Bool(false));
    m.insert("particle_style".into(), Value::String("stars".into()));
    m.insert("uwu".into(), Value::Bool(false));
    m.insert("ufuk".into(), Value::Bool(true));
    m.insert("special_theme".into(), Value::String("ufuk".into()));
    m.insert("ufuk_shape".into(), Value::String("sphere".into()));
    m.insert("glass_box".into(), Value::Bool(true));
    m.insert("calm".into(), Value::Bool(false));
    m.insert("animations".into(), Value::Bool(true));
    m.insert("morph".into(), Value::Bool(true));
    m.insert("morph_ms".into(), Value::from(540));
    m.insert("smoothness".into(), Value::String("quality".into()));
    m.insert("font_family".into(), Value::String("auto".into()));
    m.insert("presets".into(), Value::Object(Map::new()));
    m.insert("ui_sounds".into(), Value::Bool(true));
    m.insert("ui_volume".into(), Value::from(8));
    m.insert("sound_style".into(), Value::String("new".into()));
    m.insert("dl_h264".into(), Value::Bool(true));
    m.insert("font_size".into(), Value::from(10));
    m.insert("output_dir".into(), Value::String(String::new()));
    m.insert("open_folder_after".into(), Value::Bool(false));
    m.insert("close_to_tray".into(), Value::Bool(false));
    m.insert("autostart".into(), Value::Bool(false));
    m.insert("auto_update".into(), Value::Bool(true));
    m.insert("update_checked".into(), Value::from(0));
    m.insert("system_notify".into(), Value::Bool(true));
    m.insert("ffmpeg_path".into(), Value::String(String::new()));
    m.insert("start_page".into(), Value::String("home".into()));
    m.insert("last_page".into(), Value::String("home".into()));
    m.insert("tool_use".into(), Value::Object(Map::new()));
    m.insert("pomo_work".into(), Value::from(25));
    m.insert("pomo_short".into(), Value::from(5));
    m.insert("pomo_long".into(), Value::from(15));
    m.insert("pomo_goal".into(), Value::from(4));
    m.insert("clicker_hotkey".into(), Value::String("f6".into()));
    m.insert("calc_history".into(), Value::Array(Vec::new()));
    m
}

pub struct SettingsStore {
    pub(crate) path: PathBuf,
    pub data: Map<String, Value>,
}

impl SettingsStore {
    /// Stores v4 preferences in `settings_v4.json` so existing v3.0.0 `settings.json` stays untouched.
    pub fn load() -> Self {
        let dir = data_dir();
        let path = dir.join("settings_v4.json");
        let mut data = default_settings();

        // Seed non-destructively from v3 settings.json if settings_v4.json doesn't exist yet
        let seed_path = if path.is_file() {
            Some(path.clone())
        } else {
            let v3 = dir.join("settings.json");
            if v3.is_file() { Some(v3) } else { None }
        };

        if let Some(sp) = seed_path {
            if let Ok(raw) = fs::read_to_string(&sp) {
                if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) {
                    let has_special = obj.contains_key("special_theme");
                    for (k, v) in obj {
                        if data.contains_key(&k) {
                            data.insert(k, v);
                        }
                    }
                    if !has_special {
                        let legacy_uwu = data.get("uwu").and_then(Value::as_bool).unwrap_or(false);
                        let legacy_ufuk = data.get("ufuk").and_then(Value::as_bool).unwrap_or(true);
                        let derived = if legacy_uwu {
                            "uwu"
                        } else if legacy_ufuk {
                            "ufuk"
                        } else {
                            "none"
                        };
                        data.insert("special_theme".into(), Value::String(derived.into()));
                    }
                }
            }
        }

        Self { path, data }
    }

    pub fn save(&self) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let body = serde_json::to_string_pretty(&self.data).map_err(|e| e.to_string())?;
        fs::write(&self.path, body).map_err(|e| e.to_string())
    }

    pub fn get_str(&self, key: &str) -> String {
        self.data
            .get(key)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    }

    pub fn patch(&mut self, patch: HashMap<String, Value>) -> Result<Map<String, Value>, String> {
        for (k, v) in patch {
            self.data.insert(k, v);
        }
        self.save()?;
        Ok(self.data.clone())
    }

    pub fn increment_tool_use(&mut self, tool_id: &str) {
        let entry = self
            .data
            .entry("tool_use".to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        if let Value::Object(map) = entry {
            let next = map.get(tool_id).and_then(|v| v.as_u64()).unwrap_or(0) + 1;
            map.insert(tool_id.to_string(), Value::from(next));
        }
        let _ = self.save();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_v3_contract() {
        let d = default_settings();
        assert_eq!(d["active_bar_style"], "glass");
        assert_eq!(d["moon_halftone"], true);
        assert_eq!(d.get("ufuk").and_then(Value::as_bool), Some(true));
        assert_eq!(d.get("ufuk_shape").and_then(Value::as_str), Some("sphere"));
        assert_eq!(d.get("glass_box").and_then(Value::as_bool), Some(true));
        assert_eq!(d.get("theme").and_then(Value::as_str), Some("graphite"));
    }

    #[test]
    fn has_all_15_themes_plus_ufuk() {
        assert_eq!(all_themes().len(), 15);
        assert_eq!(ufuk_theme().id, "ufuk");
        let sp = special_themes();
        assert_eq!(sp.len(), 3);
        assert_eq!(sp[0].id, "earth");
        assert_eq!(sp[1].id, "moon");
        assert_eq!(sp[2].id, "cloud");
        assert!(!sp[2].dark);
        assert_eq!(default_settings().get("special_theme").and_then(Value::as_str), Some("ufuk"));
    }
}
