"""JSON tabanlı ayarlar. %APPDATA%\\AmaraSuite\\settings.json içinde tutulur."""
import json
import os

from PySide6.QtCore import QObject, QTimer, Signal

from .paths import data_dir

DEFAULTS = {
    "language": "",            # boş = sistem dili
    "theme": "graphite",
    "glass": True,             # cam paneller + ışıklı arka plan
    # 2.1: varsayılanlar geliştiricinin kendi Ayarlar sayfası seçimleri (dil ve yazı tipi otomatik kalır)
    "live_bg": False,          # arka plan sürekli yavaşça hareket etsin (kullanıcı: varsayılan kapalı)
    "visualizer": True,        # bilgisayarda ses çalınca: Ufuk'ta ufuk çizgisine işlenir, değilse çizgili çubuklar
    "viz_sensitivity": 70,     # görselleştirici hassasiyeti 0-100 (%50 = varsayılan boy; 0 → yarısı, 100 → iki katı)
    "particles": False,        # arka plan efekti açık mı (kenar çubuğundaki ❀ düğmesi; ayarlarda 'Yok' = kapalı)
    "particle_style": "stars",   # efektin türü (❀ ile açılınca): stars | sakura | autumn | snow | hearts | network
    "uwu": False,              # UwU modu: pembe tema, kalpler, tıklayınca Nyan~ baloncukları ve 'nya' sesi
    "ufuk": True,             # Ufuk modu: derin siyah zemin + altta ışıklı şekil, siyah-beyaz arayüz (temadan bağımsız)
    "ufuk_shape": "sphere",    # Ufuk şekli: sphere (küre) | planet (geniş gezegen ufku) | wave (dağ)
    "glass_box": True,         # Ufuk modunda bırakma kutusu cam gibi (kenarda kırılma) çizilsin
    "calm": False,             # sakin mod: Ufuk'taki hareketler (toz, cam dalgası, şok dalgası, ses) kısılır
    "dl_h264": True,           # indirilen video H.264 + AAC MP4 olsun (After Effects / Premiere AV1, VP9, Opus açmıyor)
    "cut_more": False,         # Kes & Kırp: ince ayarlar (Daha fazla seçenek) açık mı
    "smoothness": "quality",   # akıcılık: eco (Ultra performans) | balanced 30 | quality 60 | natural 90 kare/sn
    "body_font": "",           # boş = otomatik (Gotham varsa o, yoksa Segoe UI)
    "font_size": 10,           # pt
    "ui_sounds": True,
    "ui_volume": 8,
    "native_frame": False,     # True: sistemin başlık çubuğu (kendi üst şeridimiz yerine); yeniden başlatınca
    "sound_style": "new",      # arayüz sesleri: "new" (2.1 sinematik set) | "classic" (2.0'daki kısa tıklar)
    "animations": True,
    "morph": True,             # sayfa geçişinde morph (widgets/morph.py); kapalıysa eski kayarak belirme
    "morph_ms": 650,           # morph süresi (300-1500 ms)
    "output_dir": "",          # boş = masaüstü
    "open_folder_after": False,
    "system_notify": True,
    "autostart": False,        # bilgisayar açılınca arka planda (tepside) başla (autostart.py)
    "close_to_tray": False,    # pencereyi kapatınca uygulama tepside çalışmaya devam etsin
    "tray_hint_shown": False,  # tepsiye ilk küçülmede bir kez 'çalışmaya devam ediyor' balonu
    "ffmpeg_path": "",
    "last_page": "download",
    "start_page": "home",      # açılışta: home (ana ekran) | last (son kullanılan araç)
    "tool_use": {},            # araç başına başarılı iş sayısı (ana ekran: sık kullandıkların, kart sırası)
    "geometry": "",
    "collapsed": [],
    "pomo_work": 25,
    "pomo_short": 5,
    "pomo_long": 15,
    "pomo_goal": 4,
    "pomo_sound": "default",   # default | file | off
    "pomo_sound_file": "",
    "pomo_sound_start": 0,
    "pomo_sound_len": 8,
    "pomo_volume": 80,
    "clicker_hotkey": "f6",
    "calc_history": [],
}


class Settings(QObject):
    changed = Signal(str)
    _touched = Signal(str)   # iç: set() hangi iş parçacığından çağrılırsa çağrılsın işi ana iş parçacığına taşır

    def __init__(self):
        super().__init__()
        self._path = data_dir() / "settings.json"
        self._data = dict(DEFAULTS)
        self._timer = None
        self._touched.connect(self._on_touched)
        self.fresh = not self._path.exists()       # ilk kurulum: karşılama penceresi gösterilir
        try:
            loaded = json.loads(self._path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                self._data.update(loaded)
                if "falling" in loaded:      # 2.1 geliştirme sürümü: yıldızlar ve yapraklar ayrı anahtardı → tek seçim
                    falling = bool(self._data.pop("falling"))
                    stars = bool(loaded.get("particles", True))
                    self._data["particles"] = falling or stars
                    if not falling and stars:
                        self._data["particle_style"] = "stars"
                    elif falling and "particle_style" not in loaded:   # yapraklar açıktı: varsayılan (yıldız) değil yaprak
                        self._data["particle_style"] = "sakura"
                if self._data.get("particle_style") == "horizon":    # 2.1 geliştirme: Ufuk arka plan stiliydi → mod
                    self._data["particle_style"] = "sakura"
                    self._data["ufuk"] = True
        except Exception:
            pass
        if self.fresh:          # ilk kurulum: Windows'ta animasyonlar kapalı / yüksek kontrast açıksa ona uy
            try:
                from .sysprefs import first_run

                self._data.update(first_run())
            except Exception:  # noqa: BLE001
                pass

    def get(self, key, default=None):
        if key in self._data:
            return self._data[key]
        return DEFAULTS.get(key, default)

    def set(self, key, value):
        if self._data.get(key) == value:
            return
        self._data[key] = value
        # Arka plan işleri de ayar yazıyor (kodlayıcı önbelleği, güncelleme denetimi, RIFE GPU listesi).
        # Zamanlayıcı başka iş parçacığından başlatılamadığı için bunlar eskiden diske yazılmıyordu
        # ("Timers cannot be started from another thread"); sinyal bu çağrıyı ana iş parçacığına sıraya koyar.
        self._touched.emit(key)

    def _on_touched(self, key):
        if self._timer is None:
            self._timer = QTimer(self)
            self._timer.setSingleShot(True)
            self._timer.setInterval(400)
            self._timer.timeout.connect(self.save)
        self._timer.start()
        self.changed.emit(key)

    def save(self):
        tmp = self._path.with_suffix(".tmp")
        try:
            tmp.write_text(json.dumps(self._data, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, self._path)
        except Exception:
            pass


settings = Settings()
