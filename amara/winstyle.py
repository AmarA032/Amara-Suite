"""Windows başlık çubuğunu temaya uydurur (koyu mod + renkli başlık + yuvarlak köşe).

Eski sürüm çerçevesiz + yarı saydam pencere ve SetWindowCompositionAttribute
bulanıklığı kullanıyordu; bu, Windows'ta pencerenin her karede yazılımla
yeniden birleştirilmesine (layered window) ve sürüklerken kasmaya yol açıyordu.
Burada normal Windows penceresi kullanılıyor, renklendirmeyi DWM yapıyor.
"""
import ctypes
import sys

from PySide6.QtGui import QColor

DWMWA_USE_IMMERSIVE_DARK_MODE = 20
DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWA_BORDER_COLOR = 34
DWMWA_CAPTION_COLOR = 35
DWMWA_TEXT_COLOR = 36


def _colorref(hex_color: str) -> int:
    c = QColor(hex_color)
    return c.red() | (c.green() << 8) | (c.blue() << 16)


def apply_chrome(widget, theme: dict) -> None:
    if sys.platform != "win32":
        return
    try:
        hwnd = ctypes.c_void_p(int(widget.winId()))
        dwm = ctypes.windll.dwmapi

        def set_attr(attr: int, value: int):
            v = ctypes.c_int(value)
            dwm.DwmSetWindowAttribute(hwnd, attr, ctypes.byref(v), ctypes.sizeof(v))

        set_attr(DWMWA_USE_IMMERSIVE_DARK_MODE, 1 if theme.get("dark", True) else 0)
        set_attr(DWMWA_WINDOW_CORNER_PREFERENCE, 2)
        set_attr(DWMWA_CAPTION_COLOR, _colorref(theme["side"]))
        set_attr(DWMWA_TEXT_COLOR, _colorref(theme["text"]))
        set_attr(DWMWA_BORDER_COLOR, _colorref(theme["border"]))
    except Exception:
        pass  # Windows 10 eski sürümlerde bazı öznitelikler yok; sorun değil
