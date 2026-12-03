"""Akıcılık ayarı ('smoothness'): sürekli çalışan efektlerin kare aralığı tek yerden.

- eco (Ultra performans): her efektin kendi, en tasarruflu aralığı (eski davranış).
- balanced 30, quality 60, natural 90 kare/sn üst sınırı.
- 45 ms altı hassas zamanlayıcı: Windows'un kaba zamanlayıcısı 33 ms'yi ~21 kareye düşürür.
- Hareketler geçen süreye göre ilerler: kare hızı artınca hızlanmaz, yalnız akıcılaşır.
- Bekleme yoklamaları (5-10 Hz) bu ayara bağlanmaz.
Tasarım: docs/specs/2026-11-13-ufuk-modu-akicilik-design.md
"""
from PySide6.QtCore import QObject, Qt

from .settings import settings

LEVELS = ("eco", "balanced", "quality", "natural")
CAP_MS = {"eco": None, "balanced": 33, "quality": 16, "natural": 11}


def level() -> str:
    v = settings.get("smoothness")
    return v if v in CAP_MS else "balanced"


def ms(default_ms: int) -> int:
    """Efektin kendi aralığı (default_ms) seçili akıcılığa göre: eco'da aynen, diğerlerinde üst sınırla."""
    cap = CAP_MS[level()]
    return int(default_ms) if cap is None else min(int(default_ms), cap)


def apply(timer, default_ms: int):
    v = ms(default_ms)
    timer.setTimerType(Qt.TimerType.PreciseTimer if v < 45 else Qt.TimerType.CoarseTimer)
    if timer.interval() != v:
        timer.setInterval(v)


class _Binder(QObject):
    """Zamanlayıcının çocuğu: zamanlayıcıyla birlikte silinir (bağlantı da kopar)."""

    def __init__(self, timer, default_ms: int):
        super().__init__(timer)
        self._timer, self.default = timer, int(default_ms)
        settings.changed.connect(self._changed)

    def _changed(self, key):
        if key == "smoothness":
            apply(self._timer, self.default)


def bind(timer, default_ms: int) -> _Binder:
    """Zamanlayıcıyı akıcılık ayarına bağlar: şimdi uygular, ayar değişince yeniden. default_ms sonradan
    değiştirilebilir (binder.default) — arka plan efekti gibi türüne göre aralığı değişenler için."""
    apply(timer, default_ms)
    return _Binder(timer, default_ms)
