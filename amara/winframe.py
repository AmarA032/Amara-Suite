"""Çerçevesiz pencere: başlık çubuğu görünmez, uygulamanın kendi üst şeridi ve düğmeleri var.

Windows'ta pencere Windows'un gözünde NORMAL bir pencere olarak kalır (WS_CAPTION | WS_THICKFRAME …): gölge, yuvarlak
köşe, kenara sürükleyince yarım ekran, Win+ok tuşları, büyüt düğmesinde Windows 11 yerleşim menüsü (Snap Layouts),
küçültme animasyonları ve Windhawk gibi eklentiler bu sayede çalışır. Yalnızca istemci alanı tüm pencereyi kaplar
(WM_NCCALCSIZE) ve neresinin taşıma / boyutlandırma / büyüt düğmesi olduğunu biz söyleriz (WM_NCHITTEST).
Pencere katmanlı / yarı saydam YAPILMAZ (eski sürüm öyleydi, sürüklerken kasıyordu — winstyle.py).

Linux'ta Qt'nin çerçevesiz penceresi; taşıma ve boyutlandırma sistemin kendi yoluyla (startSystemMove/Resize).
"""
import os
import sys
from typing import Callable

from PySide6.QtCore import QEvent, QObject, QPoint, Qt

from .settings import settings

BORDER = 6          # kenardan boyutlandırma payı (mantıksal px; büyükken yok)

_EDGES = {
    "left": Qt.Edge.LeftEdge, "right": Qt.Edge.RightEdge, "top": Qt.Edge.TopEdge, "bottom": Qt.Edge.BottomEdge,
    "topleft": Qt.Edge.TopEdge | Qt.Edge.LeftEdge, "topright": Qt.Edge.TopEdge | Qt.Edge.RightEdge,
    "bottomleft": Qt.Edge.BottomEdge | Qt.Edge.LeftEdge, "bottomright": Qt.Edge.BottomEdge | Qt.Edge.RightEdge,
}
_CURSORS = {
    "left": Qt.CursorShape.SizeHorCursor, "right": Qt.CursorShape.SizeHorCursor,
    "top": Qt.CursorShape.SizeVerCursor, "bottom": Qt.CursorShape.SizeVerCursor,
    "topleft": Qt.CursorShape.SizeFDiagCursor, "bottomright": Qt.CursorShape.SizeFDiagCursor,
    "topright": Qt.CursorShape.SizeBDiagCursor, "bottomleft": Qt.CursorShape.SizeBDiagCursor,
}


def hit_zone(x: int, y: int, w: int, h: int, border: int, maximized: bool, caption: str) -> str:
    """Pencere içi (mantıksal) noktanın bölgesi. caption: çağıranın o nokta için kararı ('client' | 'caption' | 'max').
    Kenar payı (büyük değilken) önce gelir; köşe = bir kenarda ve diğer eksende kenara 2*border'dan yakın."""
    if not maximized and border > 0:
        left, right = x < border, x >= w - border
        top, bottom = y < border, y >= h - border
        c = 2 * border
        if left or right:
            side = "left" if left else "right"
            if y < c:
                return "top" + side
            if y >= h - c:
                return "bottom" + side
            return side
        if top or bottom:
            side = "top" if top else "bottom"
            if x < c:
                return side + "left"
            if x >= w - c:
                return side + "right"
            return side
    return caption if caption in ("caption", "max") else "client"


def to_local(sx: int, sy: int, rect, dpr: float) -> QPoint:
    """Fiziksel ekran noktası → pencere içi mantıksal nokta. rect: pencerenin fiziksel (x, y, sağ, alt)'ı."""
    dpr = dpr or 1.0
    return QPoint(int((sx - rect[0]) / dpr), int((sy - rect[1]) / dpr))


def custom_enabled() -> bool:
    """Kendi üst şeridimiz mi (True) yoksa sistemin başlık çubuğu mu? Ayardan ya da AMARA_NATIVE_FRAME ile kapanır."""
    if os.environ.get("AMARA_NATIVE_FRAME"):
        return False
    if settings.get("native_frame"):
        return False
    return sys.platform == "win32" or sys.platform.startswith("linux")


# ================================================================================================= Windows
if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    _user32 = ctypes.WinDLL("user32")        # ayrı örnek: argtypes başka modüllerin windll.user32'sini etkilemesin
    _dwm = ctypes.WinDLL("dwmapi")
    _shell32 = ctypes.WinDLL("shell32")

    class _MARGINS(ctypes.Structure):
        _fields_ = [("left", ctypes.c_int), ("right", ctypes.c_int), ("top", ctypes.c_int), ("bottom", ctypes.c_int)]

    class _NCCALCSIZE_PARAMS(ctypes.Structure):
        _fields_ = [("rgrc", wintypes.RECT * 3), ("lppos", ctypes.c_void_p)]

    class _MONITORINFO(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT), ("rcWork", wintypes.RECT),
                    ("dwFlags", wintypes.DWORD)]

    class _APPBARDATA(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("hWnd", wintypes.HWND), ("uCallbackMessage", wintypes.UINT),
                    ("uEdge", wintypes.UINT), ("rc", wintypes.RECT), ("lParam", wintypes.LPARAM)]

    class _TRACKMOUSEEVENT(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("dwFlags", wintypes.DWORD), ("hwndTrack", wintypes.HWND),
                    ("dwHoverTime", wintypes.DWORD)]

    _user32.GetWindowLongPtrW.restype = ctypes.c_ssize_t
    _user32.GetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int]
    _user32.SetWindowLongPtrW.restype = ctypes.c_ssize_t
    _user32.SetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_ssize_t]
    _user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                     ctypes.c_int, wintypes.UINT]
    _user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    _user32.IsZoomed.argtypes = [wintypes.HWND]
    _user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    _user32.MonitorFromWindow.restype = wintypes.HMONITOR
    _user32.MonitorFromWindow.argtypes = [wintypes.HWND, wintypes.DWORD]
    _user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(_MONITORINFO)]
    _user32.TrackMouseEvent.argtypes = [ctypes.POINTER(_TRACKMOUSEEVENT)]
    _dwm.DwmExtendFrameIntoClientArea.argtypes = [wintypes.HWND, ctypes.POINTER(_MARGINS)]
    _shell32.SHAppBarMessage.restype = ctypes.c_size_t
    _shell32.SHAppBarMessage.argtypes = [wintypes.DWORD, ctypes.POINTER(_APPBARDATA)]

GWL_STYLE = -16
WS_CAPTION, WS_THICKFRAME, WS_SYSMENU = 0x00C00000, 0x00040000, 0x00080000
WS_MINIMIZEBOX, WS_MAXIMIZEBOX = 0x00020000, 0x00010000
STYLE = WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX
SWP_FLAGS = 0x0020 | 0x0001 | 0x0002 | 0x0004 | 0x0010      # FRAMECHANGED | NOSIZE | NOMOVE | NOZORDER | NOACTIVATE
WM_NCCALCSIZE, WM_NCHITTEST = 0x0083, 0x0084
WM_NCMOUSEMOVE, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCLBUTTONDBLCLK = 0x00A0, 0x00A1, 0x00A2, 0x00A3
WM_NCMOUSELEAVE, WM_SYSCOMMAND = 0x02A2, 0x0112
SC_MINIMIZE, SC_MAXIMIZE, SC_RESTORE, SC_CLOSE = 0xF020, 0xF030, 0xF120, 0xF060
HTCLIENT, HTCAPTION, HTMAXBUTTON = 1, 2, 9
HT = {"client": HTCLIENT, "caption": HTCAPTION, "max": HTMAXBUTTON, "left": 10, "right": 11, "top": 12,
      "topleft": 13, "topright": 14, "bottom": 15, "bottomleft": 16, "bottomright": 17}
ABM_GETSTATE, ABM_GETTASKBARPOS, ABS_AUTOHIDE = 4, 5, 1
ABE_LEFT, ABE_TOP, ABE_RIGHT, ABE_BOTTOM = 0, 1, 2, 3


class WinFrame(QObject):
    """Windows yerli mesajları. MainWindow.nativeEvent her mesajı handle()'a verir; None = Qt'ye bırak."""

    def __init__(self, window, caption_at: Callable[[QPoint], str], strip):
        super().__init__(window)
        self.win, self.caption_at, self.strip = window, caption_at, strip
        self._pressed = False
        self._tracking = False
        window.installEventFilter(self)

    def hwnd(self) -> int:
        return int(self.win.winId())

    def apply(self) -> None:
        """Stilleri geri ekle (Qt çerçevesiz pencerede WS_POPUP kullanır), DWM gölgesi + köşe; tekrar çağrılabilir."""
        try:
            h = self.hwnd()
            style = _user32.GetWindowLongPtrW(h, GWL_STYLE)
            if style & STYLE != STYLE:
                _user32.SetWindowLongPtrW(h, GWL_STYLE, style | STYLE)
            m = _MARGINS(0, 0, 0, 1)                 # alt 1 px: DWM gölgesi çizsin
            _dwm.DwmExtendFrameIntoClientArea(h, ctypes.byref(m))
            _user32.SetWindowPos(h, None, 0, 0, 0, 0, SWP_FLAGS)
        except Exception:
            pass

    def eventFilter(self, obj, e):
        if obj is self.win and e.type() == QEvent.Type.WinIdChange:      # pencere yeniden yaratıldı
            self.apply()
        return False

    def command(self, kind: str) -> None:
        """Windows'un kendi düğmesiyle aynı yol: WM_SYSCOMMAND (animasyonlar ve eklentiler aynen çalışır)."""
        h = self.hwnd()
        sc = {"min": SC_MINIMIZE, "close": SC_CLOSE}.get(kind)
        if kind == "max":
            sc = SC_RESTORE if _user32.IsZoomed(h) else SC_MAXIMIZE
        if sc:
            _user32.PostMessageW(h, WM_SYSCOMMAND, sc, 0)

    # ------------------------------------------------------------------ mesajlar
    def handle(self, msg_ptr: int):
        msg = wintypes.MSG.from_address(msg_ptr)
        m = msg.message
        if m == WM_NCCALCSIZE:
            return self._calcsize(msg)
        if m == WM_NCHITTEST:
            return True, self._hittest(msg)
        if m == WM_NCMOUSEMOVE:
            on = msg.wParam == HTMAXBUTTON
            self.strip.set_hover("max" if on else None)
            if on and not self._tracking:
                tme = _TRACKMOUSEEVENT(ctypes.sizeof(_TRACKMOUSEEVENT), 0x00000002 | 0x00000010, msg.hWnd, 0)
                self._tracking = bool(_user32.TrackMouseEvent(ctypes.byref(tme)))   # TME_LEAVE | TME_NONCLIENT
            if not on:
                self._release()
            return None
        if m == WM_NCMOUSELEAVE:
            self._tracking = False
            self.strip.set_hover(None)
            self._release()
            return None
        if m in (WM_NCLBUTTONDOWN, WM_NCLBUTTONDBLCLK) and msg.wParam == HTMAXBUTTON:
            self._pressed = True
            self.strip.set_pressed("max")
            return True, 0
        if m == WM_NCLBUTTONUP and msg.wParam == HTMAXBUTTON:
            if self._pressed:
                self._release()
                self.command("max")
            return True, 0
        return None

    def _release(self):
        if self._pressed:
            self._pressed = False
            self.strip.set_pressed(None)

    def _calcsize(self, msg):
        """İstemci alanı = tüm pencere (başlık yok). Büyükken Windows pencereyi kenar kalınlığı kadar ekran dışına
        taşırır: istemciyi monitörün çalışma alanına çek; gizli görev çubuğu varsa o kenarda 2 px bırak."""
        if msg.wParam:
            rect = _NCCALCSIZE_PARAMS.from_address(msg.lParam).rgrc[0]
        else:
            rect = wintypes.RECT.from_address(msg.lParam)
        if _user32.IsZoomed(msg.hWnd):
            mon = _user32.MonitorFromWindow(msg.hWnd, 2)            # MONITOR_DEFAULTTONEAREST
            info = _MONITORINFO()
            info.cbSize = ctypes.sizeof(_MONITORINFO)
            if _user32.GetMonitorInfoW(mon, ctypes.byref(info)):
                w = info.rcWork
                rect.left, rect.top, rect.right, rect.bottom = w.left, w.top, w.right, w.bottom
                edge = self._autohide_edge(info.rcMonitor, info.rcWork)
                if edge == ABE_BOTTOM:
                    rect.bottom -= 2
                elif edge == ABE_TOP:
                    rect.top += 2
                elif edge == ABE_LEFT:
                    rect.left += 2
                elif edge == ABE_RIGHT:
                    rect.right -= 2
        return True, 0

    @staticmethod
    def _autohide_edge(mon, work):
        try:
            abd = _APPBARDATA()
            abd.cbSize = ctypes.sizeof(_APPBARDATA)
            if not (_shell32.SHAppBarMessage(ABM_GETSTATE, ctypes.byref(abd)) & ABS_AUTOHIDE):
                return None
            if (work.left, work.top, work.right, work.bottom) != (mon.left, mon.top, mon.right, mon.bottom):
                return None                              # görev çubuğu bu monitörde yer kaplıyor (gizli değil)
            if _shell32.SHAppBarMessage(ABM_GETTASKBARPOS, ctypes.byref(abd)):
                return abd.uEdge
        except Exception:
            pass
        return None

    def _hittest(self, msg) -> int:
        lp = msg.lParam
        sx, sy = ctypes.c_short(lp & 0xFFFF).value, ctypes.c_short((lp >> 16) & 0xFFFF).value
        r = wintypes.RECT()
        _user32.GetWindowRect(msg.hWnd, ctypes.byref(r))
        pos = to_local(sx, sy, (r.left, r.top, r.right, r.bottom), self.win.devicePixelRatioF())
        zone = hit_zone(pos.x(), pos.y(), self.win.width(), self.win.height(), BORDER,
                        bool(_user32.IsZoomed(msg.hWnd)), self.caption_at(pos))
        return HT.get(zone, HTCLIENT)


# ================================================================================================= Linux
class LinuxFrame(QObject):
    """Qt çerçevesiz pencere: kenarda imleç + sistem boyutlandırması, şerit/logodan sistem taşıması, çift tık büyüt."""

    def __init__(self, window, caption_at: Callable[[QPoint], str]):
        super().__init__(window)
        self.win, self.caption_at = window, caption_at
        self._cursor = None
        self.qwin = window.windowHandle()
        self.qwin.installEventFilter(self)

    def _zone(self, pos: QPoint) -> str:
        return hit_zone(pos.x(), pos.y(), self.win.width(), self.win.height(), BORDER, self.win.isMaximized(),
                        "client")

    def _set_cursor(self, zone):
        from PySide6.QtWidgets import QApplication

        shape = _CURSORS.get(zone)
        if shape == self._cursor:
            return
        if self._cursor is not None:
            QApplication.restoreOverrideCursor()
        if shape is not None:
            QApplication.setOverrideCursor(shape)
        self._cursor = shape

    def eventFilter(self, obj, e):
        t = e.type()
        if t == QEvent.Type.MouseMove and not e.buttons():
            self._set_cursor(self._zone(e.position().toPoint()))
        elif t == QEvent.Type.Leave:
            self._set_cursor(None)
        elif t == QEvent.Type.MouseButtonPress and e.button() == Qt.MouseButton.LeftButton:
            pos = e.position().toPoint()
            zone = self._zone(pos)
            if zone in _EDGES:
                self.qwin.startSystemResize(_EDGES[zone])
                return True
            if self.caption_at(pos) == "caption":
                self.qwin.startSystemMove()
                return True
        elif t == QEvent.Type.MouseButtonDblClick and e.button() == Qt.MouseButton.LeftButton:
            if self.caption_at(e.position().toPoint()) == "caption":
                self.win.showNormal() if self.win.isMaximized() else self.win.showMaximized()
                return True
        return False
