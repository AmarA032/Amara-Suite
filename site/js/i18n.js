/**
 * Amara Suite v4.0 — 5-Chapter Cinematic Copy & 30-Tool Index (EN + TR)
 * Zero em dashes, zero buzzwords, only real verified facts.
 */

export const RELEASE_FALLBACK = {
  version: "4.0.0",
  winUrl: "https://github.com/AmarA032/Amara-Suite/releases/download/v4.0.0/Amara-Suite-4.0.0-windows-x64-setup.exe",
  winSizeMB: 5,
  winSha256: "626689badb5716b55e2253acf6596427fa827c32363d0289124b22a460436ec2",
  linUrl: "https://github.com/AmarA032/Amara-Suite/releases/download/v4.0.0/Amara-Suite-4.0.0-linux-x64.tar.gz",
  linSizeMB: 8,
  linSha256: "a9159abf8d795c3cc2ad7b3d71ffc365a3c1933fe9c57ada87e0b72e7eca3668",
  releasePage: "https://github.com/AmarA032/Amara-Suite/releases/latest",
  repoUrl: "https://github.com/AmarA032/Amara-Suite",
  itchUrl: "https://amara032.itch.io/amara-suite",
  donateUrl: "https://buymeacoffee.com/Amara032",
};

export const TOOLS = [
  // Video (10)
  { id: "download", cat: "video", engine: "yt-dlp", en: ["Video Downloader", "YouTube, TikTok, Instagram, X, Twitch, and playlists."], tr: ["Video İndirici", "YouTube, TikTok, Instagram, X, Twitch ve oynatma listeleri."] },
  { id: "compress", cat: "video", engine: "FFmpeg / Rust", en: ["Target-Size Compressor", "Exact MB targets (Discord 10 MB, WhatsApp) and native image compression."], tr: ["Hedef Boyut Sıkıştırıcı", "Discord 10 MB veya özel MB hedefi ve yerel Rust görsel sıkıştırma."] },
  { id: "cut", cat: "video", engine: "FFmpeg / Rust", en: ["Cut & Trim", "Native Rust waveform timeline, segment splitting, lossless or exact export."], tr: ["Kes & Kırp", "Rust dalga formlu zaman çizelgesi, parça bölme ve kayıpsız dışa aktarım."] },
  { id: "vertical", cat: "video", engine: "Rust + MODNet", en: ["Vertical Video (9:16)", "Subject-tracked reframing and scene cuts for Shorts, Reels, and TikTok."], tr: ["Dikey Video (9:16)", "Shorts, Reels ve TikTok için akıllı kadraj ve sahne geçiş takibi."] },
  { id: "upscale", cat: "video", engine: "Real-ESRGAN", en: ["AI Upscaler", "2x and 4x photo, anime, and video upscaling via ONNX Runtime."], tr: ["AI Netleştirici", "ONNX Runtime ile fotoğraf, anime ve videolarda 2x ve 4x büyütme."] },
  { id: "interpolate", cat: "video", engine: "RIFE v4.6", en: ["FPS Booster", "Smooth 60 fps, 120 fps, or slow-motion interpolation with live streaming encode."], tr: ["Kare Hızı Artırıcı", "Kareler üretilirken eşzamanlı kodlama ile akıcı 60/120 fps."] },
  { id: "subtitles", cat: "video", engine: "Whisper", en: ["Offline Subtitles", "99-language transcription, SRT/VTT/TXT export, or animated Shorts burn-in."], tr: ["Çevrimdışı Altyazı", "99 dilde deşifre, SRT/VTT/TXT veya animasyonlu Shorts altyazısı."] },
  { id: "convert", cat: "video", engine: "FFmpeg", en: ["Format Converter", "MP4, MKV, WebM, MOV, ProRes, MP3, OGG, FLAC, WAV, AAC, Opus."], tr: ["Format Dönüştürücü", "MP4, MKV, WebM, MOV, ProRes, MP3, OGG, FLAC, WAV, AAC, Opus."] },
  { id: "speed", cat: "video", engine: "FFmpeg", en: ["Speed, Reverse & Loop", "0.25x to 4x speed with pitch hold, reverse, boomerang."], tr: ["Hız, Ters & Döngü", "Sesi bozmadan 0.25x ile 4x arası hız, ters sarma, döngü."] },
  { id: "gif", cat: "video", engine: "FFmpeg", en: ["GIF Studio", "Custom 256-color palette GIF export with live range preview."], tr: ["GIF Stüdyosu", "Canlı önizlemeli ve özel 256 renk paletli temiz GIF çıktısı."] },

  // Audio (3)
  { id: "enhance", cat: "audio", engine: "DeepFilterNet 3", en: ["Voice Enhance", "48 kHz noise and UVR echo cleanup; lossless video copy."], tr: ["Ses Temizleyici", "48 kHz dip ses ve yankı temizliği; videoyu bozmadan."] },
  { id: "vocals", cat: "audio", engine: "UVR MDX-Net", en: ["Vocal & Stem Splitter", "Isolate vocals, instrumentals, drums, or bass locally."], tr: ["Vokal & Altyapı Ayırıcı", "Vokal, altyapı, davul veya bas kanallarını ayırır."] },
  { id: "normalize", cat: "audio", engine: "Rust EBU R128", en: ["Loudness Normalizer", "Broadcast-level -16 LUFS balancing without clipping."], tr: ["Ses Seviyesi Dengeleyici", "Patlama olmadan -16 LUFS yayıncı seviyesi dengeleme."] },

  // Image (6)
  { id: "lut", cat: "image", engine: "Rust 3D LUT", en: ["3D LUT Studio", "Import/export .cube LUTs, live color grading for images and videos."], tr: ["3D LUT Stüdyo", ".cube LUT içe/dışa aktarım, görsel ve video için canlı renk düzenleme."] },
  { id: "exif", cat: "image", engine: "Rust Lossless", en: ["EXIF Scrubber", "Inspect GPS/camera tags and strip JPEG/PNG/WebP metadata losslessly."], tr: ["EXIF Temizleyici", "GPS ve kamera bilgilerini görseli yeniden sıkıştırmadan kayıpsız siler."] },
  { id: "erase", cat: "image", engine: "LaMa", en: ["Magic Eraser", "Brush over objects, text, or watermarks with live preview."], tr: ["Sihirli Silgi", "Nesne, yazı veya filigranı canlı önizlemeyle siler."] },
  { id: "bgremove", cat: "image", engine: "RVM / BiRefNet", en: ["Background Remover", "Temporal RVM video matting, cutouts, pure-Rust chroma key."], tr: ["Arka Plan Silici", "RVM akıcı video arka plan silme, fotoğraf dekupe ve yeşil ekran."] },
  { id: "images", cat: "image", engine: "Rust SIMD", en: ["Batch Image Tools", "Multithreaded bulk resize, format conversion, and compression."], tr: ["Toplu Görsel Araçları", "Çok çekirdekli toplu boyutlandırma ve PNG/JPG/WebP/ICO dönüşüm."] },
  { id: "qr", cat: "image", engine: "Rust QR", en: ["QR Code Studio", "Custom colors in crisp vector SVG or PNG."], tr: ["QR Kod Stüdyosu", "Özel renkli, yüksek netlikte SVG veya PNG QR kod."] },

  // Utilities & Breaks (11)
  { id: "dedupe", cat: "tools", engine: "BLAKE3 + dHash", en: ["Smart Deduplicator", "Find exact and visually similar duplicate files and move to Trash safely."], tr: ["Akıllı Kopya Bulucu", "Birebir ve görsel benzer kopyaları tarar, güvenle Çöp Kutusu'na taşır."] },
  { id: "clicker", cat: "tools", engine: "Utility", en: ["Auto Clicker", "Timed clicker with human-like timing and global hotkey."], tr: ["Otomatik Tıklayıcı", "Doğal zamanlamalı ve genel kısayollu tıklayıcı."] },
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
    nav_ch3: "Rust Core",
    nav_ch4: "Tools",
    nav_ch5: "Download",
    nav_github: "GitHub",
    nav_menu: "Menu",
    nav_close: "Close",
    motion_pause: "Pause 3D",
    motion_play: "Resume 3D",

    ch1_num: "01 / Studio",
    ch1_h1: "One offline studio for video, audio, and images.",
    ch1_p: "30 local tools rewritten in Rust + Tauri 2, built on FFmpeg and ONNX Runtime for Windows and Linux. Free under GNU GPL v3.0, without accounts or telemetry.",
    ch1_cue: "Scroll to fly through the scene, or drag the canvas to inspect.",

    ch2_num: "02 / Local Engine",
    ch2_h2: "Thirty tools. Zero cloud.",
    ch2_p: "Download, compress to exact MB limits, cut on a waveform timeline, reframe 9:16 clips, transcribe in 99 languages, grade 3D LUTs, strip EXIF tags, and split stems directly on your own hardware.",

    ch3_num: "03 / Rust Core",
    ch3_h2: "Pure Rust core. Optional AI.",
    ch3_p: "Rewritten in Rust + Tauri 2 with no Python runtime or gigabyte installer. FFmpeg and AI models (LaMa, RVM, DeepFilterNet 3, Real-ESRGAN, Whisper) download only when you confirm the prompt, verified by SHA-256.",

    ch4_num: "04 / Complete Index",
    ch4_h2: "Everything inside.",
    search_label: "Filter tools",
    search_placeholder: "Search tool or engine...",
    cat_all: "All (30)",
    cat_video: "Video (10)",
    cat_audio: "Audio (3)",
    cat_image: "Image (6)",
    cat_tools: "Utilities (11)",
    empty_title: "No tools match \"{q}\".",
    empty_clear: "Clear filter",

    ch5_num: "05 / Open Source",
    ch5_h2: "Free forever. GNU GPL v3.0.",
    ch5_p: "Every tool unlocked permanently. Rewritten in Rust + Tauri 2, with SHA-256 verification on every release asset.",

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
    nav_ch3: "Rust Çekirdek",
    nav_ch4: "Araçlar",
    nav_ch5: "İndir",
    nav_github: "GitHub",
    nav_menu: "Menü",
    nav_close: "Kapat",
    motion_pause: "3D Durdur",
    motion_play: "3D Oynat",

    ch1_num: "01 / Stüdyo",
    ch1_h1: "Video, ses ve görseller için tek çevrimdışı stüdyo.",
    ch1_p: "Rust + Tauri 2 ile yeniden yazılmış, Windows ve Linux için FFmpeg ve ONNX Runtime tabanlı 30 yerel araç. GNU GPL v3.0 ile ücretsiz, hesapsız ve telemetrisiz.",
    ch1_cue: "Sahnede ilerlemek için kaydır veya 3D objeyi çevirmek için boş alanı sürükle.",

    ch2_num: "02 / Yerel Motor",
    ch2_h2: "Otuz araç. Sıfır bulut.",
    ch2_p: "Video indir, tam MB hedefine sıkıştır, dalga formunda kes, 9:16 kadrajla, 99 dilde altyazı üret, 3D LUT uygula, EXIF sil ve vokalleri ayır. Hepsi kendi donanımında çalışır.",

    ch3_num: "03 / Rust Çekirdek",
    ch3_h2: "Saf Rust çekirdek. İsteğe bağlı AI.",
    ch3_p: "Python çalışma zamanı ve dev kurulum dosyaları yok. FFmpeg ve AI modelleri (LaMa, RVM, DeepFilterNet 3, Real-ESRGAN, Whisper) sadece sen onayladığında SHA-256 doğrulamasıyla iner.",

    ch4_num: "04 / Tüm Dizin",
    ch4_h2: "İçindeki 30 araç.",
    search_label: "Araçları süz",
    search_placeholder: "Araç veya motor ara...",
    cat_all: "Tümü (30)",
    cat_video: "Video (10)",
    cat_audio: "Ses (3)",
    cat_image: "Görsel (6)",
    cat_tools: "Araçlar (11)",
    empty_title: "\"{q}\" ile eşleşen araç bulunamadı.",
    empty_clear: "Filtreyi temizle",

    ch5_num: "05 / Açık Kaynak",
    ch5_h2: "Sonsuza dek ücretsiz. GNU GPL v3.0.",
    ch5_p: "Tüm araçlar kalıcı olarak açık. Rust + Tauri 2 ile yeniden yazıldı, her sürüm dosyası SHA-256 ile doğrulanabilir.",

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
