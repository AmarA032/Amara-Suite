"""Windows görev çubuğunda uygulama simgesinin üzerinde ilerleme (ITaskbarList3, ek kütüphane olmadan ctypes ile).

İş sürerken simge yeşil dolar, belirsiz işte akan çizgi, hata olursa kısa süre kırmızı. Diğer sistemlerde
hiçbir şey yapmaz. COM çağrılarının hepsi ana iş parçacığında yapılır (Qt'nin kurduğu tek iş parçacıklı
ortam); bir şey ters giderse sessizce kapanır, uygulamayı etkilemez.
"""
import ctypes
import sys

NOPROGRESS, INDETERMINATE, NORMAL, ERROR, PAUSED = 0, 1, 2, 4, 8


class _GUID(ctypes.Structure):
    _fields_ = [("d1", ctypes.c_ulong), ("d2", ctypes.c_ushort), ("d3", ctypes.c_ushort), ("d4", ctypes.c_ubyte * 8)]

    @classmethod
    def parse(cls, s):
        g = cls()
        ctypes.oledll.ole32.CLSIDFromString(ctypes.c_wchar_p(s), ctypes.byref(g))
        return g


class Taskbar:
    def __init__(self, window):
        self.win = window
        self._ptr = None
        self._vt = None
        self._state = None
        if sys.platform != "win32":
            return
        try:
            ole32 = ctypes.oledll.ole32
            try:
                ole32.CoInitializeEx(None, 2)           # zaten başlatılmışsa sorun değil
            except OSError:
                pass
            clsid = _GUID.parse("{56FDF344-FD6D-11d0-958A-006097C9A090}")
            iid = _GUID.parse("{ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf}")
            ptr = ctypes.c_void_p()
            ole32.CoCreateInstance(ctypes.byref(clsid), None, 1, ctypes.byref(iid), ctypes.byref(ptr))
            vtbl = ctypes.cast(ctypes.cast(ptr, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
            hr = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p)
            self._hrinit = hr(vtbl[3])
            self._value = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulonglong,
                                             ctypes.c_ulonglong)(vtbl[9])
            self._set_state = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int)(vtbl[10])
            self._hrinit(ptr)
            self._ptr = ptr
        except Exception:  # noqa: BLE001  (eski Windows, kısıtlı ortam: özellik sessizce kapanır)
            self._ptr = None

    @property
    def ok(self) -> bool:
        return self._ptr is not None

    def _hwnd(self):
        return ctypes.c_void_p(int(self.win.winId()))

    def set(self, value: int | None, error: bool = False):
        """value: None = ilerleme yok, -1 = belirsiz, 0-100 = yüzde."""
        if not self._ptr:
            return
        try:
            hwnd = self._hwnd()
            if error:
                state = ERROR
            elif value is None:
                state = NOPROGRESS
            elif value < 0:
                state = INDETERMINATE
            else:
                state = NORMAL
            if state != self._state:
                self._set_state(self._ptr, hwnd, state)
                self._state = state
            if state in (NORMAL, ERROR) and value is not None and value >= 0:
                self._value(self._ptr, hwnd, int(value), 100)
        except Exception:  # noqa: BLE001
            self._ptr = None
