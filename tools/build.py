"""Amara Suite derleme hattı.

    python tools/build.py
    python tools/build.py --stock-bootloader   (sadece deneme derlemesi: hazır PyInstaller başlatıcısıyla)

0. PyInstaller başlatıcısı kaynaktan derlenmiş mi (tools/build_bootloader.py): değilse durur. Hazır başlatıcı
   bazı antivirüslerde (Bkav vb.) yanlış alarm veriyor; yayınlanacak derleme kendi başlatıcımızla yapılır.
1. İkonu üretir (assets/app_icon.ico)
2. Uygulamayı derler      -> dist/Amara Suite/Amara Suite.exe   (klasör; hızlı açılış)
3. Gereksiz dosyaları atar (yazılımsal OpenGL, Qt çevirileri)
4. Paketler               -> build/payload.zip
5. Kurulumu derler        -> dist/Amara Suite Setup.exe         (tek dosya, dağıtılacak olan bu)
"""
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Türkçe Windows'ta çıktı bir dosyaya / boruya gidince kodlama cp1254 oluyor; '→', '✓' gibi karakterler çökertmesin
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")
sys.path.insert(0, str(ROOT))
from amara import APP_NAME, VERSION  # noqa: E402

BUILD, DIST = ROOT / "build", ROOT / "dist"
SEP = ";"  # Windows --add-data ayırıcısı

_UNUSED_QT = ["QtQml", "QtQuick", "QtQuickWidgets", "QtQuick3D", "QtQuickControls2", "QtPdf", "QtPdfWidgets",
              "QtWebEngineCore", "QtWebEngineWidgets", "QtWebEngineQuick", "QtWebChannel", "QtWebSockets", "QtWebView",
              "QtHttpServer", "QtSql", "QtTest", "QtDesigner", "QtUiTools", "QtHelp", "QtBluetooth", "QtNfc",
              "QtPositioning", "QtLocation", "QtSensors", "QtSerialPort", "QtSerialBus",
              "QtSvgWidgets", "QtXml", "QtCharts", "QtDataVisualization", "QtGraphs", "QtGraphsWidgets",
              "Qt3DCore", "Qt3DRender", "Qt3DInput", "Qt3DLogic", "Qt3DAnimation", "Qt3DExtras", "QtRemoteObjects",
              "QtScxml", "QtStateMachine", "QtTextToSpeech", "QtSpatialAudio", "QtNetworkAuth", "QtDBus", "QtConcurrent",
              "QtAxContainer", "QtCanvasPainter"]
# PyQt6 (GPL) asla pakete girmesin: satış için LGPL olan PySide6 kullanılıyor
# numpy + onnxruntime yapay zekâ araçları için pakette (vokal ayırma, arka plan silme). onnxruntime'ın
# sadece model dönüştürme/eğitim araçlarında kullandığı ağır paketler (sympy ~60 MB) dışarıda kalır.
APP_EXCLUDES = ["tkinter", "unittest", "pydoc", "doctest", "pdb", "PyInstaller", "PyQt6", "PyQt5", "sympy", "mpmath",
                "onnxruntime.transformers", "onnxruntime.quantization", "onnxruntime.tools", "onnx", "torch",
                "matplotlib", "scipy", "IPython"] + [f"PySide6.{m}" for m in _UNUSED_QT]
SETUP_EXCLUDES = APP_EXCLUDES + ["PySide6.QtOpenGL", "PySide6.QtOpenGLWidgets",
                                 "PySide6.QtMultimedia", "PySide6.QtMultimediaWidgets", "PySide6.QtNetwork", "yt_dlp",
                                 "PIL", "qrcode", "pynput", "amara.pages", "amara.workers", "onnxruntime",
                                 "amara.ai", "amara.ai_jobs"]
# 2.1: kurulum da Ufuk'la açılır (fareyi izleyen ışık, toz, açılışta yanan ufuk). Işığın işlemci yolu numpy ister:
# kurulum ~15 MB büyür ama uygulamadakiyle birebir aynı görünür. Ekran kartı katmanı (OpenGL) kurulumda yok.


def version_file(path: Path, description: str, filename: str):
    v = tuple(int(x) for x in VERSION.split(".")) + (0,) * (4 - len(VERSION.split(".")))
    path.write_text(f"""VSVersionInfo(
  ffi=FixedFileInfo(filevers={v}, prodvers={v}, mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([StringTable('040904B0', [
      StringStruct('CompanyName', 'Amara'),
      StringStruct('FileDescription', '{description}'),
      StringStruct('FileVersion', '{VERSION}'),
      StringStruct('InternalName', '{APP_NAME}'),
      StringStruct('OriginalFilename', '{filename}'),
      StringStruct('ProductName', '{APP_NAME}'),
      StringStruct('ProductVersion', '{VERSION}')])]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
""", encoding="utf-8")


def pyinstaller(args: list[str]):
    cmd = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--log-level", "WARN",
           "--workpath", str(BUILD / "pyi"), "--specpath", str(BUILD), "--distpath", str(DIST), *args]
    print(">", " ".join(a if " " not in a else f'"{a}"' for a in cmd[3:]), flush=True)
    subprocess.run(cmd, cwd=ROOT, check=True)


def size_mb(p: Path) -> float:
    if p.is_file():
        return p.stat().st_size / 1e6
    return sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) / 1e6


def bootloader_ok() -> bool:
    """Kurulu PyInstaller başlatıcısı bizim kaynaktan derlediğimiz mi (tools/build_bootloader.py --check)."""
    import os

    r = subprocess.run([sys.executable, str(ROOT / "tools" / "build_bootloader.py"), "--check"],
                       capture_output=True, text=True, encoding="utf-8", errors="replace",
                       env=dict(os.environ, PYTHONIOENCODING="utf-8"))
    text = "      " + (r.stdout.strip() or r.stderr.strip())
    enc = sys.stdout.encoding or "utf-8"      # Türkçe Windows konsolu (cp1254) her karakteri yazamaz: çökmesin
    print(text.encode(enc, "replace").decode(enc, "replace"), flush=True)
    return r.returncode == 0


def main():
    t0 = time.time()
    stock_ok = "--stock-bootloader" in sys.argv
    print("[0/5] Başlatıcı", flush=True)
    own = bootloader_ok()
    if not own and not stock_ok:
        raise SystemExit("Durdu: yayın derlemesi kendi derlediğimiz başlatıcıyla yapılır. "
                         "Önce: python tools/build_bootloader.py  (deneme için: --stock-bootloader)")
    BUILD.mkdir(exist_ok=True)
    DIST.mkdir(exist_ok=True)
    icon = ROOT / "assets" / "app_icon.ico"

    print("[1/5] İkon + lisans bildirimleri", flush=True)
    subprocess.run([sys.executable, str(ROOT / "tools" / "make_icon.py")], check=True)
    # üçüncü taraf lisansları her derlemede yenilenir (simge/font/kütüphane bildirimi pakette olmadan satılmasın)
    subprocess.run([sys.executable, str(ROOT / "tools" / "collect_licenses.py")], check=True)

    print("[2/5] Uygulama derleniyor", flush=True)
    version_file(BUILD / "version_app.txt", APP_NAME, f"{APP_NAME}.exe")
    app_args = ["--windowed", "--onedir", "--name", APP_NAME, "--icon", str(icon),
                "--version-file", str(BUILD / "version_app.txt"),
                "--add-data", f"{ROOT / 'locales'}{SEP}locales", "--add-data", f"{ROOT / 'assets'}{SEP}assets",
                "--add-data", f"{ROOT / 'licenses'}{SEP}licenses",
                "--collect-submodules", "amara", "--paths", str(ROOT),
                # YouTube JS çözücü betikleri (.js veri dosyaları; yt-dlp'nin kancası da ekliyor, garanti olsun)
                "--collect-data", "yt_dlp_ejs"]
    for m in APP_EXCLUDES:
        app_args += ["--exclude-module", m]
    pyinstaller(app_args + [str(ROOT / "Main.py")])
    app_dir = DIST / APP_NAME

    print("[3/5] Temizlik", flush=True)
    q = app_dir / "_internal" / "PySide6"
    # Sanal klavye / SVG eklentileri Qt Quick + QML'i (~15 MB) sürüklüyor; uygulama bunları kullanmıyor
    # (PE bağımlılık analiziyle doğrulandı: Core/Gui/Widgets/Multimedia hiçbirini istemiyor).
    unused = [q / n for n in ("Qt6Quick.dll", "Qt6Qml.dll", "Qt6QmlModels.dll", "Qt6QmlMeta.dll",
                              "Qt6QmlWorkerScript.dll", "Qt6VirtualKeyboard.dll")]  # Qt6Svg: simgeler için gerekli
    # Qt6OpenGL(+Widgets): Ufuk modu küreyi ekran kartında çiziyor (yoksa işlemci yedeği); yazılımsal OpenGL atılır
    unused += [q / "plugins" / "platforminputcontexts", q / "plugins" / "iconengines",
               q / "plugins" / "imageformats" / "qsvg.dll", q / "plugins" / "styles"]
    for junk in (q / "opengl32sw.dll", q / "translations", q / "Qt6" / "bin" / "opengl32sw.dll", q / "Qt6" / "translations",
                 *unused):
        if junk.is_dir():
            shutil.rmtree(junk, ignore_errors=True)
        elif junk.exists():
            junk.unlink()
    print(f"      uygulama klasörü: {size_mb(app_dir):.0f} MB", flush=True)

    print("[4/5] Paket", flush=True)
    payload = BUILD / "payload.zip"
    payload.unlink(missing_ok=True)
    with zipfile.ZipFile(payload, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for f in sorted(app_dir.rglob("*")):
            if f.is_file():
                z.write(f, f.relative_to(app_dir).as_posix())
    print(f"      payload.zip: {size_mb(payload):.0f} MB", flush=True)

    print("[5/5] Kurulum derleniyor", flush=True)

    def build_setup(name: str, extra_data: list[str]):
        version_file(BUILD / "version_setup.txt", name, f"{name}.exe")
        args = ["--windowed", "--onefile", "--name", name, "--icon", str(icon),
                "--version-file", str(BUILD / "version_setup.txt"),
                "--add-data", f"{payload}{SEP}.", "--add-data", f"{ROOT / 'locales'}{SEP}locales",
                "--add-data", f"{ROOT / 'assets'}{SEP}assets", "--paths", str(ROOT), *extra_data]
        for m in SETUP_EXCLUDES:
            args += ["--exclude-module", m]
        pyinstaller(args + [str(ROOT / "installer" / "setup_main.py")])
        return DIST / f"{name}.exe"

    setup = build_setup(f"{APP_NAME} Setup", [])
    print(f"\nBitti ({time.time() - t0:.0f} sn)")
    print(f"  Kurulum     : {setup}  ({size_mb(setup):.0f} MB)   → GitHub Releases & itch.io")
    print(f"  Uygulama    : {app_dir / (APP_NAME + '.exe')}")
    if not own:
        print("  UYARI       : hazır PyInstaller başlatıcısıyla derlendi; bu derlemeyi YAYINLAMA (antivirüs riski)")


if __name__ == "__main__":
    main()
