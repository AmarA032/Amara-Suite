//! The setup and remove screens on Windows.
//!
//! `Amara.Suite.Setup.exe` and `uninstall.exe` are made by NSIS and keep doing the real work, silently. This is only
//! their face: they unpack a copy of this program and start it with `--setup-ui <setup.exe> <folder>` or
//! `--remove-ui <folder>` (see `windows/hooks.nsh`). Leaving with 0 means finished or cancelled. With anything else,
//! also after a crash or without WebView2, they show their own plain pages instead.
//! In-app updates run the setup with `/S` and never come here.

use crate::i18n::{load_bundle, LocaleBundle};
use crate::settings::SettingsStore;
use crate::system;
use crate::updater::is_newer;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const NAME: &str = "Amara Suite";
const EXE: &str = "amara-suite.exe";
/// Exit code that makes NSIS show its own pages.
const PLAIN_PAGES: i32 = 77;

#[derive(Debug, PartialEq)]
pub enum Job {
    Install { setup: PathBuf, folder: PathBuf },
    Remove { folder: PathBuf },
}

impl Job {
    pub fn from_args(args: &[String]) -> Option<Self> {
        match args.get(1).map(String::as_str) {
            Some("--setup-ui") => Some(Self::Install { setup: args.get(2)?.into(), folder: args.get(3)?.into() }),
            Some("--remove-ui") => Some(Self::Remove { folder: args.get(2)?.into() }),
            _ => None,
        }
    }

    /// The same signs the setup and the uninstaller have as files, here for the taskbar.
    fn icon(&self) -> Option<tauri::image::Image<'static>> {
        let png: &[u8] = match self {
            Self::Install { .. } => include_bytes!("../icons/setup.png"),
            Self::Remove { .. } => include_bytes!("../icons/remove.png"),
        };
        let img = image::load_from_memory(png).ok()?.into_rgba8();
        let (w, h) = img.dimensions();
        Some(tauri::image::Image::new_owned(img.into_raw(), w, h))
    }

    fn folder(&self) -> &Path {
        match self {
            Self::Install { folder, .. } | Self::Remove { folder } => folder,
        }
    }
}

struct Screen {
    job: Job,
    lang: String,
    shown: AtomicBool,
    busy: AtomicBool,
}

#[derive(Serialize)]
struct SetupState {
    mode: &'static str,
    kind: &'static str,
    version: &'static str,
    installed: Option<String>,
    folder: String,
    size: u64,
    data: u64,
    running: bool,
    words: LocaleBundle,
}

#[derive(Serialize)]
struct Picked {
    folder: String,
    good: bool,
}

/// Where the app keeps settings and models. Unlike `settings::data_dir` this never creates it.
fn data_folder() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("AmaraSuite"))
}

fn words(lang: &str) -> LocaleBundle {
    let mut bundle = load_bundle(lang);
    bundle.strings.retain(|key, _| key.starts_with("setup.") || key.starts_with("remove."));
    bundle
}

fn chosen_lang() -> String {
    data_folder()
        .and_then(|d| fs::read(d.join("settings_v4.json")).ok())
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .and_then(|v| v.get("language")?.as_str().map(str::to_string))
        .unwrap_or_default()
}

fn installed_version(folder: &Path) -> Option<String> {
    if !folder.join(EXE).is_file() {
        return None;
    }
    let marker = fs::read_to_string(folder.join(".amara_install")).unwrap_or_default();
    // 4.0.0 did not write the file yet.
    Some(if marker.trim().is_empty() { "4.0.0".into() } else { marker.trim().to_string() })
}

fn kind(installed: Option<&str>, version: &str) -> &'static str {
    match installed {
        None => "new",
        Some(old) if is_newer(version, old) => "upd",
        Some(old) if is_newer(old, version) => "old",
        Some(_) => "same",
    }
}

/// Windows refuses to open a running program for writing.
fn is_running(exe: &Path) -> bool {
    const SHARING_VIOLATION: i32 = 32;
    exe.is_file() && fs::OpenOptions::new().write(true).open(exe).is_err_and(|e| e.raw_os_error() == Some(SHARING_VIOLATION))
}

/// The app always gets a folder of its own, removing it must never touch other files.
fn own_folder(picked: &Path) -> PathBuf {
    if picked.file_name().is_some_and(|n| n.eq_ignore_ascii_case(NAME)) {
        picked.to_path_buf()
    } else {
        picked.join(NAME)
    }
}

/// Updates install without administrator rights, so the folder has to be writable without them.
fn can_install(folder: &Path) -> bool {
    if !folder.is_absolute() {
        return false;
    }
    let first_new = folder.ancestors().take_while(|p| !p.exists()).last().map(Path::to_path_buf);
    let test = folder.join(format!(".amara-test-{}", std::process::id()));
    let good = fs::create_dir_all(folder).is_ok() && fs::write(&test, b"").is_ok();
    let _ = fs::remove_file(&test);
    if let Some(top) = first_new {
        for made in folder.ancestors().take_while(|p| p.starts_with(&top)) {
            let _ = fs::remove_dir(made);
        }
    }
    good
}

fn folder_size(folder: &Path) -> u64 {
    jwalk::WalkDir::new(folder)
        .skip_hidden(false)
        .into_iter()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

fn desktop_shortcut() -> Option<PathBuf> {
    dirs::desktop_dir().map(|d| d.join(format!("{NAME}.lnk")))
}

fn wait_until(limit: Duration, ready: impl Fn() -> bool) -> bool {
    let end = Instant::now() + limit;
    while !ready() {
        if Instant::now() > end {
            return false;
        }
        std::thread::sleep(Duration::from_millis(80));
    }
    true
}

/// The screens say beforehand that Amara will be closed. NSIS would ask it politely through Windows, and since Amara may
/// only go to the tray, that took up to a minute and sometimes failed.
fn close_app(folder: &Path) {
    let exe = folder.join(EXE);
    if is_running(&exe) {
        // With everything it has started, like FFmpeg.
        let _ = Command::new("taskkill.exe").args(["/F", "/T", "/IM", EXE]).creation_flags(crate::ffmpeg::CREATE_NO_WINDOW).status();
        wait_until(Duration::from_secs(10), || !is_running(&exe));
    }
}

fn install(setup: &Path, folder: &Path, shortcut: bool) -> Result<(), String> {
    if !can_install(folder) {
        return Err(format!("No access to {}", folder.display()));
    }
    close_app(folder);
    let link = desktop_shortcut();
    // Somebody who deleted the shortcut does not want it back with every new version.
    let keep_link = if installed_version(folder).is_some() { link.as_ref().is_some_and(|l| l.exists()) } else { shortcut };
    let marker = folder.join(".amara_install");
    let before = fs::read(&marker).ok();
    let _ = fs::remove_file(&marker);
    let status = Command::new(setup)
        .raw_arg("/S")
        // NSIS wants this one last and without quotes, also with spaces in it.
        .raw_arg(format!("/D={}", folder.display()))
        .current_dir(std::env::temp_dir())
        .status();
    let written = fs::read_to_string(&marker).unwrap_or_default();
    if !status.as_ref().is_ok_and(|s| s.success()) || written.trim() != VERSION || !folder.join(EXE).is_file() {
        if let (false, Some(before)) = (marker.exists(), before) {
            let _ = fs::write(&marker, before);
        }
        return Err(format!("Setup ended with {status:?}"));
    }
    if let (false, Some(link)) = (keep_link, link) {
        let _ = fs::remove_file(link);
    }
    Ok(())
}

fn remove(folder: &Path, data: bool) -> Result<(), String> {
    close_app(folder);
    let uninstaller = folder.join("uninstall.exe");
    let mut command = Command::new(&uninstaller);
    command.raw_arg("/S");
    if data {
        command.raw_arg("/DELETEAPPDATA");
    }
    command.current_dir(std::env::temp_dir()).spawn().map_err(|e| e.to_string())?;
    // It goes on in a copy of itself, so its own end says nothing. The files are gone when it is done.
    if !wait_until(Duration::from_secs(90), || !uninstaller.exists() && !folder.join(EXE).exists()) {
        return Err("The app is still there".into());
    }
    if let (true, Some(own)) = (data, data_folder()) {
        if !wait_until(Duration::from_secs(120), || !own.exists()) {
            return Err(format!("{} is still there", own.display()));
        }
    }
    Ok(())
}

#[tauri::command(async)]
fn setup_state(screen: State<'_, Screen>) -> SetupState {
    let folder = screen.job.folder();
    let installed = installed_version(folder);
    let removing = matches!(screen.job, Job::Remove { .. });
    SetupState {
        mode: if removing { "remove" } else { "install" },
        kind: kind(installed.as_deref(), VERSION),
        version: VERSION,
        folder: folder.display().to_string(),
        size: std::env::current_exe().and_then(fs::metadata).map(|m| m.len()).unwrap_or(0),
        data: if removing { data_folder().map(|d| folder_size(&d)).unwrap_or(0) } else { 0 },
        running: is_running(&folder.join(EXE)),
        words: words(&screen.lang),
        installed,
    }
}

#[tauri::command(async)]
fn setup_words(lang: String) -> LocaleBundle {
    words(&lang)
}

#[tauri::command]
fn setup_show(window: WebviewWindow, screen: State<'_, Screen>) {
    screen.shown.store(true, Ordering::SeqCst);
    let _ = window.show();
    let _ = window.set_focus();
}

#[tauri::command(async)]
fn setup_folder(app: AppHandle, window: WebviewWindow, start: String) -> Option<Picked> {
    let start = Path::new(&start).ancestors().skip(1).find(|p| p.is_dir()).map(Path::to_path_buf).unwrap_or_default();
    let picked = app.dialog().file().set_parent(&window).set_directory(start).blocking_pick_folder()?.into_path().ok()?;
    let folder = own_folder(&picked);
    Some(Picked { good: can_install(&folder), folder: folder.display().to_string() })
}

#[tauri::command(async)]
fn setup_install(screen: State<'_, Screen>, folder: String, shortcut: bool) -> Result<(), String> {
    let Job::Install { setup, .. } = &screen.job else { return Err("Not a setup".into()) };
    screen.busy.store(true, Ordering::SeqCst);
    let result = install(setup, Path::new(&folder), shortcut);
    screen.busy.store(false, Ordering::SeqCst);
    result
}

#[tauri::command(async)]
fn setup_remove(screen: State<'_, Screen>, data: bool) -> Result<(), String> {
    let Job::Remove { folder } = &screen.job else { return Err("Nothing to remove".into()) };
    screen.busy.store(true, Ordering::SeqCst);
    let result = remove(folder, data);
    screen.busy.store(false, Ordering::SeqCst);
    result
}

#[tauri::command(async)]
fn setup_leave(app: AppHandle, window: WebviewWindow, screen: State<'_, Screen>, open: bool, folder: String, lang: String) {
    let exe = Path::new(&folder).join(EXE);
    if matches!(screen.job, Job::Install { .. }) && exe.is_file() && lang != load_bundle(&screen.lang).lang {
        let _ = SettingsStore::load().patch(HashMap::from([("language".to_string(), Value::String(lang))]));
    }
    if open && Command::new(&exe).current_dir(&folder).spawn().is_ok() {
        // The same sky comes up in the app, so stay until it is there.
        std::thread::sleep(Duration::from_millis(900));
    }
    let _ = window.hide();
    app.exit(0);
}

#[tauri::command]
fn setup_classic(app: AppHandle) {
    app.exit(PLAIN_PAGES);
}

pub fn run(job: Job, context: tauri::Context) -> ! {
    if tauri::webview_version().is_err() {
        std::process::exit(PLAIN_PAGES);
    }
    // Next to this copy, in the temporary folder that NSIS deletes afterwards.
    let view = std::env::current_exe().ok().and_then(|p| Some(p.parent()?.join("view"))).unwrap_or_else(std::env::temp_dir);
    let icon = job.icon();
    let screen = Screen { job, lang: chosen_lang(), shown: AtomicBool::new(false), busy: AtomicBool::new(false) };
    let app = tauri::Builder::default()
        .manage(screen)
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("setup.html".into()))
                .title(NAME)
                .inner_size(880.0, 560.0)
                .resizable(false)
                .maximizable(false)
                .decorations(false)
                .center()
                .visible(false)
                .background_color(tauri::window::Color(0, 0, 0, 255))
                .data_directory(view)
                .build()?;
            if let Some(icon) = icon { let _ = window.set_icon(icon); }
            if let Ok(hwnd) = window.hwnd() {
                system::apply_window_frame_style(hwnd.0 as isize, "#000000", true, true);
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(30));
                if !handle.state::<Screen>().shown.load(Ordering::SeqCst) {
                    handle.exit(PLAIN_PAGES);
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<Screen>().busy.load(Ordering::SeqCst) {
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            setup_state, setup_words, setup_show, setup_folder, setup_install, setup_remove, setup_leave, setup_classic
        ])
        .build(context);
    std::process::exit(app.map(|app| app.run_return(|_, _| {})).unwrap_or(PLAIN_PAGES))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn only_the_two_switches_open_the_screens() {
        assert_eq!(Job::from_args(&args(&["amara-suite.exe"])), None);
        assert_eq!(Job::from_args(&args(&["amara-suite.exe", "C:\\a.mp4"])), None);
        assert_eq!(Job::from_args(&args(&["amara-suite.exe", "--tray"])), None);
        assert_eq!(Job::from_args(&args(&["x", "--setup-ui", "C:\\Setup.exe"])), None);
        assert_eq!(
            Job::from_args(&args(&["x", "--setup-ui", "C:\\a b\\Setup.exe", "D:\\Amara Suite"])),
            Some(Job::Install { setup: "C:\\a b\\Setup.exe".into(), folder: "D:\\Amara Suite".into() })
        );
        assert_eq!(Job::from_args(&args(&["x", "--remove-ui", "D:\\Amara Suite"])), Some(Job::Remove { folder: "D:\\Amara Suite".into() }));
    }

    #[test]
    fn setup_and_remove_have_their_own_icons() {
        let icon = |job: Job| { let i = job.icon().unwrap(); (i.width(), i.height(), i.rgba().to_vec()) };
        let install = icon(Job::Install { setup: "a".into(), folder: "b".into() });
        let remove = icon(Job::Remove { folder: "b".into() });
        assert_eq!((install.0, install.1, remove.0, remove.1), (256, 256, 256, 256));
        assert_ne!(install.2, remove.2);
    }

    #[test]
    fn setup_knows_what_is_there() {
        assert_eq!(kind(None, "4.0.4"), "new");
        assert_eq!(kind(Some("4.0.3"), "4.0.4"), "upd");
        assert_eq!(kind(Some("4.0.4"), "4.0.4"), "same");
        assert_eq!(kind(Some("4.1.0"), "4.0.4"), "old");
    }

    #[test]
    fn the_app_gets_its_own_folder() {
        assert_eq!(own_folder(Path::new("D:\\Programs")), Path::new("D:\\Programs\\Amara Suite"));
        assert_eq!(own_folder(Path::new("D:\\amara suite")), Path::new("D:\\amara suite"));
        assert_eq!(own_folder(Path::new("D:\\")), Path::new("D:\\Amara Suite"));
    }

    #[test]
    fn trying_a_folder_leaves_nothing_behind() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("new one").join(NAME);
        assert!(can_install(&folder));
        assert!(!root.path().join("new one").exists());
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("mine.txt"), "x").unwrap();
        assert!(can_install(&folder));
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        assert!(!can_install(Path::new("relative")));
        // A file is in the way.
        assert!(!can_install(&folder.join("mine.txt").join(NAME)));
    }

    #[test]
    fn versions_and_running_programs_are_seen() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(installed_version(root.path()), None);
        fs::write(root.path().join(EXE), "x").unwrap();
        assert_eq!(installed_version(root.path()).as_deref(), Some("4.0.0"));
        fs::write(root.path().join(".amara_install"), "4.0.3\r\n").unwrap();
        assert_eq!(installed_version(root.path()).as_deref(), Some("4.0.3"));
        assert!(!is_running(&root.path().join(EXE)));
        assert!(is_running(&std::env::current_exe().unwrap()));
    }

    #[test]
    fn every_language_has_all_the_words() {
        let count = words("en").strings.len();
        assert!(count >= 38);
        for lang in words("en").available {
            let own: HashMap<String, String> = serde_json::from_str(&fs::read_to_string(format!("../../locales/{}.json", lang.code)).unwrap()).unwrap();
            assert_eq!(own.keys().filter(|k| k.starts_with("setup.") || k.starts_with("remove.")).count(), count, "{}", lang.code);
        }
    }
}
