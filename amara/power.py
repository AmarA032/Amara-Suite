"""İş bitince bilgisayarı uyut / kapat (Windows + Linux).

Windows uykusu: SetSuspendState(hibernate=False) doğrudan çağrılır. Bilinen 'rundll32 powrprof.dll,SetSuspendState'
yolu argümanları yanlış geçirdiği için hazırda bekletme açık bilgisayarı uyku yerine hazırda beklemeye alıyordu.
Çağrı SE_SHUTDOWN_NAME yetkisi ister: süreçte etkinleştirilir (etkileşimli kullanıcıda var ama kapalı gelir).
"""
import subprocess
import sys

NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0


def _enable_shutdown_privilege() -> bool:
    import ctypes
    from ctypes import wintypes

    class LUID(ctypes.Structure):
        _fields_ = [("LowPart", wintypes.DWORD), ("HighPart", wintypes.LONG)]

    class TOKEN_PRIVILEGES(ctypes.Structure):
        _fields_ = [("PrivilegeCount", wintypes.DWORD), ("Luid", LUID), ("Attributes", wintypes.DWORD)]

    adv = ctypes.WinDLL("advapi32", use_last_error=True)
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    adv.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
    adv.LookupPrivilegeValueW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.POINTER(LUID)]
    adv.AdjustTokenPrivileges.argtypes = [wintypes.HANDLE, wintypes.BOOL, ctypes.POINTER(TOKEN_PRIVILEGES),
                                          wintypes.DWORD, ctypes.c_void_p, ctypes.c_void_p]
    k32.GetCurrentProcess.restype = wintypes.HANDLE
    tok = wintypes.HANDLE()
    if not adv.OpenProcessToken(k32.GetCurrentProcess(), 0x0020 | 0x0008, ctypes.byref(tok)):  # ADJUST | QUERY
        return False
    try:
        tp = TOKEN_PRIVILEGES()
        tp.PrivilegeCount = 1
        tp.Attributes = 0x00000002                                  # SE_PRIVILEGE_ENABLED
        if not adv.LookupPrivilegeValueW(None, "SeShutdownPrivilege", ctypes.byref(tp.Luid)):
            return False
        return bool(adv.AdjustTokenPrivileges(tok, False, ctypes.byref(tp), 0, None, None))
    finally:
        k32.CloseHandle(tok)


def _run(*cmds) -> bool:
    for cmd in cmds:
        try:
            if subprocess.run(cmd, creationflags=NO_WINDOW, timeout=20).returncode == 0:
                return True
        except Exception:  # noqa: BLE001  (komut yoksa sıradakini dene)
            continue
    return False


def sleep() -> bool:
    """Bilgisayarı uyku moduna alır (hazırda bekletme değil). Başarılıysa True."""
    if sys.platform == "win32":
        import ctypes

        _enable_shutdown_privilege()
        powrprof = ctypes.WinDLL("powrprof")
        powrprof.SetSuspendState.argtypes = [ctypes.c_ubyte, ctypes.c_ubyte, ctypes.c_ubyte]
        return bool(powrprof.SetSuspendState(0, 0, 0))              # hibernate=False, force=False, wake=False
    return _run(["systemctl", "suspend"], ["loginctl", "suspend"])


def shutdown() -> bool:
    """Bilgisayarı kapatır (açık uygulamalara normal kapanma sinyali gider)."""
    if sys.platform == "win32":
        return _run(["shutdown", "/s", "/t", "0"])
    return _run(["systemctl", "poweroff"], ["loginctl", "poweroff"])
