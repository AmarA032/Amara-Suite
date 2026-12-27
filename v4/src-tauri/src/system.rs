//! Windows desktop & OS integration — pure Win32 FFI (zero extra crates):
//! - Login autostart (`HKCU\...\Run` + Task Manager `StartupApproved\Run` parity with `amara/autostart.py`)
//! - Post-job power actions (`WhenDone`: sleep, shutdown, abort shutdown)
//! - Non-blocking native background toast notification (injection-safe via env vars)

use std::env;
use std::path::Path;

#[cfg(target_os = "windows")]
use crate::ffmpeg::CREATE_NO_WINDOW;

#[cfg(target_os = "windows")]
const RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
#[cfg(target_os = "windows")]
const APPROVED_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
#[cfg(target_os = "windows")]
const VALUE_NAME: &str = "AmaraSuiteV4";

pub fn build_autostart_command(exe_path: &Path, start_in_tray: bool) -> String {
    let p = exe_path.to_string_lossy().replace('"', "");
    if start_in_tray {
        format!("\"{p}\" --tray")
    } else {
        format!("\"{p}\"")
    }
}

/// Windows Task Manager disables startup items by writing an odd status byte (`0x03`, `0x05`, etc.)
/// into `Explorer\StartupApproved\Run` without deleting the `Run` value.
pub fn is_approved_enabled(bytes: &[u8]) -> bool {
    match bytes.first().copied() {
        None => true,
        Some(b) => b % 2 == 0,
    }
}

pub fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Extract existing local file paths passed on the CLI (ignoring flags like `--tray`).
pub fn extract_cli_files(args: &[String]) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter(|a| Path::new(a).is_file())
        .cloned()
        .collect()
}

#[cfg(target_os = "windows")]
mod win_ffi {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    pub type HKEY = isize;
    pub const HKEY_CURRENT_USER: HKEY = -2147483647isize; // 0x80000001
    pub const KEY_READ: u32 = 0x20019;
    pub const KEY_SET_VALUE: u32 = 0x0002;
    pub const REG_SZ: u32 = 1;
    pub const REG_BINARY: u32 = 3;

    #[link(name = "advapi32")]
    extern "system" {
        pub fn RegOpenKeyExW(
            hkey: HKEY,
            subkey: *const u16,
            options: u32,
            sam: u32,
            result: *mut HKEY,
        ) -> i32;
        pub fn RegCreateKeyExW(
            hkey: HKEY,
            subkey: *const u16,
            reserved: u32,
            class: *const u16,
            options: u32,
            sam: u32,
            security: *const u8,
            result: *mut HKEY,
            disposition: *mut u32,
        ) -> i32;
        pub fn RegQueryValueExW(
            hkey: HKEY,
            name: *const u16,
            reserved: *mut u32,
            kind: *mut u32,
            data: *mut u8,
            len: *mut u32,
        ) -> i32;
        pub fn RegSetValueExW(
            hkey: HKEY,
            name: *const u16,
            reserved: u32,
            kind: u32,
            data: *const u8,
            len: u32,
        ) -> i32;
        pub fn RegDeleteValueW(hkey: HKEY, name: *const u16) -> i32;
        pub fn RegCloseKey(hkey: HKEY) -> i32;
    }

    #[link(name = "powrprof")]
    extern "system" {
        pub fn SetSuspendState(hibernate: u8, force: u8, wakeup_events_disabled: u8) -> u8;
    }

    #[link(name = "dwmapi")]
    extern "system" {
        pub fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const std::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        pub fn SetWindowPos(
            hwnd: isize,
            hwnd_insert_after: isize,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
        pub fn GetWindowLongPtrW(hwnd: isize, n_index: i32) -> isize;
        pub fn SetWindowLongPtrW(hwnd: isize, n_index: i32, dw_new_long: isize) -> isize;
        pub fn SetLayeredWindowAttributes(hwnd: isize, cr_key: u32, b_alpha: u8, dw_flags: u32) -> i32;
        pub fn IsWindow(hwnd: isize) -> i32;
    }

    pub fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    pub fn read_reg_raw(subkey: &str, name: &str) -> Option<(u32, Vec<u8>)> {
        unsafe {
            let mut hk: HKEY = 0;
            let sk = to_wide(subkey);
            if RegOpenKeyExW(HKEY_CURRENT_USER, sk.as_ptr(), 0, KEY_READ, &mut hk) != 0 {
                return None;
            }
            let nm = to_wide(name);
            let mut kind: u32 = 0;
            let mut len: u32 = 0;
            let st = RegQueryValueExW(hk, nm.as_ptr(), ptr::null_mut(), &mut kind, ptr::null_mut(), &mut len);
            if st != 0 || len == 0 {
                RegCloseKey(hk);
                return None;
            }
            let mut buf = vec![0u8; len as usize];
            let st2 = RegQueryValueExW(hk, nm.as_ptr(), ptr::null_mut(), &mut kind, buf.as_mut_ptr(), &mut len);
            RegCloseKey(hk);
            if st2 != 0 {
                return None;
            }
            buf.truncate(len as usize);
            Some((kind, buf))
        }
    }

    pub fn read_reg_string(subkey: &str, name: &str) -> Option<String> {
        let (kind, buf) = read_reg_raw(subkey, name)?;
        if kind != REG_SZ || buf.len() < 2 {
            return None;
        }
        let u16s: Vec<u16> = buf
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .take_while(|&w| w != 0)
            .collect();
        Some(String::from_utf16_lossy(&u16s))
    }

    pub fn write_reg_raw(subkey: &str, name: &str, kind: u32, data: &[u8]) -> Result<(), String> {
        unsafe {
            let mut hk: HKEY = 0;
            let sk = to_wide(subkey);
            let rc = RegCreateKeyExW(
                HKEY_CURRENT_USER,
                sk.as_ptr(),
                0,
                ptr::null(),
                0,
                KEY_SET_VALUE,
                ptr::null(),
                &mut hk,
                ptr::null_mut(),
            );
            if rc != 0 {
                return Err(format!("RegCreateKeyExW failed ({rc})"));
            }
            let nm = to_wide(name);
            let wr = RegSetValueExW(hk, nm.as_ptr(), 0, kind, data.as_ptr(), data.len() as u32);
            RegCloseKey(hk);
            if wr != 0 {
                return Err(format!("RegSetValueExW failed ({wr})"));
            }
            Ok(())
        }
    }

    pub fn delete_reg_value(subkey: &str, name: &str) {
        unsafe {
            let mut hk: HKEY = 0;
            let sk = to_wide(subkey);
            if RegOpenKeyExW(HKEY_CURRENT_USER, sk.as_ptr(), 0, KEY_SET_VALUE, &mut hk) == 0 {
                let nm = to_wide(name);
                RegDeleteValueW(hk, nm.as_ptr());
                RegCloseKey(hk);
            }
        }
    }
}

pub fn get_autostart() -> bool {
    #[cfg(target_os = "windows")]
    {
        if win_ffi::read_reg_string(RUN_SUBKEY, VALUE_NAME).is_none() {
            return false;
        }
        if let Some((_, bytes)) = win_ffi::read_reg_raw(APPROVED_SUBKEY, VALUE_NAME) {
            return is_approved_enabled(&bytes);
        }
        true
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

pub fn set_autostart(enabled: bool, start_in_tray: bool) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        if !enabled {
            win_ffi::delete_reg_value(RUN_SUBKEY, VALUE_NAME);
            return Ok(false);
        }
        let exe = env::current_exe().map_err(|e| e.to_string())?;
        let cmd = build_autostart_command(&exe, start_in_tray);
        let wide = win_ffi::to_wide(&cmd);
        let bytes: Vec<u8> = wide.iter().flat_map(|w| w.to_le_bytes()).collect();
        win_ffi::write_reg_raw(RUN_SUBKEY, VALUE_NAME, win_ffi::REG_SZ, &bytes)?;

        // Re-enable in StartupApproved in case user previously toggled it off in Task Manager
        let approved = [0x02u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let _ = win_ffi::write_reg_raw(APPROVED_SUBKEY, VALUE_NAME, win_ffi::REG_BINARY, &approved);
        Ok(true)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (enabled, start_in_tray);
        Ok(false)
    }
}

/// Keep the registered autostart executable path fresh if the user moves `amara-suite.exe`.
pub fn sync_autostart_if_enabled(want_enabled: bool, start_in_tray: bool) -> bool {
    #[cfg(target_os = "windows")]
    {
        if !want_enabled {
            return false;
        }
        if !get_autostart() {
            // Respect user disabling it externally via Windows Task Manager / Settings
            return false;
        }
        if let Ok(exe) = env::current_exe() {
            let expected = build_autostart_command(&exe, start_in_tray);
            let current = win_ffi::read_reg_string(RUN_SUBKEY, VALUE_NAME).unwrap_or_default();
            if current != expected {
                let _ = set_autostart(true, start_in_tray);
            }
        }
        true
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (want_enabled, start_in_tray);
        false
    }
}

/// Trigger system sleep or shutdown (`action`: `"sleep" | "shutdown" | "abort_shutdown"`).
pub fn execute_power_action(action: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        match action {
            "sleep" => {
                let ok = unsafe { win_ffi::SetSuspendState(0, 0, 0) };
                if ok == 0 {
                    return Err("Windows sleep request failed.".into());
                }
                Ok(())
            }
            "shutdown" => {
                let st = std::process::Command::new("shutdown.exe")
                    .args(["/s", "/t", "5", "/c", "Amara Suite: All tasks finished."])
                    .creation_flags(CREATE_NO_WINDOW)
                    .status()
                    .map_err(|e| e.to_string())?;
                if !st.success() {
                    return Err(format!("shutdown.exe exited with {:?}", st.code()));
                }
                Ok(())
            }
            "abort_shutdown" => {
                let _ = std::process::Command::new("shutdown.exe")
                    .args(["/a"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .status();
                Ok(())
            }
            _ => Ok(()),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        match action {
            "sleep" => {
                let st = std::process::Command::new("systemctl")
                    .arg("suspend")
                    .status()
                    .map_err(|e| e.to_string())?;
                if !st.success() {
                    return Err(format!("systemctl suspend exited with {:?}", st.code()));
                }
                Ok(())
            }
            "shutdown" => {
                let st = std::process::Command::new("systemctl")
                    .arg("poweroff")
                    .status()
                    .map_err(|e| e.to_string())?;
                if !st.success() {
                    return Err(format!("systemctl poweroff exited with {:?}", st.code()));
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }
}

/// Fire-and-forget native Windows toast notification (passes escaped text via env vars).
pub fn send_system_notification(title: &str, body: &str) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let t_xml = xml_escape(title);
        let b_xml = xml_escape(body);
        std::thread::spawn(move || {
            let script = r#"
$ErrorActionPreference = 'SilentlyContinue'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = "<toast><visual><binding template='ToastText02'><text id='1'>$env:AMARA_NT_TITLE</text><text id='2'>$env:AMARA_NT_BODY</text></binding></visual></toast>"
$doc = New-Object Windows.Data.Xml.Dom.XmlDocument
$doc.LoadXml($xml)
$toast = New-Object Windows.UI.Notifications.ToastNotification $doc
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Amara Suite').Show($toast)
"#;
            let _ = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
                .env("AMARA_NT_TITLE", t_xml)
                .env("AMARA_NT_BODY", b_xml)
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        });
    }
    #[cfg(not(target_os = "windows"))]
    {
        let t = title.to_string();
        let b = body.to_string();
        std::thread::spawn(move || {
            let _ = std::process::Command::new("notify-send")
                .args(["-a", "Amara Suite", &t, &b])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        });
    }
}

/// Parse `#RRGGBB` (or `#RGB`) into a Win32 `COLORREF` (`0x00BBGGRR`), defaulting to pure black.
pub fn parse_hex_colorref(hex: &str) -> u32 {
    let s = hex.trim().trim_start_matches('#');
    let (r, g, b) = if s.len() == 6 {
        let r = u8::from_str_radix(&s[0..2], 16).unwrap_or(0);
        let g = u8::from_str_radix(&s[2..4], 16).unwrap_or(0);
        let b = u8::from_str_radix(&s[4..6], 16).unwrap_or(0);
        (r, g, b)
    } else if s.len() == 3 {
        let r = u8::from_str_radix(&s[0..1], 16).unwrap_or(0) * 17;
        let g = u8::from_str_radix(&s[1..2], 16).unwrap_or(0) * 17;
        let b = u8::from_str_radix(&s[2..3], 16).unwrap_or(0) * 17;
        (r, g, b)
    } else {
        (0, 0, 0)
    };
    ((b as u32) << 16) | ((g as u32) << 8) | (r as u32)
}

/// Apply Windows 11 DWM rounded corners and match the outer border/caption to the active theme
/// background color (`0x00000000` on pure-black themes) so no grey 1px system rim appears.
pub fn apply_window_frame_style(hwnd: isize, bg_hex: &str, is_dark: bool, flush_frame: bool) {
    #[cfg(target_os = "windows")]
    unsafe {
        const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
        const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
        const DWMWA_BORDER_COLOR: u32 = 34;
        const DWMWA_CAPTION_COLOR: u32 = 35;
        const DWMWCP_ROUND: u32 = 2;
        const SWP_FLUSH: u32 = 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020;

        let dark: u32 = if is_dark { 1 } else { 0 };
        let corner: u32 = DWMWCP_ROUND;
        let colorref: u32 = parse_hex_colorref(bg_hex);

        let _ = win_ffi::DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            (&dark as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        let _ = win_ffi::DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            (&corner as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        let _ = win_ffi::DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            (&colorref as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        let _ = win_ffi::DwmSetWindowAttribute(
            hwnd,
            DWMWA_CAPTION_COLOR,
            (&colorref as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        if flush_frame {
            let _ = win_ffi::SetWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_FLUSH);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (hwnd, bg_hex, is_dark, flush_frame);
    }
}

/// Set a hidden Windows window to 0% alpha via `WS_EX_LAYERED` right before `show()` so it never
/// flashes onto the screen abruptly at 100% opacity.
pub fn prepare_window_fade_in(hwnd: isize) {
    #[cfg(target_os = "windows")]
    unsafe {
        const GWL_EXSTYLE: i32 = -20;
        const WS_EX_LAYERED: isize = 0x0008_0000;
        const LWA_ALPHA: u32 = 0x0000_0002;
        let ex = win_ffi::GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if (ex & WS_EX_LAYERED) == 0 {
            let _ = win_ffi::SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | WS_EX_LAYERED);
        }
        let _ = win_ffi::SetLayeredWindowAttributes(hwnd, 0, 0, LWA_ALPHA);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = hwnd;
    }
}

/// Smoothly ramp window opacity from 0 -> 255 using cubic ease-out on a dedicated lightweight thread,
/// then strip `WS_EX_LAYERED` once fully opaque so DWM & WebGL2 run with zero layered overhead.
pub fn animate_window_fade_in(hwnd: isize, duration_ms: u64) {
    #[cfg(target_os = "windows")]
    {
        let dur_ms = duration_ms.clamp(60, 600);
        std::thread::spawn(move || unsafe {
            const GWL_EXSTYLE: i32 = -20;
            const WS_EX_LAYERED: isize = 0x0008_0000;
            const LWA_ALPHA: u32 = 0x0000_0002;
            const SWP_FLUSH: u32 = 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020;

            let start = std::time::Instant::now();
            let dur_s = (dur_ms as f64) / 1000.0;
            let mut last_alpha: u8 = 0;

            loop {
                if win_ffi::IsWindow(hwnd) == 0 {
                    return;
                }
                let t = (start.elapsed().as_secs_f64() / dur_s).clamp(0.0, 1.0);
                // Cubic ease-out: quick responsive lift, feather-soft settle
                let eased = 1.0 - (1.0 - t).powi(3);
                let alpha = (eased * 255.0).round().clamp(0.0, 255.0) as u8;
                if alpha != last_alpha {
                    let _ = win_ffi::SetLayeredWindowAttributes(hwnd, 0, alpha, LWA_ALPHA);
                    last_alpha = alpha;
                }
                if t >= 1.0 {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(7));
            }

            if win_ffi::IsWindow(hwnd) != 0 {
                let _ = win_ffi::SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
                let ex = win_ffi::GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                if (ex & WS_EX_LAYERED) != 0 {
                    let _ = win_ffi::SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex & !WS_EX_LAYERED);
                    let _ = win_ffi::SetWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_FLUSH);
                }
            }
        });
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (hwnd, duration_ms);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colorref_converts_rgb_hex_to_win32_bgr() {
        assert_eq!(parse_hex_colorref("#000000"), 0x0000_0000);
        assert_eq!(parse_hex_colorref("#f3f1ee"), 0x00EE_F1F3);
        assert_eq!(parse_hex_colorref("#fff0f6"), 0x00F6_F0FF);
        assert_eq!(parse_hex_colorref("#0f8"), 0x0088_FF00);
        assert_eq!(parse_hex_colorref("invalid"), 0x0000_0000);
    }

    #[test]
    fn autostart_command_quotes_spaces_and_tray_flag() {
        let p = Path::new(r"C:\Program Files\Amara Suite\amara-suite.exe");
        assert_eq!(
            build_autostart_command(p, true),
            "\"C:\\Program Files\\Amara Suite\\amara-suite.exe\" --tray"
        );
        assert_eq!(
            build_autostart_command(p, false),
            "\"C:\\Program Files\\Amara Suite\\amara-suite.exe\""
        );
    }

    #[test]
    fn startup_approved_detects_task_manager_disable() {
        assert!(is_approved_enabled(&[]));
        assert!(is_approved_enabled(&[0x02, 0, 0, 0]));
        assert!(is_approved_enabled(&[0x06, 0, 0, 0]));
        assert!(!is_approved_enabled(&[0x03, 0, 0, 0]));
        assert!(!is_approved_enabled(&[0x05, 0, 0, 0]));
    }

    #[test]
    fn xml_escape_sanitizes_toast_payload() {
        assert_eq!(
            xml_escape("Done <clip> & \"ok\" '1'"),
            "Done &lt;clip&gt; &amp; &quot;ok&quot; &apos;1&apos;"
        );
    }
}
