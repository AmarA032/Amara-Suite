use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize)]
pub struct LangOption {
    pub code: &'static str,
    pub label: &'static str,
    pub rtl: bool,
}

pub const LANGUAGES: &[LangOption] = &[
    LangOption { code: "en", label: "English", rtl: false },
    LangOption { code: "tr", label: "Türkçe", rtl: false },
    LangOption { code: "de", label: "Deutsch", rtl: false },
    LangOption { code: "es", label: "Español", rtl: false },
    LangOption { code: "fr", label: "Français", rtl: false },
    LangOption { code: "ru", label: "Русский", rtl: false },
    LangOption { code: "ar", label: "العربية", rtl: true },
    LangOption { code: "ja", label: "日本語", rtl: false },
    LangOption { code: "ko", label: "한국어", rtl: false },
    LangOption { code: "zh", label: "中文", rtl: false },
];

fn raw_locale_json(code: &str) -> &'static str {
    match code {
        "ar" => include_str!("../../../locales/ar.json"),
        "de" => include_str!("../../../locales/de.json"),
        "es" => include_str!("../../../locales/es.json"),
        "fr" => include_str!("../../../locales/fr.json"),
        "ja" => include_str!("../../../locales/ja.json"),
        "ko" => include_str!("../../../locales/ko.json"),
        "ru" => include_str!("../../../locales/ru.json"),
        "tr" => include_str!("../../../locales/tr.json"),
        "zh" => include_str!("../../../locales/zh.json"),
        _ => include_str!("../../../locales/en.json"),
    }
}

pub fn detect_system_lang() -> &'static str {
    let raw = sys_locale::get_locale().unwrap_or_else(|| "en".to_string());
    let prefix = raw
        .split(['-', '_'])
        .next()
        .unwrap_or("en")
        .to_ascii_lowercase();
    for l in LANGUAGES {
        if l.code == prefix {
            return l.code;
        }
    }
    "en"
}

pub fn resolve_lang(requested: &str) -> &'static str {
    let req = requested.trim().to_ascii_lowercase();
    if req.is_empty() {
        return detect_system_lang();
    }
    for l in LANGUAGES {
        if l.code == req {
            return l.code;
        }
    }
    "en"
}

#[derive(Debug, Serialize)]
pub struct LocaleBundle {
    pub lang: String,
    pub rtl: bool,
    pub strings: HashMap<String, String>,
    pub available: Vec<LangOption>,
}

pub fn load_bundle(requested: &str) -> LocaleBundle {
    let code = resolve_lang(requested);
    // Start with English fallback so missing keys never break UI text
    let mut strings: HashMap<String, String> =
        serde_json::from_str(raw_locale_json("en")).unwrap_or_default();
    if code != "en" {
        if let Ok(overlay) = serde_json::from_str::<HashMap<String, String>>(raw_locale_json(code)) {
            strings.extend(overlay);
        }
    }
    let rtl = LANGUAGES.iter().find(|l| l.code == code).map(|l| l.rtl).unwrap_or(false);
    LocaleBundle {
        lang: code.to_string(),
        rtl,
        strings,
        available: LANGUAGES.to_vec(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_10_embedded_locales_parse_cleanly() {
        assert_eq!(LANGUAGES.len(), 10);
        for lang in LANGUAGES {
            let map: HashMap<String, String> = serde_json::from_str(raw_locale_json(lang.code))
                .unwrap_or_else(|e| panic!("Locale {} failed to parse: {}", lang.code, e));
            assert!(
                map.len() > 1000,
                "Locale {} unexpectedly small: {} keys",
                lang.code,
                map.len()
            );
            assert!(map.contains_key("home.ask"), "Locale {} missing home.ask", lang.code);
            assert!(map.contains_key("nav.compress"), "Locale {} missing nav.compress", lang.code);
        }
    }

    #[test]
    fn arabic_is_rtl() {
        assert!(load_bundle("ar").rtl);
        assert!(!load_bundle("tr").rtl);
        assert!(!load_bundle("en").rtl);
    }
}
