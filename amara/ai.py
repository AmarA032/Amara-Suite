"""Yapay zekâ araçlarının ortak motoru (ONNX Runtime): vokal ayırma, arka plan silme.

- Modeller ilk kullanımda indirilir (GitHub; MODNet Hugging Face), boyut + SHA-256 ile doğrulanır, yarıda kalan
  indirme sürer.
- Windows'ta DirectML ile NVIDIA / AMD / Intel ekran kartında çalışır; olmazsa işlemciye düşer.
- Ağır kütüphaneler (numpy, onnxruntime) sadece bu araçlar kullanılınca yüklenir: açılış hızı etkilenmez.
"""
import sys
from pathlib import Path

from .paths import data_dir
from .whisper import _download_file   # ortak: devam eden indirme + SHA-256 doğrulama

UVR = "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/"
REMBG = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/"
# MODNet (Apache-2.0, resmi depo: github.com/ZHKKKe/MODNet). ONNX hâli Hugging Face'te; sürüm sabitlendi (commit),
# dosya boyutu + SHA-256 ile doğrulanır.
MODNET = "https://huggingface.co/Xenova/modnet/resolve/fa2fa546052fba4c08921230a26cc69a333fca12/onnx/"
# Robust Video Matting (GPL-3.0, resmi depo: github.com/PeterL1n/RobustVideoMatting).
RVM = "https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/"
# LaMa Inpainting (Apache-2.0, advimman/lama; ONNX dışa aktarımı sabit commit'te). DirectML'de FFC katmanı
# 80070057 hatası verdiği için hep işlemcide çalışır (~1,5 sn).
LAMA = "https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/"

# MDX-Net parametreleri UVR'ın model tablosundan (model dosyasının son 10 MB'ının MD5'iyle eşleştirildi)
MODELS = {
    "vocals": dict(file="Kim_Vocal_2.onnx", url=UVR + "Kim_Vocal_2.onnx", size=66759214,
                   sha="ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b",
                   n_fft=7680, dim_f=3072, dim_t=256, comp=1.009, primary="vocals"),
    "instrumental": dict(file="UVR-MDX-NET-Inst_HQ_3.onnx", url=UVR + "UVR-MDX-NET-Inst_HQ_3.onnx", size=66759214,
                         sha="317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc",
                         n_fft=6144, dim_f=3072, dim_t=256, comp=1.022, primary="instrumental"),
    # 4 parça: KUIELab MDX-Net (MIT, github.com/kuielab/mdx-net-submission); n_fft = 2048 × hedef ölçeği
    # (bass 8, drums 2) — orijinal kodun get_models() tablosundan. dim_t ONNX girişinden (512).
    "drums": dict(file="kuielab_a_drums.onnx", url=UVR + "kuielab_a_drums.onnx", size=29703204,
                  sha="40f586b7091934dd6f5563f0cba8f14bad57ce88440da1098bf388ea716c2901",
                  n_fft=4096, dim_f=2048, dim_t=512, comp=1.0, primary="drums"),
    "bass": dict(file="kuielab_a_bass.onnx", url=UVR + "kuielab_a_bass.onnx", size=29703204,
                 sha="0c3e77b9963185b1ea6bb46a4b8924137d9370fc1ccdefec7b1b416ef550dcaa",
                 n_fft=16384, dim_f=2048, dim_t=512, comp=1.0, primary="bass"),
    "isnet": dict(file="isnet-general-use.onnx", url=REMBG + "isnet-general-use.onnx", size=178648008,
                  sha="60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a",
                  side=1024, mean=(0.5, 0.5, 0.5), std=(1.0, 1.0, 1.0)),
    "silueta": dict(file="silueta.onnx", url=REMBG + "silueta.onnx", size=44173029,
                    sha="75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb",
                    side=320, mean=(0.485, 0.456, 0.406), std=(0.229, 0.224, 0.225)),
    # BiRefNet lite (MIT, resmi GitHub sürümü): fotoğrafta saç ve ince kenarda en temiz sonuç (ölçüldü). Swin
    # katmanları DirectML'de çok yavaş (kare başı 13-23 sn), işlemcide ~7 sn: HEP işlemcide çalışır, sadece fotoğraf.
    "birefnet": dict(file="BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx",
                     url="https://github.com/ZhengPeng7/BiRefNet/releases/download/v1/"
                         "BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx", size=224005088,
                     sha="5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333",
                     side=1024, mean=(0.485, 0.456, 0.406), std=(0.229, 0.224, 0.225), act="sigmoid", cpu_only=True),
    "modnet": dict(file="modnet.onnx", url=MODNET + "model.onnx", size=25888640,
                   sha="07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9",
                   short=512, mean=(0.5, 0.5, 0.5), std=(0.5, 0.5, 0.5)),
    "rvm": dict(file="rvm_mobilenetv3_fp32.onnx", url=RVM + "rvm_mobilenetv3_fp32.onnx", size=14975696,
                sha="88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828"),
    # UVR De-Reverb (MIT, FoxJoy): primary = yankı (reverb), secondary (mix - primary) = temiz/kuru ses
    "reverb": dict(file="Reverb_HQ_By_FoxJoy.onnx", url=UVR + "Reverb_HQ_By_FoxJoy.onnx", size=66780123,
                   sha="233bb5c6aaa365e568659a0a81211746fa881f8f47f82d9e864fce1f7692db80",
                   n_fft=6144, dim_f=3072, dim_t=512, comp=1.035, primary="reverb"),
    "lama": dict(file="lama_fp32.onnx", url=LAMA + "lama_fp32.onnx", size=208044816,
                 sha="1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6",
                 cpu_only=True),
}
VIDEO_MODELS = ("rvm", "modnet", "isnet")       # videoda: RVM (akıcı, GPL-3.0) / kişiler (MODNet) / her konu (IS-Net)
SR = 44100
HOP = 1024


def available() -> bool:
    try:
        import numpy  # noqa: F401
        import onnxruntime  # noqa: F401
        return True
    except Exception:  # noqa: BLE001
        return False


def models_dir() -> Path:
    return data_dir() / "ai"


def model_path(mid: str) -> Path:
    return models_dir() / MODELS[mid]["file"]


def have(mid: str) -> bool:
    p = model_path(mid)
    return p.is_file() and p.stat().st_size == MODELS[mid]["size"]


def download(mid: str, progress=None, check_cancel=None) -> Path:
    m = MODELS[mid]
    if have(mid):
        return model_path(mid)
    return _download_file(m["url"], model_path(mid), m["size"], m["sha"], progress, check_cancel)


def remove_all():
    import shutil

    gpu.drop()
    shutil.rmtree(models_dir(), ignore_errors=True)


def used_bytes() -> int:
    d = models_dir()
    return sum(f.stat().st_size for f in d.glob("*") if f.is_file()) if d.is_dir() else 0


# ------------------------------------------------------------------ çalıştırma
def session(mid: str, use_gpu: bool = True):
    """→ (oturum, cihaz adı). Ekran kartı oturumu açılamazsa işlemciye düşer."""
    import onnxruntime as ort

    path = str(model_path(mid))
    opts = ort.SessionOptions()
    opts.log_severity_level = 3
    gpu = []
    if use_gpu:
        have_p = ort.get_available_providers()
        gpu = [p for p in ("CUDAExecutionProvider", "DmlExecutionProvider") if p in have_p]
    if gpu:
        try:
            o = ort.SessionOptions()
            o.log_severity_level = 3
            o.enable_mem_pattern = False                         # DirectML bunu istiyor
            o.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            s = ort.InferenceSession(path, o, providers=[gpu[0], "CPUExecutionProvider"])
            if s.get_providers()[0] == gpu[0]:
                return s, "GPU (DirectML)" if gpu[0].startswith("Dml") else "GPU (CUDA)"
        except Exception:  # noqa: BLE001
            pass
    return ort.InferenceSession(path, opts, providers=["CPUExecutionProvider"]), "CPU"


class _Holder:
    """Uygulamada aynı anda TEK yapay zekâ oturumu yaşar.

    Neden: onnxruntime-directml'de (1.24.4, son sürüm) bir DirectML oturumu kapanırken başka bir oturum hâlâ
    yaşıyorsa, yaşayan oturum bir sonraki farklı boyutlu çalıştırmada erişim ihlaliyle süreci çökertiyor
    (ölçüldü: iki oturum aç, birini kapat, diğerini 1080p'de çalıştır → çöküş). Bu yüzden oturumlar burada
    tutulur: aynı modeli isteyen işler oturumu PAYLAŞIR; farklı model isteyen iş, mevcut kullanıcılar bitene
    kadar bekler, sonra eskisi kapatılıp yenisi açılır. Hiçbir an iki oturum birden yaşamaz.

    Paylaşılan oturumda da aynı anda TEK çalıştırma olur (run_lock, bkz. run()): DirectML aynı oturumda iki
    iş parçacığından gelen Run'ı kaldırmıyor. Ölçüldü: önizleme ile asıl iş aynı anda x4plus çalıştırınca
    "GPU aygıtı kaldırıldı" (887A0005) hatası, ardından bir Run hiç dönmedi (iş takıldı, Durdur da çalışmadı).
    """

    def __init__(self):
        import threading

        self.cv = threading.Condition()
        self.run_lock = threading.Lock()
        self.key = None
        self.res = None
        self.users = 0
        self.building = False

    def acquire(self, key, factory, check=None, waiting=None, preparing=None):
        """Oturumu ver (gerekirse kur). Yeni oturum AYRI bir iş parçacığında kurulur: ilk kurulum (ağır modelde
        fp16/fp32 ölçümüyle 10-50 sn) sürerken Durdur'a basılırsa iş hemen çıkar; kurulum arkada biter ve oturum
        sonraki iş için tutucuda kalır. Kurulum sürerken başka oturum kurulmaz (aynı anda tek oturum).
        waiting(): başka model kullanımda, bekleniyor. preparing(): motor kuruluyor (bu iş ya da başkası için)."""
        import gc
        import threading

        with self.cv:
            told = said = False
            while self.building or (self.users and self.key != key):
                if self.building:
                    if preparing and not said:
                        preparing()
                        said = True
                elif waiting and not told:
                    waiting()
                    told = True
                self.cv.wait(0.25)
                if check:
                    check()             # iptal edildiyse Cancelled fırlatır (kilit 'with' ile bırakılır)
            if self.key == key and self.res is not None:
                self.users += 1
                return self.res
            if preparing and not said:
                preparing()
            self.res, self.key = None, None
            gc.collect()                # eski oturum yenisi açılmadan kapansın
            self.building = True
            box: dict = {}

            def build():
                try:
                    res, err = factory(), None
                except BaseException as e:  # noqa: BLE001
                    res, err = None, e
                with self.cv:
                    self.building = False
                    if err is None:
                        self.res, self.key = res, key
                        if not box.get("gone"):
                            self.users += 1     # bekleyen işin adına (iş uyanınca tekrar saymaz)
                    box.update(done=True, err=err)
                    self.cv.notify_all()

            threading.Thread(target=build, daemon=True, name="ai-session").start()
            try:
                while not box.get("done"):
                    self.cv.wait(0.25)
                    if check and not box.get("done"):
                        check()
            except BaseException:
                box["gone"] = True      # kilit bizde: kurulum bitince bu iş adına sayılmaz
                raise
            if box["err"] is not None:
                raise box["err"]
            return self.res

    def release(self):
        with self.cv:
            self.users = max(0, self.users - 1)
            self.cv.notify_all()

    def drop(self):
        """Kullanan yoksa oturumu kapat (ör. modeller silinince)."""
        import gc

        with self.cv:
            if not self.users and not self.building:
                self.res, self.key = None, None
                gc.collect()


gpu = _Holder()


def run(sess, feeds: dict, check=None):
    """sess.run(None, feeds), ama uygulamada aynı anda tek çağrı (bkz. _Holder). Sıra beklerken check()
    çağrılır: iptal edilen iş beklemeden çıkar (Cancelled)."""
    lock = gpu.run_lock
    while not lock.acquire(timeout=0.2):
        if check:
            check()
    try:
        return sess.run(None, feeds)
    finally:
        lock.release()


# ------------------------------------------------------------------ STFT (torch.stft / istft ile aynı)
def _window(n_fft):
    import numpy as np

    return (0.5 - 0.5 * np.cos(2 * np.pi * np.arange(n_fft) / n_fft)).astype(np.float32)   # periyodik Hann


def stft(x, n_fft, win):
    """x: [kanal, örnek] → [kanal, n_fft//2+1, kare] (center=True, yansıtmalı dolgu)."""
    import numpy as np

    pad = n_fft // 2
    x = np.pad(x, ((0, 0), (pad, pad)), mode="reflect")
    n = 1 + (x.shape[1] - n_fft) // HOP
    idx = np.arange(n_fft)[None, :] + HOP * np.arange(n)[:, None]
    frames = x[:, idx] * win                                  # [kanal, kare, n_fft]
    return np.fft.rfft(frames, axis=-1).transpose(0, 2, 1)


def istft(spec, n_fft, win, length):
    import numpy as np

    frames = np.fft.irfft(spec.transpose(0, 2, 1), n=n_fft, axis=-1).astype(np.float32) * win
    c, n, _ = frames.shape
    total = n_fft + HOP * (n - 1)
    out = np.zeros((c, total), np.float32)
    norm = np.zeros(total, np.float32)
    w2 = win * win
    for i in range(n):
        out[:, i * HOP:i * HOP + n_fft] += frames[:, i]
        norm[i * HOP:i * HOP + n_fft] += w2
    out /= np.maximum(norm, 1e-8)
    pad = n_fft // 2
    return out[:, pad:pad + length]


def separate(mix, mid: str, sess, progress=None, check_cancel=None):
    """MDX-Net: mix [2, N] float32 (44.1 kHz) → (birincil kaynak, ikincil kaynak).
    Ses ~6 sn'lik parçalara bölünür; kenar etkisi olmasın diye her parçanın iki ucundaki n_fft/2 atılır."""
    import numpy as np

    m = MODELS[mid]
    n_fft, dim_f, dim_t = m["n_fft"], m["dim_f"], m["dim_t"]
    chunk = HOP * (dim_t - 1)
    trim = n_fft // 2
    gen = chunk - 2 * trim
    win = _window(n_fft)
    n = mix.shape[1]
    pad = gen - n % gen
    padded = np.concatenate([np.zeros((2, trim), np.float32), mix, np.zeros((2, pad + trim), np.float32)], 1)
    bins = n_fft // 2 + 1
    name = sess.get_inputs()[0].name
    parts = []
    steps = list(range(0, padded.shape[1] - 2 * trim, gen))
    for k, i in enumerate(steps):
        if check_cancel:
            check_cancel()
        seg = padded[:, i:i + chunk]
        if seg.shape[1] < chunk:
            seg = np.pad(seg, ((0, 0), (0, chunk - seg.shape[1])))
        spec = stft(seg, n_fft, win)[:, :dim_f, :]           # [2, F, T] karmaşık
        x = np.stack([spec[0].real, spec[0].imag, spec[1].real, spec[1].imag])[None].astype(np.float32)
        y = run(sess, {name: x}, check_cancel)[0][0]          # [4, F, T]
        full = np.zeros((2, bins, y.shape[-1]), np.complex64)
        full[0, :dim_f] = y[0] + 1j * y[1]
        full[1, :dim_f] = y[2] + 1j * y[3]
        wav = istft(full, n_fft, win, chunk)
        parts.append(wav[:, trim:chunk - trim])
        if progress:
            progress((k + 1) / len(steps))
    primary = np.concatenate(parts, 1)[:, :n] * m["comp"]
    return primary, mix - primary


class MdxStream:
    """Akışlı MDX-Net: ses parça parça verilir, hazır olan çıktı parça parça alınır.
    Saatlik bir kayıt bile birkaç yüz MB bellekle işlenir (bütün sesi belleğe almadan).
    feed(blok) → [(birincil, ikincil), ...]; en sonda flush().
    denoise: 'En iyi kalite' — her parça hem düz hem ters çevrilmiş hâliyle işlenir, ortalaması alınır: modelin
    kendi hışırtısı birbirini götürür (UVR'deki 'Denoise output'); model iki kez çalışır (GPU'da süreye etkisi
    küçük: 12 sn'lik şarkıda %9; işlemcide ~2 kat)."""

    def __init__(self, mid: str, sess, denoise: bool = False):
        import numpy as np

        m = MODELS[mid]
        self.np = np
        self.n_fft, self.dim_f, self.comp = m["n_fft"], m["dim_f"], m["comp"]
        self.chunk = HOP * (m["dim_t"] - 1)
        self.trim = self.n_fft // 2
        self.gen = self.chunk - 2 * self.trim
        self.win = _window(self.n_fft)
        self.bins = self.n_fft // 2 + 1
        self.sess = sess
        self.denoise = bool(denoise)
        self.name = sess.get_inputs()[0].name
        self.buf = np.zeros((2, self.trim), np.float32)        # baştaki kenar payı
        self.fed = 0
        self.out = 0

    def _run(self, seg):
        np = self.np
        spec = stft(seg, self.n_fft, self.win)[:, :self.dim_f, :]
        x = np.stack([spec[0].real, spec[0].imag, spec[1].real, spec[1].imag])[None].astype(np.float32)
        y = run(self.sess, {self.name: x})[0][0]
        if self.denoise:
            y = (y - run(self.sess, {self.name: -x})[0][0]) * 0.5
        full = np.zeros((2, self.bins, y.shape[-1]), np.complex64)
        full[0, :self.dim_f] = y[0] + 1j * y[1]
        full[1, :self.dim_f] = y[2] + 1j * y[3]
        wav = istft(full, self.n_fft, self.win, self.chunk)[:, self.trim:self.chunk - self.trim]
        mix = seg[:, self.trim:self.trim + self.gen]
        prim = wav * self.comp
        return prim, mix - prim

    def _drain(self, final=False):
        res = []
        while self.buf.shape[1] >= self.chunk:
            prim, sec = self._run(self.buf[:, :self.chunk])
            keep = min(self.gen, self.fed - self.out)
            if keep > 0:
                res.append((prim[:, :keep], sec[:, :keep]))
                self.out += keep
            self.buf = self.buf[:, self.gen:]
            if final and self.out >= self.fed:
                break
        return res

    def feed(self, block):
        self.buf = self.np.concatenate([self.buf, block.astype(self.np.float32)], 1)
        self.fed += block.shape[1]
        return self._drain()

    def flush(self):
        np = self.np
        need = self.trim + self.gen - (self.buf.shape[1] - self.trim) % self.gen + self.chunk
        self.buf = np.concatenate([self.buf, np.zeros((2, need), np.float32)], 1)
        return self._drain(final=True)


# ------------------------------------------------------------------ arka plan silme (resim)
def image_mask(img, mid: str, sess):
    """PIL resmi → aynı boyutta 'L' maske (255 = ön plan). rembg'nin ön/son işlemesiyle aynı."""
    import numpy as np
    from PIL import Image

    m = MODELS[mid]
    side = m["side"]
    if m.get("act") == "sigmoid":                  # BiRefNet: 0-1 ölçek, çıktı logit → sigmoid (germe yok)
        a = np.asarray(img.convert("RGB").resize((side, side), Image.Resampling.BILINEAR), np.float32) / 255.0
    else:
        a = np.asarray(img.convert("RGB").resize((side, side), Image.Resampling.LANCZOS), np.float32)
        a = a / max(float(a.max()), 1e-6)
    a = (a - np.array(m["mean"], np.float32)) / np.array(m["std"], np.float32)
    x = a.transpose(2, 0, 1)[None].astype(np.float32)
    pred = run(sess, {sess.get_inputs()[0].name: x})[0][0, 0]
    if m.get("act") == "sigmoid":
        pred = 1.0 / (1.0 + np.exp(-pred))
    else:
        lo, hi = float(pred.min()), float(pred.max())
        pred = (pred - lo) / max(hi - lo, 1e-6)
    mask = Image.fromarray((pred * 255).clip(0, 255).astype(np.uint8), "L")
    return mask.resize(img.size, Image.Resampling.LANCZOS)


# ------------------------------------------------------------------ kenar rengi temizleme
def _box(a, r: int):
    """İki eksende kayan ortalama (kümülatif toplam), kenarlar yansıtılarak. a: [H, W, C] float32."""
    import numpy as np

    for ax in (0, 1):
        n = a.shape[ax]
        r_ = min(r, n - 1)
        if r_ < 1:
            continue
        pad = [(0, 0)] * a.ndim
        pad[ax] = (r_ + 1, r_)
        c = np.cumsum(np.pad(a, pad, mode="reflect"), axis=ax, dtype=np.float32)
        if ax == 0:
            a = (c[2 * r_ + 1:2 * r_ + 1 + n] - c[:n]) / (2 * r_ + 1)
        else:
            a = (c[:, 2 * r_ + 1:2 * r_ + 1 + n] - c[:, :n]) / (2 * r_ + 1)
    return a


def decontaminate(rgb, alpha):
    """Yarı saydam kenarlardaki eski arka plan rengini temizler. Açık zeminde çekilmiş saç, koyu yeni zeminde
    parlak bir saçak bırakıyordu (ölçüldü); kenar pikselleri rengini yakındaki kesin ön plandan (saçın kendisinden)
    alır. Renk tahmini çeyrek çözünürlükte yapılır; sadece kenar bandındaki pikseller (genelde %1-5) değişir.
    rgb [H,W,3] uint8, alpha [H,W,1] 0-1 → ön plan float32."""
    import numpy as np
    from PIL import Image

    img = rgb.astype(np.float32)
    h, w = alpha.shape[:2]
    if h < 16 or w < 16:
        return img
    ys, xs = np.nonzero((alpha[..., 0] > 0.004) & (alpha[..., 0] < 0.95))    # görünen yarı saydam kenar
    if not len(ys):
        return img
    sw, sh = max(4, w // 4), max(4, h // 4)
    c = np.asarray(Image.fromarray(rgb).resize((sw, sh), Image.Resampling.BOX), np.float32)
    a = np.asarray(Image.fromarray((alpha[..., 0] * 255).astype(np.uint8)).resize((sw, sh), Image.Resampling.BOX),
                   np.float32)[..., None] / 255.0
    wgt = np.clip((a - 0.6) / 0.35, 0.0, 1.0) ** 2                    # sadece kesin ön plan renk verir
    r = max(2, min(sw, sh) // 60)                                      # ~kenar bandı (720p: 12 px)
    num, den = _box(_box(c * wgt, r), r), _box(_box(wgt, r), r)
    est = np.where(den > 0.02, num / np.maximum(den, 1e-4), c)       # yakında ön plan yoksa kendi rengi
    # tahmini rengi kenar piksellerinde çift doğrusal örnekle (tüm kareyi büyütmekten çok ucuz)
    fy = np.clip((ys + 0.5) * (sh / h) - 0.5, 0, sh - 1)
    fx = np.clip((xs + 0.5) * (sw / w) - 0.5, 0, sw - 1)
    y0, x0 = fy.astype(np.int32), fx.astype(np.int32)
    y1, x1 = np.minimum(y0 + 1, sh - 1), np.minimum(x0 + 1, sw - 1)
    wy, wx = (fy - y0)[:, None], (fx - x0)[:, None]
    e = ((est[y0, x0] * (1 - wx) + est[y0, x1] * wx) * (1 - wy)
         + (est[y1, x0] * (1 - wx) + est[y1, x1] * wx) * wy)
    k = np.clip((0.95 - alpha[ys, xs, :]) / 0.3, 0.0, 1.0)            # kenara yaklaştıkça tahmini renk
    px = img[ys, xs]
    img[ys, xs] = px + k * (e - px)
    return img


# ------------------------------------------------------------------ arka plan silme (video)
class VideoMatte:
    """Videoda arka plan silme: her kare tek başına maskelenir (MODNet: kişiler, IS-Net: her konu), sonra kareler
    arası hareket duyarlı yumuşatma: durağan yerde yeni maske yavaş alınır (titreme söner), hareket olan yerde
    hemen alınır (iz kalmaz). Ölçüldü (bu sınıfla, portreden yapay klip, 960×540): MODNet sabit sahnede titreme
    0,90 → 0,34 (eski RVM 1,0); kaydırmada titremeyi azaltmıyor (1,45 → 1,42) ama iz de bırakmıyor."""
    BASE, THR = 0.35, 12.0      # durağan yerde yeni maskenin payı; bu kadar gri seviye fark = tam hareket

    def __init__(self, sess, mid: str, check=None):
        self.s, self.mid, self.check = sess, mid, check
        self.name = sess.get_inputs()[0].name
        self.prev = self.pgray = None

    def raw(self, rgb):
        """Tek karenin maskesi → [H, W] float32 0-1 (ekran kartı aşaması; yumuşatma yok)."""
        import numpy as np
        from PIL import Image

        m = MODELS[self.mid]
        h, w = rgb.shape[:2]
        im = Image.fromarray(rgb)
        if self.mid == "modnet":                   # kısa kenar 512, kenarlar 32'nin katı (resmi ön işleme)
            sc = m["short"] / min(w, h)
            nw, nh = max(32, round(w * sc / 32) * 32), max(32, round(h * sc / 32) * 32)
            a = np.asarray(im.resize((nw, nh), Image.Resampling.BILINEAR), np.float32) / 255.0
        else:                                      # IS-Net: rembg ön işlemesi; çıktı zaten 0-1, germe YOK
            side = m["side"]                       # (kare kare min-max germe maskeyi oynatıyordu)
            a = np.asarray(im.resize((side, side), Image.Resampling.BILINEAR), np.float32)
            a = a / max(float(a.max()), 1e-6)
        a = (a - np.array(m["mean"], np.float32)) / np.array(m["std"], np.float32)
        y = run(self.s, {self.name: a.transpose(2, 0, 1)[None].astype(np.float32)}, self.check)[0][0, 0]
        y8 = (np.clip(y, 0, 1) * 255 + 0.5).astype(np.uint8)
        return np.asarray(Image.fromarray(y8).resize((w, h), Image.Resampling.BILINEAR), np.float32) / 255.0

    def __call__(self, rgb):
        """rgb: [H, W, 3] uint8 → alfa [H, W, 1] float32 0-1"""
        return self.smooth(rgb, self.raw(rgb))

    def smooth(self, rgb, a):
        """Kareler arası yumuşatma (işlemci aşaması). Kareler SIRAYLA verilmeli. → alfa [H, W, 1]"""
        import numpy as np
        from PIL import Image

        h, w = a.shape
        g = np.asarray(Image.fromarray(rgb).convert("L").resize((max(1, w // 4), max(1, h // 4)),
                                                               Image.Resampling.BILINEAR), np.float32)
        if self.prev is not None and self.prev.shape == a.shape:
            mot = np.abs(g - self.pgray).clip(0, 255).astype(np.uint8)
            mot = np.asarray(Image.fromarray(mot).resize((w, h), Image.Resampling.BILINEAR), np.float32)
            k = self.BASE + (1.0 - self.BASE) * np.clip(mot / self.THR, 0.0, 1.0)
            a = self.prev + k * (a - self.prev)
        self.prev, self.pgray = a, g
        return a[..., None]


class RvmMatte:
    """Robust Video Matting (GPL-3.0): önceki karelerin hafızasını (r1..r4) taşır — videoda saç ve ellerde
    titreme neredeyse sıfır, ayrıca renk temizlenmiş ön plan (fgr) üretir."""

    def __init__(self, sess, check=None):
        import numpy as np

        self.s, self.check = sess, check
        self.rec = [np.zeros((1, 1, 1, 1), np.float32) for _ in range(4)]

    def step(self, rgb):
        """rgb [H, W, 3] uint8 → (alpha [H, W, 1] float32 0-1, fg [H, W, 3] float32 0-255)"""
        import numpy as np

        h, w = rgb.shape[:2]
        ratio = np.array([min(512.0 / max(h, w), 1.0)], np.float32)
        src = rgb.astype(np.float32).transpose(2, 0, 1)[None] / 255.0
        feeds = {"src": src, "r1i": self.rec[0], "r2i": self.rec[1], "r3i": self.rec[2], "r4i": self.rec[3],
                 "downsample_ratio": ratio}
        fgr, pha, r1, r2, r3, r4 = run(self.s, feeds, self.check)
        self.rec = [r1, r2, r3, r4]
        alpha = np.clip(pha[0, 0], 0.0, 1.0)[..., None]
        fg = np.clip(fgr[0].transpose(1, 2, 0) * 255.0, 0.0, 255.0)
        return alpha, fg


# ------------------------------------------------------------------ nesne / filigran silme (LaMa)
def inpaint_lama(img, mask_img, sess, check=None):
    """PIL RGB resim + PIL 'L' maske (255 = silinecek yer) → temizlenmiş PIL RGB resim.
    Maskelenen bölgenin çevresini yeterli bağlamla kırpıp 512×512'de LaMa'ya verir, sonra yalnız maskelenen
    pikselleri yumuşak kenarla orijinal çözünürlüklü resme geri harmanlar (geri kalanı %100 kayıpsız kalır)."""
    import numpy as np
    from PIL import Image, ImageFilter

    rgb = img.convert("RGB")
    msk = mask_img.convert("L")
    if msk.size != rgb.size:
        msk = msk.resize(rgb.size, Image.Resampling.NEAREST)
    # kenar kalıntısı olmasın diye maskeyi hafifçe genişlet
    msk_bin = msk.point(lambda v: 255 if v > 32 else 0).filter(ImageFilter.MaxFilter(5))
    bbox = msk_bin.getbbox()
    if bbox is None:
        return rgb.copy()
    w, h = rgb.size
    x0, y0, x1, y1 = bbox
    bw, bh = x1 - x0, y1 - y0
    side = max(512, int(max(bw, bh) * 2.1))
    if side >= min(w, h) * 0.92:
        cx0, cy0, cx1, cy1 = 0, 0, w, h
    else:
        mx, my = (x0 + x1) // 2, (y0 + y1) // 2
        half = side // 2
        cx0 = max(0, min(w - side, mx - half))
        cy0 = max(0, min(h - side, my - half))
        cx1, cy1 = min(w, cx0 + side), min(h, cy0 + side)
    crop_im = rgb.crop((cx0, cy0, cx1, cy1))
    crop_m = msk_bin.crop((cx0, cy0, cx1, cy1))
    cw, ch = crop_im.size
    im512 = np.asarray(crop_im.resize((512, 512), Image.Resampling.LANCZOS), np.float32) / 255.0
    m512 = (np.asarray(crop_m.resize((512, 512), Image.Resampling.NEAREST), np.float32) > 127.0).astype(np.float32)
    feeds = {
        "image": im512.transpose(2, 0, 1)[None].astype(np.float32),
        "mask": m512[None, None].astype(np.float32),
    }
    pred = run(sess, feeds, check)[0][0]                         # [3, 512, 512], 0..255 float32
    pred_u8 = np.clip(pred.transpose(1, 2, 0), 0.0, 255.0).astype(np.uint8)
    filled = Image.fromarray(pred_u8, "RGB").resize((cw, ch), Image.Resampling.LANCZOS)
    # yumuşak kenarla sadece silinen bölgeyi orijinal resme yerleştir
    feather = crop_m.filter(ImageFilter.GaussianBlur(max(2.0, min(cw, ch) * 0.006)))
    fa = np.asarray(feather, np.float32)[..., None] / 255.0
    orig_a = np.asarray(crop_im, np.float32)
    fill_a = np.asarray(filled, np.float32)
    blended = np.clip(fill_a * fa + orig_a * (1.0 - fa), 0, 255).astype(np.uint8)
    out = rgb.copy()
    out.paste(Image.fromarray(blended, "RGB"), (cx0, cy0))
    return out


# ------------------------------------------------------------------ renk anahtarı (yeşil / mavi perde)
def _uv(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    return -0.169 * r - 0.331 * g + 0.5 * b, 0.5 * r - 0.419 * g - 0.081 * b


def chroma_alpha(rgb, key_rgb, similarity=0.3, blend=0.1):
    """FFmpeg'in chromakey filtresiyle aynı mantık: renk (U,V) uzaklığı benzerlik eşiğinin altındaysa saydam.
    rgb: [H,W,3] uint8 → alfa [H,W,1] float 0-1"""
    import numpy as np

    f = rgb.astype(np.float32) / 255.0
    u, v = _uv(f)
    ku, kv = _uv(np.array(key_rgb, np.float32) / 255.0)
    d = np.sqrt((u - ku) ** 2 + (v - kv) ** 2) / 0.7071
    if blend > 1e-4:
        a = np.clip((d - similarity) / blend, 0.0, 1.0)
    else:
        a = (d > similarity).astype(np.float32)
    return a[..., None]


def despill(rgb, alpha, key_rgb):
    """Kenarlardaki yeşil/mavi yansımayı azaltır (sadece yarı saydam ve kenara yakın piksellerde)."""
    import numpy as np

    f = rgb.astype(np.float32)
    ch = int(np.argmax(key_rgb))                 # perdenin baskın kanalı (yeşil=1, mavi=2)
    others = [c for c in range(3) if c != ch]
    limit = np.maximum(f[..., others[0]], f[..., others[1]])
    w = np.clip((1.0 - alpha[..., 0]) * 3.0, 0.0, 1.0) + 0.35 * (alpha[..., 0] < 0.999)
    w = np.clip(w, 0, 1)
    f[..., ch] = f[..., ch] - np.clip(f[..., ch] - limit, 0, None) * w
    return f.clip(0, 255).astype(np.uint8)


def is_frozen_without_ai() -> bool:
    """Paketlenmiş uygulamada AI kütüphaneleri yoksa (eski derleme) True."""
    return getattr(sys, "frozen", False) and not available()


def missing_text() -> str:
    """Yapay zekâ kütüphaneleri yokken gösterilecek yazı. Paketli sürümde 'güncelle'; kaynak koddan
    çalıştırılıyorsa (geliştirici) hangi Python'a ne kurulacağı."""
    from .i18n import t

    if getattr(sys, "frozen", False):
        return t("ai.missing")
    return t("ai.missing_src", py=sys.executable)
