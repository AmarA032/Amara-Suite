"""Shorts senaryoları: zaman çizelgesi (sn), yazılar (en / tr), müzik vuruş anları. Hem müzik (shorts_audio.py) hem
montaj (shorts_make.py) buradan okur; yeni bir araç videosu = buraya bir sözlük + shorts_capture.py'ye bir sahne.

Kurallar: her videoda tek araç; iddialar doğru olmalı (tüm araçlar ücretsiz ve açık kaynak, süre abartılmaz).
"""
BPM = 120
BEAT = 60.0 / BPM

UPSCALE = {
    "name": "upscale",
    "dur": 36.5,
    # uygulama kaydından alınan parçalar: (filmde başlangıç, bitiş, kayıtta başlangıç, hız, kamera parçaları,
    # yazı anahtarı, kamera karesinin kenarı (kayıt px; küçük = yakın))
    "app": [
        (10.0, 12.0, 0.95, 1.0, ["drop"], "drop", 640),
        (12.0, 14.0, 3.65, 1.15, ["preset", "scale"], "pick", 600),
        (14.0, 14.6, 6.45, 1.0, ["preview", "view"], "preview", 600),
        (14.6, 17.6, 15.30, 1.2, ["view"], "preview", 520),
        (17.6, 20.0, 20.45, 1.9, ["start", "bar", "result"], "done", 700, (0.0, 0.0)),
    ],
    "montage": [("owl", 20.0, 23.0, "m1"), ("macaw", 23.0, 26.5, "m2"), ("tiger", 26.5, 30.0, "m3")],   # vuruşlarda
    "cues": {"riser": (1.0, 3.0), "drop": 3.0, "zoom": 6.0, "app": 10.0, "wipes": [21.0, 24.0, 27.5],
             "facts": 30.0, "outro": 33.0},
    "text": {
        "en": {
            "hook1": "This photo is", "hook2": "480p.", "hook3": "Watch the eye.",
            "reveal1": "Now it's", "zoom": "4x bigger. Way sharper.",
            "how": "How? One app.",
            "drop": "Drop it in", "pick": "Pick Detail + 4x", "preview": "Preview before you render",
            "done": "Done in seconds",
            "m1": "Old photos.", "m2": "Tiny screenshots.", "m3": "Blurry thumbnails.",
            "facts1": "Runs on your own PC.", "facts2": "No upload. No account.",
            "out1": "AI Upscaler", "out2": "Free & Open Source on GitHub", "out3": "No limits. Windows & Linux.",
            "before": "Before", "after": "After",
        },
        "tr": {
            "hook1": "Bu fotoğraf", "hook2": "480p.", "hook3": "Göze bak.",
            "reveal1": "Şimdi", "zoom": "4 kat büyük. Çok daha net.",
            "how": "Nasıl mı? Tek uygulama.",
            "drop": "Sürükle bırak", "pick": "Detail + 4x seç", "preview": "Kaydetmeden önce gör",
            "done": "Saniyeler içinde bitti",
            "m1": "Eski fotoğraflar.", "m2": "Küçük ekran görüntüleri.", "m3": "Bulanık küçük resimler.",
            "facts1": "Kendi bilgisayarında çalışır.", "facts2": "Yükleme yok. Hesap yok.",
            "out1": "AI Upscaler", "out2": "GitHub'da ücretsiz ve açık kaynak", "out3": "Sınırsız. Windows ve Linux.",
            "before": "Önce", "after": "Sonra",
        },
    },
}

# FPS Booster: 'önce' = kaynak 30 fps videonun kareleri 4 kat yavaşlatılmış (her kare 4 kez), 'sonra' = kullanıcının
# uygulamada RIFE 4× ile ürettiği 120 fps dosyanın kareleri birer birer (yani aynı 4 kat ağır çekim). out[4k] = src[k].
# Klipler: build/shorts/fps/frames/<klip>_{src,out}/. Atlarda ağaçların önden geçtiği ilk ~2 sn'de RIFE hayalet
# bırakıyor: yalnız n >= 290 (kahverengi atın koşusu ve sonrası) kullanılır. Trende alttaki ~180 px (kenarda bir
# kişinin saçı) her zaman kırpılır (zoom >= 1.1, yukarı yaslı).
FPS = {
    "name": "fps",
    "kind": "video",
    "dur": 36.5,
    "clicks": ("drop", "mult", "start"),
    "app": [
        (10.0, 12.0, 0.95, 1.0, ["drop"], "drop", 640),
        (12.0, 14.2, 3.1, 1.0, ["mult", "plan"], "pick", 600),
        (14.2, 16.4, 5.6, 1.0, ["mult", "start"], "start", 680),
        (16.4, 20.0, 7.8, 1.65, ["start", "bar", "result"], "done", 720, (0.0, 0.0)),
    ],
    "sped": ("done",),                      # bu parçalar hızlandırılmış: köşede küçük not
    "hook": ("horses", 290),                # A (0-3 sn) önce, B (3-6 sn) aynı an sonra
    "compare": ("horses", 296, 1040),       # C: üst 30 fps / alt 120 fps, kaynakta y=1040'tan 560 px şerit
    # (klip, başla, bitir, yazı, ilk kare, zoom, fx, fy)
    "montage": [("train", 20.0, 23.0, "m1", 0, 1.55, 0.40, 0.40), ("train", 23.0, 26.5, "m2", 190, 1.12, 0.6, 0.40),
                ("horses", 26.5, 30.0, "m3", 380, 1.05, 0.5, 0.62)],
    "facts_bg": ("horses", 296),
    "cues": {"riser": (1.0, 3.0), "drop": 3.0, "zoom": 6.0, "app": 10.0, "wipes": [21.0, 24.0, 27.5],
             "facts": 30.0, "outro": 33.0},
    "text": {
        "en": {
            "hook1": "This clip is", "hook2": "30 fps.", "hook3": "Slowed down 4x.",
            "reveal1": "Now it's", "reveal2": "Same clip. Same 4x slow-mo.",
            "zoom": "AI draws the missing frames",
            "how": "How? One app.",
            "drop": "Drop your clip", "pick": "Pick 4x", "start": "Hit Boost FPS",
            "done": "Smooth 120 fps file", "sped": "sped up",
            "m1": "Phone videos.", "m2": "Fast motion.", "m3": "Slow-mo edits.",
            "facts1": "Runs on your own PC.", "facts2": "No upload. No account.",
            "out1": "FPS Booster", "out2": "Free & Open Source on GitHub", "out3": "No limits. Windows & Linux.",
            "before": "30 fps", "after": "120 fps",
        },
        "tr": {
            "hook1": "Bu video", "hook2": "30 fps.", "hook3": "4 kat yavaşlatıldı.",
            "reveal1": "Şimdi", "reveal2": "Aynı video. Aynı ağır çekim.",
            "zoom": "Eksik kareleri yapay zekâ çiziyor",
            "how": "Nasıl mı? Tek uygulama.",
            "drop": "Videoyu bırak", "pick": "4x seç", "start": "Boost FPS'e bas",
            "done": "Akıcı 120 fps dosya", "sped": "hızlandırıldı",
            "m1": "Telefon videoları.", "m2": "Hızlı hareket.", "m3": "Ağır çekim editler.",
            "facts1": "Kendi bilgisayarında çalışır.", "facts2": "Yükleme yok. Hesap yok.",
            "out1": "FPS Artırıcı", "out2": "GitHub'da ücretsiz ve açık kaynak", "out3": "Sınırsız. Windows ve Linux.",
            "before": "30 fps", "after": "120 fps",
        },
    },
}

STORIES = {"upscale": UPSCALE, "fps": FPS}


def app_time(story, cap_t: float):
    """Kayıttaki bir anın filmdeki karşılığı (o an kullanılan parçalardan birindeyse), yoksa None."""
    for seg in story["app"]:
        f0, f1, c0, speed = seg[:4]
        if c0 <= cap_t <= c0 + (f1 - f0) * speed:
            return f0 + (cap_t - c0) / speed
    return None
