"""İşletim sisteminin erişilebilirlik tercihleri (yalnız İLK kurulumda varsayılanları belirlemek için).

Windows'ta 'Animasyon efektleri' kapalıysa uygulama da animasyonsuz, 'Yüksek kontrast' açıksa Kontrast teması ile
başlar (Ufuk kapalı). Kullanıcı sonra Ayarlar'dan istediğini seçer; ayar dosyası varken hiçbir şey değişmez.
Okunamazsa (başka sistem, hata) hiçbir şey yapılmaz."""
import sys


def reduce_motion() -> bool:
    """Windows: Ayarlar → Erişilebilirlik → Görsel efektler → Animasyon efektleri kapalı mı."""
    if sys.platform != "win32":
        return False
    try:
        import ctypes
        from ctypes import wintypes

        on = wintypes.BOOL(True)
        ok = ctypes.windll.user32.SystemParametersInfoW(0x1042, 0, ctypes.byref(on), 0)   # SPI_GETCLIENTAREAANIMATION
        return bool(ok) and not on.value
    except Exception:  # noqa: BLE001
        return False


def high_contrast() -> bool:
    """Windows: kontrast teması (yüksek kontrast) açık mı."""
    if sys.platform != "win32":
        return False
    try:
        import ctypes
        from ctypes import wintypes

        class HIGHCONTRASTW(ctypes.Structure):
            _fields_ = [("cbSize", wintypes.UINT), ("dwFlags", wintypes.DWORD), ("lpszDefaultScheme", wintypes.LPWSTR)]

        hc = HIGHCONTRASTW()
        hc.cbSize = ctypes.sizeof(HIGHCONTRASTW)
        ok = ctypes.windll.user32.SystemParametersInfoW(0x0042, hc.cbSize, ctypes.byref(hc), 0)  # SPI_GETHIGHCONTRAST
        return bool(ok) and bool(hc.dwFlags & 0x1)                                          # HCF_HIGHCONTRASTON
    except Exception:  # noqa: BLE001
        return False


def first_run() -> dict:
    """İlk kurulumda varsayılanların üstüne yazılacaklar."""
    out = {}
    try:
        if reduce_motion():
            out["animations"] = False
        if high_contrast():
            out.update(theme="contrast", ufuk=False)
    except Exception:  # noqa: BLE001
        return {}
    return out
