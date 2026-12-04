/**
 * Amara Suite — Bilingual Copy & Tool Index (EN + TR)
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

export const SCREENSHOTS = [
  { id: "home", src: "assets/shots/01_home.webp", en: "Home", tr: "Ana Ekran", altEn: "Amara Suite home screen with quick drop area and navigation", altTr: "Amara Suite ana ekranı, dosya bırakma alanı ve yan menü" },
  { id: "cut", src: "assets/shots/05_cut_trim.webp", en: "Cut & Trim", tr: "Kes & Kırp", altEn: "Amara Suite Cut and Trim timeline with audio waveform", altTr: "Amara Suite Kes ve Kırp zaman çizelgesi ve ses dalga formu" },
  { id: "erase", src: "assets/shots/09_magic_eraser.webp", en: "Magic Eraser", tr: "Sihirli Silgi", altEn: "Amara Suite Magic Eraser brush canvas powered by LaMa", altTr: "Amara Suite Sihirli Silgi fırça tuvali (LaMa)" },
];

export const TOOLS = [
  // Video (10)
  { id: "download", cat: "video", engine: "yt-dlp", en: ["Video Downloader", "Save video or audio from YouTube, TikTok, Instagram, X, Twitch, and playlists."], tr: ["Video İndirici", "YouTube, TikTok, Instagram, X, Twitch ve oynatma listelerinden video veya ses indirir."] },
  { id: "compress", cat: "video", engine: "FFmpeg / NVENC", en: ["Target-Size Compressor", "Hit an exact MB limit (Discord 10 MB, WhatsApp, custom) with split preview."], tr: ["Hedef Boyut Sıkıştırıcı", "Discord 10 MB, WhatsApp veya özel MB sınırına bölünmüş önizlemeyle tam oturur."] },
  { id: "cut", cat: "video", engine: "FFmpeg", en: ["Cut & Trim", "Multi-segment timeline with audio waveform and automatic silence removal."], tr: ["Kes & Kırp", "Ses dalga formlu zaman çizelgesi, parça bölme ve otomatik sessizlik temizleme."] },
  { id: "vertical", cat: "video", engine: "OpenCV / FFmpeg", en: ["Vertical Video (9:16)", "Face-tracked reframing or blurred backdrop for Shorts, Reels, and TikTok."], tr: ["Dikey Video (9:16)", "Shorts, Reels ve TikTok için yüz takipli kadraj veya bulanık arka plan."] },
  { id: "upscale", cat: "video", engine: "Real-ESRGAN", en: ["AI Upscaler", "2x and 4x photo, anime, and video upscaling on GPU or CPU."], tr: ["AI Netleştirici", "Fotoğraf, anime ve videoları ekran kartı veya işlemcide 2x ve 4x büyütür."] },
  { id: "interpolate", cat: "video", engine: "RIFE v4.6", en: ["FPS Booster", "Frame interpolation to 60 fps, 120 fps, or smooth slow-motion."], tr: ["Kare Hızı Artırıcı", "Videoları 60 fps, 120 fps veya akıcı ağır çekime çıkarır."] },
  { id: "subtitles", cat: "video", engine: "Whisper", en: ["Offline Subtitles", "Speech-to-text in 99 languages with SRT/VTT export or hard burn-in."], tr: ["Çevrimdışı Altyazı", "99 dilde konuşmayı metne çevirir; SRT/VTT dışa aktarır veya videoya gömer."] },
  { id: "convert", cat: "video", engine: "FFmpeg", en: ["Format Converter", "Convert between MP4, MKV, WebM, MOV, MP3, FLAC, WAV, AAC, OGG, and Opus."], tr: ["Format Dönüştürücü", "MP4, MKV, WebM, MOV, MP3, FLAC, WAV, AAC, OGG ve Opus arasında dönüştürür."] },
  { id: "speed", cat: "video", engine: "FFmpeg", en: ["Speed, Reverse & Loop", "Adjust speed from 0.25x to 4x with preserved pitch, reverse, or boomerang."], tr: ["Hız, Ters & Döngü", "Sesi inceltmeden 0.25x ile 4x arası hızlandırma, ters çevirme ve döngü."] },
  { id: "gif", cat: "video", engine: "FFmpeg", en: ["GIF Maker", "Two-pass 256-color custom palette GIF export from any clip."], tr: ["GIF Üretici", "Özel 256 renk paletiyle kliplerden temiz ve küçük GIF üretir."] },

  // Audio (3)
  { id: "enhance", cat: "audio", engine: "DeepFilterNet 3", en: ["Voice Enhance", "48 kHz noise removal and UVR Reverb HQ echo cleanup; copies video losslessly."], tr: ["Ses Temizleyici", "48 kHz gürültü ve oda yankısı temizliği; videoda görüntüyü yeniden kodlamaz."] },
  { id: "vocals", cat: "audio", engine: "UVR MDX-Net", en: ["Vocal & Stem Splitter", "Separate vocals, instrumentals, drums, or bass locally."], tr: ["Vokal & Altyapı Ayırıcı", "Şarkı ve videolardan vokal, altyapı, davul veya bas kanallarını ayırır."] },
  { id: "normalize", cat: "audio", engine: "EBU R128", en: ["Loudness Normalizer", "Level audio tracks to standard -16 LUFS without clipping."], tr: ["Ses Seviyesi Dengeleyici", "Kısık veya patlayan kayıtları EBU R128 (-16 LUFS) düzeyine dengeler."] },

  // Image (4)
  { id: "erase", cat: "image", engine: "LaMa", en: ["Magic Eraser", "Brush over objects, text, or watermarks with live before/after preview."], tr: ["Sihirli Silgi", "Fotoğraftaki nesne, yazı veya filigranı fırçayla seçip canlı önizlemeyle siler."] },
  { id: "bgremove", cat: "image", engine: "RVM / BiRefNet", en: ["Background Remover", "Temporal RVM video matting, photo cutouts, and green/blue screen chroma key."], tr: ["Arka Plan Silici", "RVM ile akıcı video arka plan silme, fotoğraf dekupe ve yeşil/mavi perde."] },
  { id: "images", cat: "image", engine: "Pillow", en: ["Batch Image Tools", "Bulk resize, format conversion (PNG, JPG, WebP, AVIF), and compression."], tr: ["Toplu Görsel Araçları", "Yüzlerce PNG, JPG, WebP ve AVIF görseli topluca boyutlandırır ve sıkıştırır."] },
  { id: "qr", cat: "image", engine: "QRCode", en: ["QR Code Studio", "Create custom colored QR codes with optional center logo."], tr: ["QR Kod Stüdyosu", "Özel renkli ve isteğe bağlı ortası logolu QR kodlar üretir."] },

  // Utilities & Breaks (10)
  { id: "clicker", cat: "tools", engine: "Utility", en: ["Auto Clicker", "Timed cursor clicker with coordinate lock and global hotkey."], tr: ["Otomatik Tıklayıcı", "Ayarlanabilir aralık, koordinat kilidi ve genel kısayol desteği."] },
  { id: "pomodoro", cat: "tools", engine: "Utility", en: ["Pomodoro Timer", "Work and break cycles with tray status and quiet audio cues."], tr: ["Pomodoro Zamanlayıcı", "Sistem tepsisi destekli çalışma ve mola döngüsü zamanlayıcısı."] },
  { id: "calculator", cat: "tools", engine: "Utility", en: ["Scientific Calculator", "Keyboard-driven expression calculator with history tape."], tr: ["Bilimsel Hesap Makinesi", "Geçmiş kayıtlı, klavye odaklı ifade hesaplayıcı."] },
  { id: "drive", cat: "tools", engine: "Utility", en: ["Drive Direct Link", "Convert Google Drive share links into direct download URLs."], tr: ["Drive Direkt Bağlantı", "Google Drive paylaşım linklerini doğrudan indirme adresine çevirir."] },
  { id: "mines", cat: "tools", engine: "Break", en: ["Minesweeper", "Built-in classic board for long export waits."], tr: ["Mayın Tarlası", "Uzun dışa aktarım beklemeleri için yerleşik klasik oyun."] },
  { id: "snake", cat: "tools", engine: "Break", en: ["Snake", "Minimal 60 fps arcade snake matched to the active theme."], tr: ["Yılan", "Seçili temaya uyan yalın 60 fps yılan oyunu."] },
  { id: "wheel", cat: "tools", engine: "Utility", en: ["Spin Wheel", "Custom option wheel with physics deceleration."], tr: ["Karar Çarkı", "Özelleştirilebilir seçenekli kura ve karar çarkı."] },
  { id: "random", cat: "tools", engine: "Utility", en: ["Random & Dice", "Number generator, list shuffler, and multi-sided dice."], tr: ["Rastgele & Zar", "Sayı üretici, liste karıştırıcı ve çok yüzlü zar."] },
  { id: "coin", cat: "tools", engine: "Utility", en: ["Coin Flip", "Simple heads-or-tails toss with streak history."], tr: ["Yazı Tura", "İstatistik tutan hızlı yazı tura."] },
  { id: "love", cat: "tools", engine: "Break", en: ["Name Matcher", "Lighthearted name compatibility toy in the extras drawer."], tr: ["Uyum Ölçer", "Ekstralar bölümünde yer alan eğlencelik isim uyumu aracı."] },
];

export const COPY = {
  en: {
    skip_content: "Skip to main content",
    nav_tools: "Tools",
    nav_specs: "Architecture",
    nav_github: "GitHub",
    nav_menu: "Menu",
    nav_close: "Close",

    hero_h1: "One offline desktop studio for video, audio, and images.",
    hero_sub: "Amara Suite brings 27 local tools into a single Windows and Linux application. Built with FFmpeg and ONNX Runtime, free under GNU GPL v3.0, with no account and no telemetry.",
    dl_win: "Download for Windows",
    dl_lin: "Download for Linux",
    dl_mobile_cta: "Copy download page link",
    dl_mobile_note: "Browsing on {os}. Amara Suite runs on 64-bit Windows 10/11 and Linux.",
    dl_copied: "Link copied",
    dl_alt_lin: "Linux .tar.gz ({mb} MB)",
    dl_alt_win: "Windows Setup ({mb} MB)",
    dl_sha: "Copy SHA-256",
    dl_sha_copied: "SHA-256 copied",
    dl_itch: "itch.io",
    motion_pause: "Pause horizon",
    motion_play: "Resume horizon",

    tools_h2: "Twenty-seven tools, four drawers.",
    tools_sub: "Everything runs locally on your own disk. Filter by category or search by name or engine.",
    search_label: "Filter tools",
    search_placeholder: "Search tool or engine...",
    cat_all: "All (27)",
    cat_video: "Video (10)",
    cat_audio: "Audio (3)",
    cat_image: "Image (4)",
    cat_tools: "Utilities (10)",
    col_tool: "Tool",
    col_desc: "Function",
    col_engine: "Engine",
    empty_title: "No tools match \"{q}\".",
    empty_clear: "Clear filter",

    spec_h2_left: "Small installer, optional AI.",
    spec_p_left: "The desktop setup stays lean because zero AI weights are bundled. Models for subtitles, upscaling, erasing, matting, and voice cleanup download inside the app only when you ask for them, verified by SHA-256 and removable in one click.",
    spec_k1: "Windows installer",
    spec_k2: "Linux archive",
    spec_k3: "Bundled AI weights",
    spec_v3: "0 MB (downloaded on first use)",
    spec_k4: "Languages & themes",
    spec_v4: "10 languages (including RTL & CJK), 15 themes",

    spec_h2_right: "Free under GNU GPL v3.0.",
    spec_p_right: "Every feature is unlocked permanently. Automatic updates check Ed25519 cryptographic signatures (.sig) and SHA-256 hashes before installing. You can inspect the source code, build it yourself, or support development optionally.",
    rel_status_loading: "Checking latest GitHub release...",
    rel_status_ready: "Verified from GitHub Releases: v{v}",
    rel_status_err: "Showing cached release metadata: v{v}",
    sha_label: "Release SHA-256 ({os})",
    link_source: "Source on GitHub",
    link_releases: "All Releases",
    link_coffee: "Buy Me a Coffee",

    footer_copy: "Amara Suite · GNU GPL v3.0 · Windows & Linux",
  },

  tr: {
    skip_content: "Ana içeriğe geç",
    nav_tools: "Araçlar",
    nav_specs: "Mimari",
    nav_github: "GitHub",
    nav_menu: "Menü",
    nav_close: "Kapat",

    hero_h1: "Video, ses ve görseller için tek çevrimdışı masaüstü stüdyosu.",
    hero_sub: "Amara Suite, 27 yerel aracı Windows ve Linux için tek bir uygulamada toplar. FFmpeg ve ONNX Runtime ile çalışır; GNU GPL v3.0 lisanslı, ücretsiz, hesapsız ve telemetrisizdir.",
    dl_win: "Windows için İndir",
    dl_lin: "Linux için İndir",
    dl_mobile_cta: "İndirme sayfası linkini kopyala",
    dl_mobile_note: "{os} üzerinden görüntülüyorsun. Amara Suite 64-bit Windows 10/11 ve Linux'ta çalışır.",
    dl_copied: "Link kopyalandı",
    dl_alt_lin: "Linux .tar.gz ({mb} MB)",
    dl_alt_win: "Windows Kurulum ({mb} MB)",
    dl_sha: "SHA-256 Kopyala",
    dl_sha_copied: "SHA-256 kopyalandı",
    dl_itch: "itch.io",
    motion_pause: "Ufku durdur",
    motion_play: "Ufku oynat",

    tools_h2: "Yirmi yedi araç, dört kategori.",
    tools_sub: "Her şey kendi diskinde çevrimdışı çalışır. Kategoriye göre süz veya araç ya da motor adıyla ara.",
    search_label: "Araçları süz",
    search_placeholder: "Araç veya motor ara...",
    cat_all: "Tümü (27)",
    cat_video: "Video (10)",
    cat_audio: "Ses (3)",
    cat_image: "Görsel (4)",
    cat_tools: "Araçlar (10)",
    col_tool: "Araç",
    col_desc: "İşlev",
    col_engine: "Motor",
    empty_title: "\"{q}\" ile eşleşen araç bulunamadı.",
    empty_clear: "Filtreyi temizle",

    spec_h2_left: "Küçük kurulum, isteğe bağlı yapay zekâ.",
    spec_p_left: "Kurulum dosyası hafiftir çünkü hiçbir yapay zekâ modeli varsayılan olarak gömülmez. Altyazı, netleştirme, nesne silme, arka plan ve ses temizleme modelleri yalnızca ilk kullandığında SHA-256 doğrulamasıyla iner ve tek tıkla silinebilir.",
    spec_k1: "Windows kurulumu",
    spec_k2: "Linux arşivi",
    spec_k3: "Varsayılan gömülü AI",
    spec_v3: "0 MB (yalnızca ilk kullanımda iner)",
    spec_k4: "Dil ve tema",
    spec_v4: "10 dil (Arapça RTL ve CJK dahil), 15 tema",

    spec_h2_right: "GNU GPL v3.0 altında ücretsiz.",
    spec_p_right: "Tüm araçlar kalıcı olarak açıktır. Otomatik güncelleyici kurulumdan önce Ed25519 imzasını (.sig) ve SHA-256 özetini doğrular. Kaynak kodu inceleyebilir, kendin derleyebilir veya istersen gelişime destek olabilirsin.",
    rel_status_loading: "Son GitHub sürümü denetleniyor...",
    rel_status_ready: "GitHub Releases üzerinden doğrulandı: v{v}",
    rel_status_err: "Kayıtlı sürüm bilgisi gösteriliyor: v{v}",
    sha_label: "Sürüm SHA-256 ({os})",
    link_source: "GitHub Kaynak Kodu",
    link_releases: "Tüm Sürümler",
    link_coffee: "Buy Me a Coffee",

    footer_copy: "Amara Suite · GNU GPL v3.0 · Windows & Linux",
  },
};
