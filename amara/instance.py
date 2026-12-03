"""Tek örnek: uygulama zaten açıksa ikinci açılış yenisini başlatmaz, çalışan pencereyi öne getirir (tepsideyse açar).

Kim birincil: veri klasöründeki kilit dosyası (QLockFile; çalışan süreç ölünce kendiliğinden bayatlar). Kilidi alan
uygulamayı açar ve pencere hazır olunca yerel bir soket dinler; alamayan kendi komut satırını (JSON) oraya yollar ve
kapanır — asla ikinci bir kopya açmaz (iki kopya = iki DirectML oturumu = çökme, ayarlar birbirini ezer).
Soket adı kullanıcının veri klasöründen türetilir: farklı kullanıcılar ya da testlerin geçici klasörleri karışmaz.
Komutlar: '--tray' (otomatik başlatma: pencere açma, zaten çalışıyor), '--quit' (çalışanı kapat), diğerleri: öne getir.
Ağ yok, yalnız bu bilgisayarın içinde (Windows'ta adlandırılmış boru, Linux'ta unix soketi).
QtNetwork yalnız işlevlerin içinde yüklenir: kurulum programı (QtNetwork'süz) server_name / quit_via_pipe kullanır."""
import hashlib
import json
import os
import sys
import time

from PySide6.QtCore import QObject, Signal

_lock = None                            # birincilin kilidi: süreç boyunca tutulur


def server_name() -> str:
    from .paths import data_dir

    h = hashlib.sha1(str(data_dir()).lower().encode("utf-8")).hexdigest()[:12]
    return f"AmaraSuite-{h}"


def _lock_path() -> str:
    from .paths import data_dir

    d = data_dir()
    d.mkdir(parents=True, exist_ok=True)
    return str(d / "instance.lock")


def claim() -> bool:
    """Bu süreç birincil mi (kilidi aldı mı). Kilit başka bir canlı süreçteyse False. Kilit dosyası hiç
    yazılamıyorsa (salt okunur klasör vb.) True: tek örnek olmadan da açılsın, kullanıcı dışarıda kalmasın."""
    global _lock
    from PySide6.QtCore import QLockFile

    lk = QLockFile(_lock_path())
    lk.setStaleLockTime(0)              # yaşa göre bayatlama yok (varsayılan 30 sn!): yalnız sahibi ölünce
    if lk.tryLock(0):
        _lock = lk
        return True
    return lk.error() != QLockFile.LockError.LockFailedError


def wait_gone(timeout: float = 10.0) -> bool:
    """Birincil kapanana (kilit boşalana) kadar bekle. Kapandıysa True."""
    from PySide6.QtCore import QLockFile

    end = time.monotonic() + timeout
    while True:
        lk = QLockFile(_lock_path())
        lk.setStaleLockTime(0)
        if lk.tryLock(0):
            lk.unlock()
            return True
        if lk.error() != QLockFile.LockError.LockFailedError or time.monotonic() >= end:
            return lk.error() != QLockFile.LockError.LockFailedError
        time.sleep(0.2)


def allow_foreground():
    """Windows: yeni açılan süreç, çalışan uygulamanın pencereyi öne getirmesine izin verir (yoksa yalnız görev
    çubuğunda yanıp söner)."""
    if sys.platform != "win32":
        return
    try:
        import ctypes

        ctypes.windll.user32.AllowSetForegroundWindow(0xFFFFFFFF)       # ASFW_ANY
    except Exception:  # noqa: BLE001
        pass


def _payload(args) -> bytes:
    return json.dumps({"args": list(args), "pid": os.getpid()}).encode("utf-8") + b"\n"


def send(args, connect_ms: int = 8000, ack_ms: int = 8000) -> bool:
    """Çalışan (birincil) örneğe komut satırını yolla. Birincil henüz dinlemiyorsa (açılıyor) connect_ms boyunca
    bağlanmayı dener; bağlanınca mesajı BİR kez yazar ve 'aldım' (ok) onayını bekler. Onay geç kalsa da yeniden
    yazılmaz: mesaj kuyrukta durur, birincil boşalınca okur (yeniden yazmak aynı komutu birkaç kez çalıştırırdı)."""
    from PySide6.QtNetwork import QLocalSocket

    end = time.monotonic() + connect_ms / 1000
    while True:
        sock = QLocalSocket()
        sock.connectToServer(server_name())
        if sock.waitForConnected(300):
            break
        if time.monotonic() >= end:
            return False
        time.sleep(0.15)
    allow_foreground()
    sock.write(_payload(args))
    sock.waitForBytesWritten(2000)
    got = sock.bytesAvailable() > 0 or sock.waitForReadyRead(ack_ms)
    sock.disconnectFromServer()
    if sock.state() != QLocalSocket.LocalSocketState.UnconnectedState:
        sock.waitForDisconnected(1000)
    return got


def quit_via_pipe(args=("--quit",)):
    """Qt'siz yol (kurulum programında QtNetwork yok): Windows'ta çalışan örneğin borusuna doğrudan yaz.
    Ulaştıysa açık dosyayı döndürür — çağıran, uygulama kapanana kadar AÇIK tutup sonra kapatmalı (hemen kapatılırsa
    uygulama mesajı okumadan bağlantı kopabiliyor). Çalışan yoksa / eski sürümse (boru yok) None."""
    if sys.platform != "win32":
        return None
    path = "\\\\.\\pipe\\" + server_name()
    for _ in range(10):                     # ERROR_PIPE_BUSY: uygulama bir sonraki bağlantıyı hazırlıyor
        try:
            f = open(path, "r+b", buffering=0)
        except FileNotFoundError:
            return None
        except OSError:
            time.sleep(0.1)
            continue
        try:
            f.write(_payload(args))
        except OSError:
            f.close()
            return None
        return f
    return None


class Server(QObject):
    message = Signal(list)              # gelen komut satırı (argv'nin kendisinden sonrası)

    def __init__(self, parent=None):
        super().__init__(parent)
        from PySide6.QtNetwork import QLocalServer

        self._srv = QLocalServer(self)
        self._srv.setSocketOptions(QLocalServer.SocketOption.UserAccessOption)     # yalnız bu kullanıcı
        self._srv.newConnection.connect(self._accept)
        self._socks = []

    def listen(self) -> bool:
        """Yalnız birincil çağırır (claim() True): eski çökmüş çalışmadan kalan soket dosyasını silmek güvenli."""
        from PySide6.QtNetwork import QLocalServer

        name = server_name()
        if self._srv.listen(name):
            return True
        QLocalServer.removeServer(name)
        return self._srv.listen(name)

    def _accept(self):
        from PySide6.QtNetwork import QLocalSocket

        while self._srv.hasPendingConnections():
            sock = self._srv.nextPendingConnection()
            self._socks.append(sock)
            sock.readyRead.connect(lambda s=sock: self._read(s))
            sock.disconnected.connect(lambda s=sock: self._done(s))
            # veri / kapanış sinyalden ÖNCE gelmiş olabilir (hızlı istemci): bağlanır bağlanmaz bir kez de bak
            self._read(sock)
            if sock.state() == QLocalSocket.LocalSocketState.UnconnectedState:
                self._done(sock)

    def _read(self, sock):
        while sock.canReadLine():
            try:
                data = json.loads(bytes(sock.readLine()).decode("utf-8"))
                args = [str(a) for a in data.get("args", [])]
            except (ValueError, AttributeError):
                continue
            sock.write(b"ok\n")                         # 'aldım': gönderen bunu bekler
            sock.flush()
            self.message.emit(args)

    def _done(self, sock):
        self._read(sock)
        if sock in self._socks:
            self._socks.remove(sock)
        sock.deleteLater()

    def close(self):
        self._srv.close()
