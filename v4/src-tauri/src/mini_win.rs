//! A no-activate tool window owned by the existing Windows UI thread.
//! No WebView, timer, polling loop or separate message pump.
use super::*;
use std::ptr::{null, null_mut};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM},
        Graphics::Gdi::*,
        System::LibraryLoader::GetModuleHandleW,
        UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
    },
};

struct Bar {
    handle: isize,
    app: AppHandle,
    view: MiniView,
}
static BAR: Mutex<Option<Bar>> = Mutex::new(None);
const CLASS: *const u16 = w!("AmaraSuite.MiniProgress");
const REDRAW: u32 = WM_APP + 32;
const DISMISS: u32 = WM_APP + 31;

fn placement(work: RECT, dpi: u32) -> RECT {
    let px = |v| (v * dpi as i32 + 48) / 96;
    let right = work.right;
    let bottom = work.bottom;
    RECT {
        left: right - px(248),
        top: bottom - px(76),
        right,
        bottom,
    }
}

unsafe fn position(window: HWND, anchor: HWND) -> bool {
    let monitor = MonitorFromWindow(anchor, MONITOR_DEFAULTTONEAREST);
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if GetMonitorInfoW(monitor, &mut info) == 0 {
        return false;
    }
    let r = placement(info.rcWork, GetDpiForWindow(anchor).max(96));
    SetWindowPos(
        window,
        HWND_TOPMOST,
        r.left,
        r.top,
        r.right - r.left,
        r.bottom - r.top,
        SWP_NOACTIVATE,
    ) != 0
}

pub fn present(app: &AppHandle, mut view: MiniView, enter: bool) -> Result<(), String> {
    view.pct = view.pct.min(100);
    if !enter {
        let mut lock = BAR.lock().unwrap();
        let Some(bar) = lock.as_mut() else {
            return Ok(());
        };
        if view.countdown && !bar.view.countdown {
            CANCELLED.store(false, Ordering::Release);
        }
        if bar.view != view {
            bar.view = view;
            unsafe {
                PostMessageW(bar.handle as HWND, REDRAW, 0, 0);
            }
        }
        return Ok(());
    }
    if BAR.lock().unwrap().is_some() {
        return Err("Mini window already open".into());
    }
    let main = app
        .get_webview_window("main")
        .ok_or("Missing main window")?;
    let anchor = main.hwnd().map_err(|e| e.to_string())?.0 as HWND;
    unsafe {
        let instance = GetModuleHandleW(null());
        let class = WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            lpszClassName: CLASS,
            hCursor: LoadCursorW(null_mut(), IDC_ARROW),
            ..Default::default()
        };
        // Re-entry reuses the registered class.
        RegisterClassW(&class);
        let window = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST,
            CLASS,
            w!("Amara Suite"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );
        if window.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        *BAR.lock().unwrap() = Some(Bar {
            handle: window as isize,
            app: app.clone(),
            view,
        });
        let ready = position(window, anchor) && redraw(window);
        if ready {
            ShowWindow(window, SW_SHOWNOACTIVATE);
        }
        if !ready || IsWindowVisible(window) == 0 || main.hide().is_err() {
            BAR.lock().unwrap().take();
            DestroyWindow(window);
            return Err("Could not switch to mini mode".into());
        }
    }
    crate::set_effects_paused(app, true);
    Ok(())
}

pub fn dismiss(app: &AppHandle) {
    let old = BAR.lock().unwrap().take();
    if let Some(bar) = old {
        unsafe {
            PostMessageW(bar.handle as HWND, DISMISS, 0, 0);
        }
        let _ = app.emit("mini-restored", ());
    }
}

pub fn progress(ev: &JobProgressEvent) {
    let mut guard = BAR.lock().unwrap();
    let Some(bar) = guard.as_mut() else {
        return;
    };
    if bar.view.job_id.as_deref() != Some(ev.job_id.as_str()) {
        return;
    }
    let pct = ev.pct.round().clamp(0., 100.) as u8;
    if bar.view.pct == pct {
        return;
    }
    bar.view.pct = pct;
    unsafe {
        PostMessageW(bar.handle as HWND, REDRAW, 0, 0);
    }
}

unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => return MA_NOACTIVATE as LRESULT,
        WM_ERASEBKGND => return 1,
        DISMISS => {
            DestroyWindow(hwnd);
            return 0;
        }
        WM_DISPLAYCHANGE | WM_DPICHANGED | WM_SETTINGCHANGE => {
            if IsWindowVisible(hwnd) != 0 {
                position(hwnd, hwnd);
                redraw(hwnd);
            }
            return 0;
        }
        REDRAW => {
            redraw(hwnd);
            return 0;
        }
        WM_CLOSE | WM_LBUTTONUP => {
            let current = BAR
                .lock()
                .unwrap()
                .as_ref()
                .filter(|b| b.handle == hwnd as isize)
                .map(|b| (b.app.clone(), b.view.countdown));
            if let Some((app, countdown)) = current {
                let mut r = RECT::default();
                GetClientRect(hwnd, &mut r);
                let x = lp as i16 as i32;
                if msg == WM_CLOSE || x >= r.right - r.bottom * 52 / 76 {
                    super::restore(&app);
                } else if countdown {
                    CANCELLED.store(true, Ordering::Release);
                    let _ = app.emit("mini-cancel-countdown", ());
                }
            }
            return 0;
        }
        _ => {}
    }
    DefWindowProcW(hwnd, msg, wp, lp)
}

unsafe fn redraw(hwnd: HWND) -> bool {
    let view = BAR
        .lock()
        .unwrap()
        .as_ref()
        .filter(|b| b.handle == hwnd as isize)
        .map(|b| b.view.clone());
    let Some(view) = view else {
        return false;
    };
    let mut r = RECT::default();
    if GetWindowRect(hwnd, &mut r) == 0 {
        return false;
    }
    let size = SIZE {
        cx: r.right - r.left,
        cy: r.bottom - r.top,
    };
    let dest = POINT {
        x: r.left,
        y: r.top,
    };
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    with_surface(size.cx, size.cy, &view, |dc, _| {
        UpdateLayeredWindow(
            hwnd,
            null_mut(),
            &dest,
            &size,
            dc,
            &POINT::default(),
            0,
            &blend,
            ULW_ALPHA,
        ) != 0
    })
}

// Draw grayscale glyph coverage into a top-down DIB, then compose premultiplied
// white ink over a feathered black shadow. No opaque window background.
unsafe fn with_surface(
    w: i32,
    h: i32,
    view: &MiniView,
    present: impl FnOnce(HDC, &[u8]) -> bool,
) -> bool {
    if w <= 0 || h <= 0 || w > 4096 || h > 2048 {
        return false;
    }
    let dc = CreateCompatibleDC(null_mut());
    if dc.is_null() {
        return false;
    }
    let mut info = BITMAPINFO::default();
    info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = w;
    info.bmiHeader.biHeight = -h;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    let mut pixels = null_mut();
    let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut pixels, null_mut(), 0);
    if bitmap.is_null() {
        DeleteDC(dc);
        return false;
    }
    let old_bitmap = SelectObject(dc, bitmap);
    PatBlt(dc, 0, 0, w, h, BLACKNESS);
    let px = |x| (x * h + 38) / 76;
    let fg = 0xffffff;
    let font = CreateFontW(
        -px(13),
        0,
        0,
        0,
        500,
        0,
        0,
        0,
        DEFAULT_CHARSET as u32,
        0,
        0,
        ANTIALIASED_QUALITY as u32,
        0,
        w!("Segoe UI"),
    );
    let old = SelectObject(dc, font);
    SetBkMode(dc, TRANSPARENT as i32);
    SetTextColor(dc, fg);
    let label = |value: &str, x, right| {
        let wide: Vec<_> = value.encode_utf16().collect();
        let mut rect = RECT {
            left: x,
            top: 0,
            right,
            bottom: h,
        };
        DrawTextW(
            dc,
            wide.as_ptr(),
            wide.len() as i32,
            &mut rect,
            DT_SINGLELINE | DT_CENTER | DT_VCENTER | DT_END_ELLIPSIS | DT_NOPREFIX,
        );
    };
    if view.job_id.is_some() {
        label(&format!("{}%", view.pct), px(152), px(198));
    } else if view.countdown {
        label(&view.message, px(16), px(140));
        label(&view.cancel, px(140), px(198));
    } else {
        label(&view.message, px(20), px(198));
    }
    SelectObject(dc, old);
    DeleteObject(font);
    GdiFlush();
    let data = std::slice::from_raw_parts_mut(pixels as *mut u8, (w * h * 4) as usize);
    let scale = 76.0 / h as f32;
    let stroke = |distance: f32, radius: f32| ((radius - distance) / scale + 0.5).clamp(0., 1.);
    let progress = 26. + 122. * view.pct as f32 / 100.;
    for (i, pixel) in data.chunks_exact_mut(4).enumerate() {
        let x = (i as i32 % w) as f32 * scale + scale * 0.5;
        let y = (i as i32 / w) as f32 * scale + scale * 0.5 - 38.;
        let dx = (x - 124.).abs();
        let shadow = (1. - ((dx - 78.).max(0.) / 45.).powi(2) - (y / 37.).powi(2)).clamp(0., 1.);
        let opacity = shadow * shadow * 0.84;
        let mut ink = pixel[0] as f32 / 255.;
        if view.job_id.is_some() && (24.0..150.0).contains(&x) && y.abs() < 2. {
            let line = |end: f32| stroke((x - x.clamp(26., end)).hypot(y), 1.);
            ink = line(148.) * 0.36;
            if view.pct > 0 {
                ink = ink.max(line(progress));
            }
        }
        // An antialiased return arrow with rounded ends.
        if x > 202. && x < 222. && y.abs() < 8. {
            let u = x - 212.;
            let t = ((u - y) * 0.5).clamp(-5., 5.);
            let d = (u - t)
                .hypot(y + t)
                .min((u - u.clamp(-4., 5.)).hypot(y + 5.))
                .min((u - 5.).hypot(y - y.clamp(-5., 4.)));
            ink = stroke(d, 0.85);
        }
        let white = (ink * 255.).round() as u8;
        pixel[..3].fill(white);
        pixel[3] = ((ink + (1. - ink) * opacity) * 255.).round() as u8;
    }
    let ok = present(dc, data);
    SelectObject(dc, old_bitmap);
    DeleteObject(bitmap);
    DeleteDC(dc);
    ok
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounds_use_monitor_work_area_and_dpi() {
        let p = placement(
            RECT {
                left: -1920,
                top: 0,
                right: 0,
                bottom: 1040,
            },
            144,
        );
        assert_eq!((p.left, p.right, p.top, p.bottom), (-372, 0, 926, 1040));
    }
    #[test]
    fn paint_progress_offscreen() {
        let view = MiniView {
            job_id: Some("test".into()),
            pct: 62,
            message: String::new(),
            cancel: "İptal".into(),
            countdown: false,
        };
        assert!(unsafe {
            with_surface(496, 152, &view, |_, data| {
                let img = image::RgbaImage::from_fn(496, 152, |x, y| {
                    let i = ((y * 496 + x) * 4) as usize;
                    let a = data[i + 3];
                    let ink = (data[i] as u16 * 255 / a.max(1) as u16) as u8;
                    image::Rgba([ink, ink, ink, a])
                });
                assert_eq!(img.get_pixel(0, 0).0[3], 0);
                assert_eq!(img.get_pixel(80, 76).0, [255; 4]);
                assert!(img.get_pixel(268, 76).0[0] < 150);
                assert!(img.get_pixel(220, 60).0[3] > img.get_pixel(220, 18).0[3]);
                if let Ok(path) = std::env::var("AMARA_MINI_PREVIEW") {
                    img.save(path).unwrap();
                }
                true
            })
        });
    }
}
