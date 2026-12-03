"""Sayfa kaydı. Sayfalar ilk açıldıklarında import edilir (hızlı açılış)."""

CAT_ICONS = {"video": "clapperboard", "audio": "music", "image": "image", "tools": "wrench",
             "fun": "party-popper"}

CATEGORIES = [
    ("media", "cat.media"),
    ("video", "cat.video"),
    ("audio", "cat.audio"),
    ("image", "cat.image"),
    ("tools", "cat.tools"),
    ("fun", "cat.fun"),
]

# id, kategori, simge (assets/icons içindeki Lucide adı), modül, sınıf
PAGES = [
    ("home", "media", "house", "home", "HomePage"),
    ("download", "media", "download", "download", "DownloadPage"),
    ("convert", "video", "repeat-2", "convert", "ConvertPage"),
    ("compress", "video", "shrink", "compress", "CompressPage"),
    ("cut", "video", "scissors", "cut", "CutPage"),
    ("speed", "video", "fast-forward", "speed", "SpeedPage"),
    ("vertical", "video", "smartphone", "vertical", "VerticalPage"),
    ("gif", "video", "film", "gif", "GifPage"),
    ("interpolate", "video", "gauge", "interpolate", "InterpolatePage"),
    ("upscale", "video", "image-upscale", "upscale", "UpscalePage"),
    ("subtitles", "video", "captions", "subtitles", "SubtitlesPage"),
    ("normalize", "audio", "audio-lines", "normalize", "NormalizePage"),
    ("vocals", "audio", "mic-vocal", "vocals", "VocalsPage"),
    ("enhance", "audio", "sparkles", "enhance", "EnhancePage"),
    ("images", "image", "image", "images", "ImagesPage"),
    ("bgremove", "image", "eraser", "bgremove", "BgRemovePage"),
    ("erase", "image", "wand-sparkles", "erase", "ErasePage"),
    ("qr", "image", "qr-code", "qr", "QrPage"),
    ("clicker", "tools", "mouse-pointer-click", "clicker", "ClickerPage"),
    ("pomodoro", "tools", "timer", "pomodoro", "PomodoroPage"),
    ("calculator", "tools", "calculator", "calculator", "CalculatorPage"),
    ("drive", "tools", "link", "drive", "DrivePage"),
    ("love", "fun", "heart", "love", "LovePage"),
    ("coin", "fun", "coins", "coin", "CoinPage"),
    ("random", "fun", "dices", "random_page", "RandomPage"),
    ("wheel", "fun", "game-wheel", "wheel", "WheelPage"),
    ("mines", "fun", "game-mines", "mines", "MinesPage"),
    ("snake", "fun", "game-snake", "snake", "SnakePage"),
    ("settings", None, "settings", "settings_page", "SettingsPage"),
]

PAGE_INDEX = {p[0]: p for p in PAGES}
