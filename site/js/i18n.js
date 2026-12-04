/**
 * Amara Suite — 5-Chapter Cinematic Copy & 27-Tool Index (EN + TR)
 * Zero em dashes (R-02), zero buzzwords (R-16), only real verified facts (R-17, R-38).
 */

export const RELEASE_FALLBACK = {
  version: "3.0.0",
  winUrl: "https://github.com/AmarA032/Amara-Suite/releases/download/v3.0.0/Amara.Suite.Setup.exe",
  winSizeMB: 151,
  winSha256: "c68690ed04716e07c3c114e2662601b5950351d3d72d4270878d3e48e992b020",
  linUrl: "https://github.com/AmarA032/Amara-Suite/releases/download/v3.0.0/Amara-Suite-3.0.0-linux-x64.tar.gz",
  linSizeMB: 117,
  linSha256: "726dbc7b5c4badc881f5394618c2fa7541a9cefe505ce6234b19ff3ae1355f19",
  releasePage: "https://github.com/AmarA032/Amara-Suite/releases/latest",
  repoUrl: "https://github.com/AmarA032/Amara-Suite",
  itchUrl: "https://amara032.itch.io/amara-suite",
  donateUrl: "https://buymeacoffee.com/Amara032",
};

export const TOOLS = [
  // Video (10)
  { id: "download", cat: "video", engine: "yt-dlp", en: ["Video Downloader", "YouTube, TikTok, Instagram, X, Twitch, and playlists."], tr: ["Video İndirici", "YouTube, TikTok, Instagram, X, Twitch ve oynatma listeleri."] },
  { id: "compress", cat: "video", engine: "FFmpeg / NVENC", en: ["Target-Size Compressor", "Exact MB targets (Discord 10 MB, WhatsApp) with preview."], tr: ["Hedef Boyut Sıkıştırıcı", "Discord 10 MB veya özel MB hedefi, canlı önizleme."] },
  { id: "cut", cat: "video", engine: "FFmpeg", en: ["Cut & Trim", "Waveform timeline, segment splitting, silence removal."], tr: ["Kes & Kırp", "Dalga formlu zaman çizelgesi ve otomatik sessizlik silme."] },
  { id: "vertical", cat: "video", engine: "OpenCV", en: ["Vertical Video (9:16)", "Face-tracked reframing for Shorts, Reels, and TikTok."], tr: ["Dikey Video (9:16)", "Shorts, Reels ve TikTok için yüz takipli kadraj."] },
  { id: "upscale", cat: "video", engine: "Real-ESRGAN", en: ["AI Upscaler", "2x and 4x photo, anime, and video upscaling on GPU."], tr: ["AI Netleştirici", "Fotoğraf, anime ve videolarda 2x ve 4x büyütme."] },
  { id: "interpolate", cat: "video", engine: "RIFE v4.6", en: ["FPS Booster", "Smooth 60 fps, 120 fps, or slow-motion interpolation."], tr: ["Kare Hızı Artırıcı", "60 fps, 120 fps veya akıcı ağır çekim kare üretimi."] },
  { id: "subtitles", cat: "video", engine: "Whisper", en: ["Offline Subtitles", "99-language transcription, SRT/VTT export, or burn-in."], tr: ["Çevrimdışı Altyazı", "99 dilde deşifre, SRT/VTT kaydı veya videoya gömme."] },
  { id: "convert", cat: "video", engine: "FFmpeg", en: ["Format Converter", "MP4, MKV, WebM, MOV, MP3, FLAC, WAV, AAC, Opus."], tr: ["Format Dönüştürücü", "MP4, MKV, WebM, MOV, MP3, FLAC, WAV, AAC, Opus."] },
  { id: "speed", cat: "video", engine: "FFmpeg", en: ["Speed, Reverse & Loop", "0.25x to 4x speed with pitch hold, reverse, boomerang."], tr: ["Hız, Ters & Döngü", "Sesi bozmadan 0.25x ile 4x arası hız, ters sarma, döngü."] },
  { id: "gif", cat: "video", engine: "FFmpeg", en: ["GIF Maker", "Custom 256-color palette GIF export from clips."], tr: ["GIF Üretici", "Özel 256 renk paletli temiz ve küçük GIF çıktısı."] },

  // Audio (3)
  { id: "enhance", cat: "audio", engine: "DeepFilterNet 3", en: ["Voice Enhance", "48 kHz noise and UVR echo cleanup; lossless video copy."], tr: ["Ses Temizleyici", "48 kHz dip ses ve yankı temizliği; videoyu bozmadan."] },
  { id: "vocals", cat: "audio", engine: "UVR MDX-Net", en: ["Vocal & Stem Splitter", "Isolate vocals, instrumentals, drums, or bass locally."], tr: ["Vokal & Altyapı Ayırıcı", "Vokal, altyapı, davul veya bas kanallarını ayırır."] },
  { id: "normalize", cat: "audio", engine: "EBU R128", en: ["Loudness Normalizer", "Broadcast-level -16 LUFS balancing without clipping."], tr: ["Ses Seviyesi Dengeleyici", "Patlama olmadan -16 LUFS yayıncı seviyesi dengeleme."] },

  // Image (4)
  { id: "erase", cat: "image", engine: "LaMa", en: ["Magic Eraser", "Brush over objects, text, or watermarks with live preview."], tr: ["Sihirli Silgi", "Nesne, yazı veya filigranı canlı önizlemeyle siler."] },
  { id: "bgremove", cat: "image", engine: "RVM / BiRefNet", en: ["Background Remover", "Temporal RVM video matting, cutouts, chroma key."], tr: ["Arka Plan Silici", "RVM akıcı video arka plan silme ve fotoğraf dekupe."] },
  { id: "images", cat: "image", engine: "Pillow", en: ["Batch Image Tools", "Bulk resize, format conversion, and compression."], tr: ["Toplu Görsel Araçları", "Toplu boyutlandırma, PNG/JPG/WebP/AVIF dönüşüm."] },
  { id: "qr", cat: "image", engine: "QRCode", en: ["QR Code Studio", "Custom colors and center logos in vector or PNG."], tr: ["QR Kod Stüdyosu", "Özel renkli ve ortası logolu yüksek netlikte QR."] },

  // Utilities & Breaks (10)
  { id: "clicker", cat: "tools", engine: "Utility", en: ["Auto Clicker", "Timed clicker with coordinate lock and global hotkey."], tr: ["Otomatik Tıklayıcı", "Koordinat kilitli, genel kısayollu tıklayıcı."] },
  { id: "pomodoro", cat: "tools", engine: "Utility", en: ["Pomodoro Timer", "Quiet work and break intervals with tray indicator."], tr: ["Pomodoro Zamanlayıcı", "Sistem tepsisi destekli sakin odak zamanlayıcısı."] },
  { id: "calculator", cat: "tools", engine: "Utility", en: ["Scientific Calculator", "Keyboard expression evaluator with history tape."], tr: ["Bilimsel Hesap Makinesi", "Geçmiş kayıtlı, klavye odaklı ifade hesaplayıcı."] },
  { id: "drive", cat: "tools", engine: "Utility", en: ["Drive Direct Link", "Turn Google Drive share links into direct downloads."], tr: ["Drive Direkt Bağlantı", "Paylaşım linklerini doğrudan indirme adresine çevirir."] },
  { id: "mines", cat: "tools", engine: "Break", en: ["Minesweeper", "Classic board tucked away for long 4K renders."], tr: ["Mayın Tarlası", "Uzun 4K dışa aktarım beklemeleri için klasik oyun."] },
  { id: "snake", cat: "tools", engine: "Break", en: ["Snake", "60 fps arcade snake matched to your studio theme."], tr: ["Yılan", "Seçili stüdyo temasıyla uyumlu 60 fps yılan oyunu."] },
  { id: "wheel", cat: "tools", engine: "Utility", en: ["Spin Wheel", "Custom option wheel with smooth physics spin."], tr: ["Karar Çarkı", "Fizik tabanlı dönüşlü kura ve karar çarkı."] },
  { id: "random", cat: "tools", engine: "Utility", en: ["Random & Dice", "Number picker, list shuffler, and multi-sided dice."], tr: ["Rastgele & Zar", "Liste karıştırıcı, sayı seçici ve çok yüzlü zar."] },
  { id: "coin", cat: "tools", engine: "Utility", en: ["Coin Flip", "Heads-or-tails toss with streak tracking."], tr: ["Yazı Tura", "Seri istatistikli hızlı yazı tura."] },
  { id: "love", cat: "tools", engine: "Break", en: ["Name Matcher", "Lighthearted name toy in the extras drawer."], tr: ["Uyum Ölçer", "Ekstralar çekmecesindeki eğlencelik isim aracı."] },
];

export const COPY = {
  en: {
    skip_content: "Skip to content",
    nav_ch1: "Intro",
    nav_ch2: "Local",
    nav_ch3: "151 MB",
    nav_ch4: "Tools",
    nav_ch5: "Download",
    nav_github: "GitHub",
    nav_menu: "Menu",
    nav_close: "Close",
    motion_pause: "Pause 3D",
    motion_play: "Resume 3D",

    ch1_num: "01 / Studio",
    ch1_h1: "One offline studio for video, audio, and images.",
    ch1_p: "27 local tools built on FFmpeg and ONNX Runtime for Windows and Linux. Free under GNU GPL v3.0, without accounts or telemetry.",
    ch1_cue: "Scroll to fly through the scene, or drag the canvas to inspect.",

    ch2_num: "02 / Local Engine",
    ch2_h2: "Twenty-seven tools. Zero cloud.",
    ch2_p: "Download, compress to exact MB limits, cut on a waveform timeline, reframe 9:16 clips, transcribe in 99 languages, and split stems directly on your own hardware.",

    ch3_num: "03 / Lightweight",
    ch3_h2: "151 MB core. Optional AI.",
    ch3_p: "No gigabyte installer. Models for Magic Eraser (LaMa), video matting (RVM), 48 kHz voice cleanup (DeepFilterNet 3), and 4x upscaling download only when you ask, verified by SHA-256.",

    ch4_num: "04 / Complete Index",
    ch4_h2: "Everything inside.",
    search_label: "Filter tools",
    search_placeholder: "Search tool or engine...",
    cat_all: "All (27)",
    cat_video: "Video (10)",
    cat_audio: "Audio (3)",
    cat_image: "Image (4)",
    cat_tools: "Utilities (10)",
    empty_title: "No tools match \"{q}\".",
    empty_clear: "Clear filter",

    ch5_num: "05 / Open Source",
    ch5_h2: "Free forever. GNU GPL v3.0.",
    ch5_p: "Every tool unlocked permanently. Signed with Ed25519 (.sig) and verifiable by SHA-256.",

    dl_win: "Download for Windows",
    dl_lin: "Download for Linux",
    dl_mobile_cta: "Copy download link",
    dl_mobile_note: "Browsing on {os}. Runs on 64-bit Windows 10/11 and Linux.",
    dl_copied: "Link copied",
    dl_alt_lin: "Linux .tar.gz ({mb} MB)",
    dl_alt_win: "Windows Setup ({mb} MB)",
    dl_sha: "Copy SHA-256",
    dl_sha_copied: "SHA-256 copied",
    dl_itch: "itch.io",
    link_source: "Source Code",
    link_releases: "Releases",
    link_coffee: "Buy Me a Coffee",

    rel_loading: "Checking GitHub Releases...",
    rel_ready: "Verified from GitHub Releases: v{v}",
    rel_err: "Cached release metadata: v{v}",
    footer_copy: "Amara Suite · GNU GPL v3.0 · Windows & Linux",
  },

  tr: {
    skip_content: "İçeriğe geç",
    nav_ch1: "Giriş",
    nav_ch2: "Yerel",
    nav_ch3: "151 MB",
    nav_ch4: "Araçlar",
    nav_ch5: "İndir",
    nav_github: "GitHub",
    nav_menu: "Menü",
    nav_close: "Kapat",
    motion_pause: "3D Durdur",
    motion_play: "3D Oynat",

    ch1_num: "01 / Stüdyo",
    ch1_h1: "Video, ses ve görseller için tek çevrimdışı stüdyo.",
    ch1_p: "Windows ve Linux için FFmpeg ve ONNX Runtime tabanlı 27 yerel araç. GNU GPL v3.0 ile ücretsiz, hesapsız ve telemetrisiz.",
    ch1_cue: "Sahnede ilerlemek için kaydır veya 3D objeyi çevirmek için boş alanı sürükle.",

    ch2_num: "02 / Yerel Motor",
    ch2_h2: "Yirmi yedi araç. Sıfır bulut.",
    ch2_p: "Video indir, tam MB hedefine sıkıştır, dalga formunda kes, 9:16 kadrajla, 99 dilde altyazı üret ve vokalleri ayır. Hepsi kendi donanımında çalışır.",

    ch3_num: "03 / Hafif Mimari",
    ch3_h2: "151 MB çekirdek. İsteğe bağlı AI.",
    ch3_p: "Gigabaytlık kurulum yok. Sihirli Silgi (LaMa), video arka planı (RVM), 48 kHz ses temizleme (DeepFilterNet 3) ve 4x netleştirme modelleri yalnız istediğinde SHA-256 ile iner.",

    ch4_num: "04 / Tüm Dizin",
    ch4_h2: "İçindeki 27 araç.",
    search_label: "Araçları süz",
    search_placeholder: "Araç veya motor ara...",
    cat_all: "Tümü (27)",
    cat_video: "Video (10)",
    cat_audio: "Ses (3)",
    cat_image: "Görsel (4)",
    cat_tools: "Araçlar (10)",
    empty_title: "\"{q}\" ile eşleşen araç bulunamadı.",
    empty_clear: "Filtreyi temizle",

    ch5_num: "05 / Açık Kaynak",
    ch5_h2: "Sonsuza dek ücretsiz. GNU GPL v3.0.",
    ch5_p: "Tüm araçlar kalıcı olarak açık. Güncellemeler Ed25519 (.sig) imzalı ve SHA-256 doğrulamalı.",

    dl_win: "Windows için İndir",
    dl_lin: "Linux için İndir",
    dl_mobile_cta: "İndirme linkini kopyala",
    dl_mobile_note: "{os} üzerinden görüntülüyorsun. 64-bit Windows 10/11 ve Linux'ta çalışır.",
    dl_copied: "Link kopyalandı",
    dl_alt_lin: "Linux .tar.gz ({mb} MB)",
    dl_alt_win: "Windows Kurulum ({mb} MB)",
    dl_sha: "SHA-256 Kopyala",
    dl_sha_copied: "SHA-256 kopyalandı",
    dl_itch: "itch.io",
    link_source: "Kaynak Kod",
    link_releases: "Sürümler",
    link_coffee: "Buy Me a Coffee",

    rel_loading: "GitHub Releases denetleniyor...",
    rel_ready: "GitHub Releases üzerinden doğrulandı: v{v}",
    rel_err: "Kayıtlı sürüm bilgisi: v{v}",
    footer_copy: "Amara Suite · GNU GPL v3.0 · Windows & Linux",
  },
};
