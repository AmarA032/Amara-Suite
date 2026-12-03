"""AI Upscaler motoru: Real-ESRGAN (resim + video), ONNX Runtime ile (DirectML ekran kartı / işlemci).

Modeller resmi Real-ESRGAN GitHub sürümlerinden indirilir (.pth, boyut + SHA-256 doğrulamalı). PyTorch
kullanılmaz: .pth dosyası güvenli bir okuyucuyla açılır (pickle içindeki kod ÇALIŞTIRILMAZ, sadece ağırlık
tablosu okunur), ağ katman katman ONNX olarak bellekte kurulur ve ONNX Runtime'a verilir.

Ağlar (basicsr ile birebir):
- SRVGGNetCompact: hızlı; video için. general-x4v3 (+ gürültü giderme karışımı), animevideov3.
- RRDBNet: ağır ama en detaylı; fotoğraf için x4plus, anime resim için x4plus_anime_6B.
"""
import io
import pickle
import struct
import zipfile
from collections import OrderedDict

from . import ai

RE = "https://github.com/xinntao/Real-ESRGAN/releases/download/"
MODELS = {
    "up_general": dict(file="realesr-general-x4v3.pth", url=RE + "v0.2.5.0/realesr-general-x4v3.pth", size=4885111,
                       sha="8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292",
                       arch="srvgg", num_conv=32),
    "up_general_wdn": dict(file="realesr-general-wdn-x4v3.pth", url=RE + "v0.2.5.0/realesr-general-wdn-x4v3.pth",
                           size=4885111, sha="1641f8c4464b9f097c9fdda5589273713f67cf59f3d909e0bd688f0cee269dca",
                           arch="srvgg", num_conv=32),
    "up_anime_video": dict(file="realesr-animevideov3.pth", url=RE + "v0.2.5.0/realesr-animevideov3.pth",
                           size=2504012, sha="b8a8376811077954d82ca3fcf476f1ac3da3e8a68a4f4d71363008000a18b75d",
                           arch="srvgg", num_conv=16),
    "up_x4plus": dict(file="RealESRGAN_x4plus.pth", url=RE + "v0.1.0/RealESRGAN_x4plus.pth", size=67040989,
                      sha="4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1",
                      arch="rrdb", num_block=23),
    "up_anime_6b": dict(file="RealESRGAN_x4plus_anime_6B.pth", url=RE + "v0.2.2.4/RealESRGAN_x4plus_anime_6B.pth",
                        size=17938799, sha="f872d837d3c90ed2e05227bed711af5671a6fd1c9f7d7e91c911a61f155e99da",
                        arch="rrdb", num_block=6),
}
ai.MODELS.update(MODELS)        # indirme / silme / boyut hesabı ortak AI altyapısından


def needed_models(model: str, denoise: float) -> list[str]:
    """Seçilen motor için indirilmesi gereken dosyalar (genel model gürültü karışımı için iki dosya kullanır)."""
    if model == "up_general" and denoise < 0.999:
        return ["up_general", "up_general_wdn"]
    return [model]


# ====================================================================== .pth okuma (torch olmadan, güvenli)
class _Storage:
    def __init__(self, dtype):
        self.dtype = dtype


_DTYPES = {"FloatStorage": "<f4", "HalfStorage": "<f2", "DoubleStorage": "<f8", "LongStorage": "<i8",
           "IntStorage": "<i4", "ByteStorage": "u1", "BoolStorage": "?"}


def load_pth(path) -> dict:
    """Ağırlıkları {ad: numpy dizisi} olarak döndürür. Sadece tensör yeniden kurma ve OrderedDict'e izin
    verilir; başka her türlü sınıf/fonksiyon isteği reddedilir (zararlı pickle çalıştırılamaz)."""
    import numpy as np

    zf = zipfile.ZipFile(path)
    pkl = next(n for n in zf.namelist() if n.endswith("data.pkl"))
    prefix = pkl[: -len("data.pkl")]
    cache = {}

    def rebuild(storage, offset, size, stride, *_):
        arr = storage
        count = int(np.prod(size)) if len(size) else 1
        if not len(size):
            return arr[offset:offset + 1].reshape(())
        return np.lib.stride_tricks.as_strided(arr[offset:], shape=tuple(size),
                                               strides=tuple(s * arr.itemsize for s in stride))[...].copy() \
            if count else np.zeros(size, arr.dtype)

    class Safe(pickle.Unpickler):
        def find_class(self, module, name):
            if module == "torch._utils" and name in ("_rebuild_tensor_v2", "_rebuild_tensor"):
                return rebuild
            if module == "torch" and name in _DTYPES:
                return _Storage(_DTYPES[name])
            if module == "collections" and name == "OrderedDict":
                return OrderedDict
            raise pickle.UnpicklingError(f"izin verilmeyen nesne: {module}.{name}")

        def persistent_load(self, pid):
            _, stype, key, _location, numel = pid[:5]
            if key not in cache:
                dtype = stype.dtype if isinstance(stype, _Storage) else "<f4"
                cache[key] = np.frombuffer(zf.read(f"{prefix}data/{key}"), dtype=dtype)
            return cache[key]

    obj = Safe(io.BytesIO(zf.read(pkl))).load()
    if isinstance(obj, dict):
        for k in ("params_ema", "params"):
            if k in obj and isinstance(obj[k], dict):
                obj = obj[k]
                break
    return {k: np.asarray(v, dtype=np.float32) for k, v in obj.items()}


# ====================================================================== küçük ONNX yazıcı (protobuf elle)
def _varint(n: int) -> bytes:
    n &= (1 << 64) - 1
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def _key(field, wire):
    return _varint((field << 3) | wire)


def _bytes(field, data: bytes) -> bytes:
    return _key(field, 2) + _varint(len(data)) + data


def _str(field, s: str) -> bytes:
    return _bytes(field, s.encode())


def _int(field, v: int) -> bytes:
    return _key(field, 0) + _varint(v)


def _float(field, v: float) -> bytes:
    return _key(field, 5) + struct.pack("<f", v)


def _attr(name, value) -> bytes:
    b = _str(1, name)
    if isinstance(value, float):
        b += _float(2, value) + _int(20, 1)
    elif isinstance(value, int):
        b += _int(3, value) + _int(20, 2)
    elif isinstance(value, str):
        b += _bytes(4, value.encode()) + _int(20, 3)
    else:                                   # tam sayı listesi
        b += b"".join(_int(8, v) for v in value) + _int(20, 7)
    return b


class _Graph:
    """Ağırlıklar fp32 ya da fp16 (yarı hassasiyet) saklanır. Giriş/çıkış her zaman 8 bit NHWC: renk dönüşümü,
    0-1 ölçekleme ve sonradaki küçültme ekran kartında yapılır; işlemciye sadece hazır 8 bit kare gelir."""

    def __init__(self, half=False):
        self.nodes, self.inits = [], []
        self._n = 0
        self.half = half

    def name(self, base="t"):
        self._n += 1
        return f"{base}{self._n}"

    def const(self, arr, base="w", f32=False) -> str:
        import numpy as np

        half = self.half and not f32
        arr = np.ascontiguousarray(arr, dtype=np.float16 if half else np.float32)
        n = self.name(base)
        t = b"".join(_int(1, d) for d in arr.shape) + _int(2, 10 if half else 1) + _str(8, n) + _bytes(9, arr.tobytes())
        self.inits.append(t)
        return n

    def op(self, op_type, inputs, attrs=None, base="t") -> str:
        out = self.name(base)
        b = b"".join(_str(1, i) for i in inputs) + _str(2, out) + _str(3, out + "_op") + _str(4, op_type)
        b += b"".join(_bytes(5, _attr(k, v)) for k, v in (attrs or {}).items())
        self.nodes.append(b)
        return out

    def conv(self, x, w, bias):
        return self.op("Conv", [x, self.const(w), self.const(bias)],
                       {"kernel_shape": [int(d) for d in w.shape[2:]], "pads": [1, 1, 1, 1]})

    def prologue(self) -> str:
        """uint8 [1,H,W,3] → float [1,3,H,W] 0-1"""
        import numpy as np

        x = self.op("Cast", ["input"], {"to": 10 if self.half else 1})
        x = self.op("Transpose", [x], {"perm": [0, 3, 1, 2]})
        return self.op("Mul", [x, self.const(np.array(1 / 255, np.float32), "k")])

    def epilogue(self, t, down: int) -> str:
        """float [1,3,4H,4W] → (gerekirse d×d ortalama ile küçült) → uint8 [1,H',W',3]. Ortalama küçültme
        örtüşmesiz ve keskin: 4× sonucu 2×'e indirmek için en temiz yol, üstelik çok hızlı."""
        import numpy as np

        if down > 1:
            t = self.op("AveragePool", [t], {"kernel_shape": [down, down], "strides": [down, down]})
        t = self.op("Clip", [t, self.const(np.array(0, np.float32), "k"), self.const(np.array(1, np.float32), "k")])
        t = self.op("Mul", [t, self.const(np.array(255, np.float32), "k")])
        t = self.op("Add", [t, self.const(np.array(0.5, np.float32), "k")])
        t = self.op("Cast", [t], {"to": 2})                       # uint8
        return self.op("Transpose", [t], {"perm": [0, 2, 3, 1]}, base="output")

    def model(self, out) -> bytes:
        def vi(name, dims_):
            dims = b"".join(_bytes(1, _int(1, d) if isinstance(d, int) else _str(2, d)) for d in dims_)
            tensor = _int(1, 2) + _bytes(2, dims)                  # uint8
            return _str(1, name) + _bytes(2, _bytes(1, tensor))
        g = b"".join(_bytes(1, n) for n in self.nodes) + _str(2, "upscaler")
        g += b"".join(_bytes(5, t) for t in self.inits)
        g += _bytes(11, vi("input", (1, "h", "w", 3))) + _bytes(12, vi(out, (1, "H", "W", 3)))
        return _int(1, 8) + _str(2, "amara") + _bytes(7, g) + _bytes(8, _str(1, "") + _int(2, 17))


def build_srvgg(p: dict, num_conv: int, down: int = 1, half=False, scale: int = 4) -> bytes:
    """SRVGGNetCompact: conv+PReLU zinciri → PixelShuffle + girdinin en yakın komşu büyütülmüşü."""
    import numpy as np

    g = _Graph(half)
    x = g.prologue()
    h = g.conv(x, p["body.0.weight"], p["body.0.bias"])
    h = g.op("PRelu", [h, g.const(p["body.1.weight"].reshape(-1, 1, 1))])
    for i in range(num_conv):
        k = 2 + 2 * i
        h = g.conv(h, p[f"body.{k}.weight"], p[f"body.{k}.bias"])
        h = g.op("PRelu", [h, g.const(p[f"body.{k + 1}.weight"].reshape(-1, 1, 1))])
    k = 2 + 2 * num_conv
    h = g.conv(h, p[f"body.{k}.weight"], p[f"body.{k}.bias"])
    h = g.op("DepthToSpace", [h], {"blocksize": scale, "mode": "CRD"})
    base = g.op("Resize", [x, "", g.const(np.array([1, 1, scale, scale], np.float32), "sc", f32=True)],
                {"mode": "nearest", "coordinate_transformation_mode": "asymmetric", "nearest_mode": "floor"})
    return g.model(g.epilogue(g.op("Add", [h, base]), down))


def build_rrdb(p: dict, num_block: int, down: int = 1, half=False) -> bytes:
    """RRDBNet (x4): 23 (ya da 6) Residual-in-Residual Dense Block + iki kez 2× büyütme."""
    import numpy as np

    g = _Graph(half)
    k02 = g.const(np.array(0.2, np.float32), "k")
    up2 = g.const(np.array([1, 1, 2, 2], np.float32), "sc", f32=True)

    def lrelu(t):
        return g.op("LeakyRelu", [t], {"alpha": 0.2})

    def conv(t, name):
        return g.conv(t, p[name + ".weight"], p[name + ".bias"])

    def rdb(x, pre):
        x1 = lrelu(conv(x, pre + ".conv1"))
        x2 = lrelu(conv(g.op("Concat", [x, x1], {"axis": 1}), pre + ".conv2"))
        x3 = lrelu(conv(g.op("Concat", [x, x1, x2], {"axis": 1}), pre + ".conv3"))
        x4 = lrelu(conv(g.op("Concat", [x, x1, x2, x3], {"axis": 1}), pre + ".conv4"))
        x5 = conv(g.op("Concat", [x, x1, x2, x3, x4], {"axis": 1}), pre + ".conv5")
        return g.op("Add", [g.op("Mul", [x5, k02]), x])

    def up(t):
        return g.op("Resize", [t, "", up2], {"mode": "nearest", "coordinate_transformation_mode": "asymmetric",
                                             "nearest_mode": "floor"})

    feat = conv(g.prologue(), "conv_first")
    body = feat
    for i in range(num_block):
        r = body
        for j in (1, 2, 3):
            r = rdb(r, f"body.{i}.rdb{j}")
        body = g.op("Add", [g.op("Mul", [r, k02]), body])
    feat = g.op("Add", [feat, conv(body, "conv_body")])
    feat = lrelu(conv(up(feat), "conv_up1"))
    feat = lrelu(conv(up(feat), "conv_up2"))
    out = conv(lrelu(conv(feat, "conv_hr")), "conv_last")
    return g.model(g.epilogue(out, down))


_weights: dict = {}


def _params(model: str, denoise: float) -> dict:
    key = (model, round(denoise, 2))
    if key not in _weights:
        p = load_pth(ai.model_path(model))
        if model == "up_general" and denoise < 0.999:
            wdn = load_pth(ai.model_path("up_general_wdn"))
            s = max(0.0, min(1.0, denoise))
            p = {k: s * v + (1 - s) * wdn[k] for k, v in p.items()}
        _weights.clear()            # sadece son kullanılan (x4plus 67 MB)
        _weights[key] = p
    return _weights[key]


def build(model: str, denoise: float = 0.5, down: int = 1, half: bool = False) -> bytes:
    """İstenen motor için ONNX baytları. Genel modelde gürültü giderme gücü iki modelin ağırlık karışımıdır
    (Real-ESRGAN'ın kendi 'denoise strength' yöntemi): güç·normal + (1-güç)·wdn."""
    m = MODELS[model]
    p = _params(model, denoise)
    if m["arch"] == "srvgg":
        return build_srvgg(p, m["num_conv"], down, half)
    return build_rrdb(p, m["num_block"], down, half)


def down_for(factor: float) -> int:
    """Model 4× üretir; hedef ≤2× ise ekran kartında 2×2 ortalamayla 2×'e, ≤1× ise 4×4 ile 1×'e indirilir.
    Kalan küçük fark (ör. 1,5×) ffmpeg'de lanczos ile kapatılır. Hedefin altına hiç inilmez."""
    if factor <= 1.0:
        return 4
    return 2 if factor <= 2.0 else 1


# ====================================================================== çalıştırma
_half_pick: dict = {}           # model → yarı hassasiyet bu ekran kartında daha mı hızlı (ölçülerek)


def _gpu_session(data, prov):
    import onnxruntime as ort

    o = ort.SessionOptions()
    o.log_severity_level = 3
    o.enable_mem_pattern = False
    o.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    s = ort.InferenceSession(data, o, providers=[prov, "CPUExecutionProvider"])
    return s if s.get_providers()[0] == prov else None


def _bench(sess, side: int = 256) -> float:
    """Kısa ölçüm: 3 turun EN İYİSİ (ekran kartı o an başka işle meşgulse — oyun, başka uygulama — tek tur kararı
    bozuyordu: GTX 1080 Ti'da yavaş olan fp16 bir kez seçildi). side: hızlı modelde büyük tutulur, yoksa ölçüm
    modelin hızını değil kartı paylaşmayı ölçüyor."""
    import time

    import numpy as np

    x = np.random.default_rng(0).integers(0, 255, (1, side, side, 3), np.uint8)
    name = sess.get_inputs()[0].name
    sess.run(None, {name: x})                      # ilk çalıştırma derleme içerir
    best = float("inf")
    for _ in range(3):
        t0 = time.perf_counter()
        sess.run(None, {name: x})
        best = min(best, time.perf_counter() - t0)
    return best


def _gpu_key() -> str:
    """Ekran kartı + sürücü kimliği: fp16/fp32 kararı buna göre saklanır, kart ya da sürücü değişince yeniden ölçülür.
    Windows'ta görüntü bağdaştırıcısı sınıfından okunur (yönetici izni gerekmez)."""
    import sys

    parts = []
    try:
        import onnxruntime as ort

        parts.append(ort.__version__)
    except Exception:  # noqa: BLE001
        pass
    if sys.platform == "win32":
        try:
            import winreg

            base = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}"
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, base) as k:
                for i in range(winreg.QueryInfoKey(k)[0]):
                    sub = winreg.EnumKey(k, i)
                    if not sub.isdigit():
                        continue
                    try:
                        with winreg.OpenKey(k, sub) as s:
                            parts.append(f"{winreg.QueryValueEx(s, 'DriverDesc')[0]} "
                                         f"{winreg.QueryValueEx(s, 'DriverVersion')[0]}")
                    except OSError:
                        pass
        except OSError:
            pass
    return "|".join(parts)


HALF_KEEP_DAYS = 7          # kayıtlı karar bu kadar gün geçerli (yanlış bir ölçüm sonsuza dek kalmasın)


def _half_saved(model: str):
    """Bu kart ve sürücüde daha önce ölçülmüş, süresi geçmemiş karar (True = fp16) ya da None."""
    import time

    from .settings import settings

    if model in _half_pick:
        return _half_pick[model]
    saved = settings.get("up_half") or {}
    rec = (saved.get("models") or {}).get(model) if saved.get("key") == _gpu_key() else None
    if isinstance(rec, dict) and time.time() - float(rec.get("at") or 0) < HALF_KEEP_DAYS * 86400:
        _half_pick[model] = bool(rec.get("half"))
        return _half_pick[model]
    return None


def _half_decide(model: str, t16, t32: float) -> bool:
    """fp16 mı? Sadece fark NETSE (≥ %20) kaydedilir; sınırda kalırsa bu oturumda fp32 kullanılır, sonraki açılışta
    yeniden ölçülür (ölçüm sırasında kart başka işle meşgulse oran bozulabiliyor)."""
    import time

    from .settings import settings

    r = (t16 / t32) if (t16 and t32) else 9.0
    half = r < 0.8
    _half_pick[model] = half
    if r < 0.8 or r > 1.2:
        key = _gpu_key()
        saved = settings.get("up_half") or {}
        models = dict(saved.get("models") or {}) if saved.get("key") == key else {}
        models[model] = {"half": half, "at": time.time(), "ratio": round(r, 3)}
        settings.set("up_half", {"key": key, "models": models})
    return half


def create_session(model: str, denoise: float = 0.5, use_gpu: bool = True, down: int = 1):
    """→ (oturum, cihaz adı). Ekran kartında ilk seferde fp16 ve fp32 kısa bir ölçümle karşılaştırılır, hızlı olan
    seçilir (RTX'lerde fp16 ~2× hızlı; GTX 10xx'larda yavaş). Ölçümde de aynı anda tek oturum açık durur
    (DirectML hatası: ai._Holder). Doğrudan değil, ai.gpu.acquire üzerinden çağrılır."""
    import gc

    import onnxruntime as ort

    if use_gpu:
        prov = [p for p in ("CUDAExecutionProvider", "DmlExecutionProvider") if p in ort.get_available_providers()]
        if prov:
            label = "GPU (DirectML)" if prov[0].startswith("Dml") else "GPU (CUDA)"
            try:
                if _half_saved(model) is None:      # bu kartta ilk kez: ölç ve sakla (her açılışta ölçülmez)
                    side = 512 if MODELS[model]["arch"] == "srvgg" else 256   # hızlı modelde kısa ölçüm yanıltıyor
                    t16 = None
                    try:
                        s = _gpu_session(build(model, denoise, down, True), prov[0])
                        t16 = _bench(s, side) if s is not None else None
                    except Exception:  # noqa: BLE001
                        t16 = None
                    s = None
                    gc.collect()                    # fp16 oturumu fp32 açılmadan kapansın
                    s32 = _gpu_session(build(model, denoise, down, False), prov[0])
                    if s32 is None:
                        raise RuntimeError("no gpu")
                    if not _half_decide(model, t16, _bench(s32, side)):
                        return s32, label
                    s32 = None
                    gc.collect()
                half = _half_pick[model]
                s = _gpu_session(build(model, denoise, down, half), prov[0])
                if s is not None:
                    return s, label + (" · FP16" if half else "")
            except Exception:  # noqa: BLE001
                gc.collect()
    o = ort.SessionOptions()
    o.log_severity_level = 3
    return ort.InferenceSession(build(model, denoise, down, False), o, providers=["CPUExecutionProvider"]), "CPU"


def session(model: str, denoise: float = 0.5, use_gpu: bool = True, down: int = 1):
    """Ortak tutucudan oturum al (aynı ayarla tekrar istenince hazır olan döner). Bitince ai.gpu.release()."""
    key = ("up", model, round(denoise, 2), use_gpu, down)
    return ai.gpu.acquire(key, lambda: create_session(model, denoise, use_gpu, down))


def clear_sessions():
    ai.gpu.drop()
    _weights.clear()


class Upscaler:
    """8 bit RGB kare → büyütülmüş 8 bit kare (ölçek = 4 / down). Kare mümkünse TEK seferde işlenir (parça
    dolgusu boşa iş yapıyordu); bellek yetmezse eşit bölünmüş, kenarları örtüşen parçalara geçer."""
    PRE = 10        # kenar etkisini azaltmak için yansıtmalı ön dolgu (Real-ESRGAN ile aynı)
    OVERLAP = 16

    def __init__(self, sess, model: str, down: int = 1):
        self.sess = sess
        self.inp = sess.get_inputs()[0].name
        self.down = down
        self.scale = 4 // down
        srvgg = MODELS[model]["arch"] == "srvgg"
        self.whole = 2_600_000 if srvgg else 260_000     # 1080p kare tek seferde; ağır modelde daha küçük
        self.tile_area = 1_100_000 if srvgg else 160_000

    def _run(self, x, cancel=None):
        return ai.run(self.sess, {self.inp: x}, cancel)[0]       # paylaşılan oturumda aynı anda tek çalıştırma

    def __call__(self, img, cancel=None, progress=None, partial=None):
        """img: [H, W, 3] uint8 RGB → [H·s, W·s, 3] uint8 (s = 4/down).
        progress(0..1): parçalı işlemede her parçadan sonra (ağır modelde tek kare dakikalar sürebilir).
        partial(arr): parçalı işlemede her parçadan sonra o ana kadarki çıktı (önizleme parça parça dolsun)."""
        import numpy as np

        from .jobs import Cancelled

        h, w = img.shape[:2]
        P, s = self.PRE, self.scale
        x = np.pad(img, ((P, P), (P, P), (0, 0)), mode="reflect")[None]
        H, W = x.shape[1:3]
        y = None
        if H * W <= self.whole:
            try:
                y = self._run(np.ascontiguousarray(x), cancel)
            except Cancelled:
                raise
            except Exception:  # noqa: BLE001  (ekran kartı belleği yetmedi: parçalara geç)
                self.whole = 0
        if y is None:
            part = (lambda o: partial(o[0, P * s: (P + h) * s, P * s: (P + w) * s])) if partial else None
            y = self._tiled(x, cancel, progress, part)
        return np.ascontiguousarray(y[0, P * s: (P + h) * s, P * s: (P + w) * s])

    def _tiled(self, x, cancel, progress=None, partial=None):
        import math

        import numpy as np

        _, H, W, c = x.shape
        P, s = self.OVERLAP, self.scale
        side = int(math.sqrt(self.tile_area))
        ny, nx = max(1, math.ceil(H / side)), max(1, math.ceil(W / side))
        th, tw = math.ceil(H / ny), math.ceil(W / nx)          # eşit parçalar: boşa dolgu yok denecek kadar az
        fh, fw = th + 2 * P, tw + 2 * P                        # hep aynı şekil: ekran kartı modeli bir kez derler
        out = np.zeros((1, H * s, W * s, c), np.uint8)
        total, done = len(range(0, H, th)) * len(range(0, W, tw)), 0
        for y0 in range(0, H, th):
            for x0 in range(0, W, tw):
                if cancel:
                    cancel()
                y1, x1 = min(H, y0 + th), min(W, x0 + tw)
                py0, px0 = max(0, y0 - P), max(0, x0 - P)
                patch = x[:, py0:min(H, y1 + P), px0:min(W, x1 + P)]
                ph, pw = patch.shape[1:3]
                if ph < fh or pw < fw:
                    patch = np.pad(patch, ((0, 0), (0, fh - ph), (0, fw - pw), (0, 0)),
                                   mode="reflect" if min(ph, pw) > 1 else "edge")
                r = self._run(np.ascontiguousarray(patch), cancel)
                oy, ox = (y0 - py0) * s, (x0 - px0) * s
                out[:, y0 * s:y1 * s, x0 * s:x1 * s] = r[:, oy:oy + (y1 - y0) * s, ox:ox + (x1 - x0) * s]
                done += 1
                if progress:
                    progress(done / total)
                if partial:
                    partial(out)
        return out


# ====================================================================== hazır ayarlar
# model: video ve resim için ayrı (video hızlı modelle; ağır model resimde), denoise: genel modelde gürültü
# giderme gücü (0 = dokuyu koru, 1 = tam temizle), grain: sonradan eklenen film greni, post: ffmpeg rengi/keskinlik
PRESETS = {
    "natural": dict(video="up_general", image="up_general", denoise=0.5, grain=0, post=""),
    "cinematic": dict(video="up_general", image="up_general", denoise=0.7, grain=5,
                      post="eq=contrast=1.05:saturation=0.94:gamma=0.98"),
    "anime": dict(video="up_anime_video", image="up_anime_6b", denoise=1.0, grain=0, post=""),
    "grain": dict(video="up_general", image="up_general", denoise=0.0, grain=7, post=""),
    "detail": dict(video="up_general", image="up_x4plus", denoise=0.6, grain=0, post="unsharp=5:5:0.35:5:5:0"),
}
SCALES = ["2x", "3x", "4x", "1080", "1440", "2160"]


def out_size(w: int, h: int, scale: str) -> tuple[int, int]:
    """Hedef boyut (çift sayılar). 1080/1440/2160: kısa kenar o yüksekliğe (dikey videoda genişliğe) gelir."""
    if scale.endswith("x"):
        f = float(scale[:-1])
    else:
        f = int(scale) / max(1, min(w, h))
    f = max(1.0, min(8.0, f))       # 4× üstü: AI 4× + klasik büyütme (hedef çözünürlüğe ulaşılsın)
    return max(2, int(round(w * f / 2)) * 2), max(2, int(round(h * f / 2)) * 2)


def post_filter(preset: str, grain: int | None = None) -> str:
    """Büyütme sonrası ffmpeg süzgeci (renk / keskinlik / gren); önizleme, resim ve video aynı zinciri kullanır."""
    p = PRESETS.get(preset, PRESETS["natural"])
    g = p["grain"] if grain is None else int(grain)
    parts = [x for x in (p["post"], f"noise=alls={g}:allf=t+u" if g > 0 else "") if x]
    return ",".join(parts)
