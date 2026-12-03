"""Hızlı arama (Ctrl+K): pencerenin ortasında açılan kart. Boşken sık kullanılan araçlar ve son dosyalar; yazınca
araçlar (adı, başlığı, açıklaması) ve son dosyalar süzülür. Türkçe harfler hoşgörülü: 'sikistir' → Sıkıştırıcı.
↑ ↓ ile seçilir, Enter açar, Esc / dışarı tıklamak kapatır. Son dosya seçilince ana ekran o dosyaya uyan araçları
gösterir."""
import unicodedata
from pathlib import Path

from PySide6.QtCore import QRectF, Qt
from PySide6.QtGui import QColor, QPainter
from PySide6.QtWidgets import QAbstractButton, QHBoxLayout, QLabel, QLineEdit, QVBoxLayout, QWidget

from .. import history, icons, theme
from ..i18n import t
from .overlay import Overlay

MAX_ROWS = 8
_FOLD = str.maketrans({"ı": "i", "ş": "s", "ğ": "g", "ü": "u", "ö": "o", "ç": "c", "â": "a", "î": "i", "û": "u"})


def fold(s: str) -> str:
    """Harf hoşgörülü karşılaştırma: küçük harf, aksanlar ve Türkçe harfler sadeleşir (İ/ı → i, ş → s …)."""
    s = (s or "").replace("İ", "i").replace("I", "ı").casefold()
    s = "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))
    return s.translate(_FOLD)


def _pages():
    from ..pages import PAGES

    return [(pid, icon) for pid, _cat, icon, *_ in PAGES]


def _file_icon(f: dict) -> str:
    from ..pages import CAT_ICONS

    return CAT_ICONS.get(f.get("kind") or "", "image")


def score(query: str, pid: str) -> int:
    """0: eşleşmiyor. Yüksek = daha iyi: ad başı > ad içindeki kelime başı > adın içi > başlık / açıklama."""
    q = fold(query).strip()
    if not q:
        return 0
    name = fold(t(f"nav.{pid}"))
    if name.startswith(q):
        return 100
    if any(w.startswith(q) for w in name.split()):
        return 80
    if q in name:
        return 60
    other = fold(" ".join((t(f"page.{pid}.title"), t(f"page.{pid}.sub"), pid)))
    if any(w.startswith(q) for w in other.split()):
        return 40
    if q in other:
        return 20
    return 0


class _Row(QAbstractButton):
    """Bir sonuç satırı: simge, ad, sağda soluk ek bilgi. Seçiliyken zemin bir ton açılır."""

    def __init__(self, icon: str, text: str, meta: str, act):
        super().__init__()
        self.act = act
        self.sel = False
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self.setFixedHeight(40)
        self.setAccessibleName(text)
        self.setToolTip(meta if len(meta) > 48 else "")
        lay = QHBoxLayout(self)
        lay.setContentsMargins(12, 0, 12, 0)
        lay.setSpacing(10)
        ic = QLabel()
        ic.setPixmap(icons.pixmap(icon, 16, "muted"))
        ic.setFixedWidth(18)
        name = QLabel(text)
        name.setStyleSheet("background: transparent;")
        m = QLabel(meta)
        m.setObjectName("Muted")
        m.setStyleSheet(f"background: transparent; color: {theme.current()['muted']};")
        m.setMaximumWidth(260)
        m.setText(m.fontMetrics().elidedText(meta, Qt.TextElideMode.ElideMiddle, 260))
        for w in (ic, name, m):
            w.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        lay.addWidget(ic)
        lay.addWidget(name, 1)
        lay.addWidget(m)

    def sizeHint(self):  # noqa: D102
        return self.minimumSizeHint()

    def paintEvent(self, e):  # noqa: N802
        if not (self.sel or self.underMouse()):
            return
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        c = QColor(theme.current()["text"])
        c.setAlphaF(0.08 if self.sel else 0.04)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(c)
        p.drawRoundedRect(QRectF(self.rect()), 10, 10)
        p.end()

    def enterEvent(self, e):  # noqa: N802
        self.update()

    def leaveEvent(self, e):  # noqa: N802
        self.update()


class Palette(Overlay):
    CARD_W = 600

    def __init__(self, win):
        super().__init__(win)
        lay = QVBoxLayout(self.card)
        lay.setContentsMargins(14, 12, 14, 12)
        lay.setSpacing(6)
        self.input = QLineEdit()
        self.input.setObjectName("PaletteInput")
        self.input.setPlaceholderText(t("pal.ph"))
        self.input.setAccessibleName(t("pal.ph"))
        self.input.addAction(icons.icon("search", 16, "muted"), QLineEdit.ActionPosition.LeadingPosition)
        th = theme.current()
        self.input.setStyleSheet(
            f"QLineEdit#PaletteInput {{ background: transparent; border: none; border-bottom: 1px solid "
            f"{theme.rgba(th['text'], 0.10)}; padding: 8px 4px 12px 4px; font-size: 13pt; }}")
        self.input.textChanged.connect(self.refill)
        self.input.installEventFilter(self)
        lay.addWidget(self.input)
        self.list = QWidget()
        self.rows_lay = QVBoxLayout(self.list)
        self.rows_lay.setContentsMargins(0, 4, 0, 0)
        self.rows_lay.setSpacing(2)
        lay.addWidget(self.list)
        foot = QHBoxLayout()
        foot.setSpacing(6)
        foot.addStretch(1)
        for keys, label in (("↑ ↓", "pal.k_move"), ("Enter", "pal.k_open"), ("Esc", "pal.k_close")):
            cap = QLabel(keys)
            cap.setObjectName("KeyCap")
            txt = QLabel(t(label))
            txt.setStyleSheet(f"color: {th['muted']}; font-size: 9pt;")
            foot.addWidget(cap)
            foot.addWidget(txt)
            foot.addSpacing(8)
        lay.addSpacing(4)
        lay.addLayout(foot)
        self.rows: list[_Row] = []
        self.index = 0
        self.refill("")

    def focus_first(self):
        self.input.setFocus()

    # ------------------------------------------------------------------ içerik
    def _section(self, key: str):
        s = QLabel(t(key))
        s.setStyleSheet(f"color: {theme.current()['muted']}; font-size: 9pt; padding: 6px 12px 2px 12px;")
        self.rows_lay.addWidget(s)

    def _add(self, icon, text, meta, act):
        r = _Row(icon, text, meta, act)
        r.clicked.connect(lambda _c=False, row=r: self._go(row))
        self.rows_lay.addWidget(r)
        self.rows.append(r)

    def refill(self, text: str):
        while self.rows_lay.count():
            it = self.rows_lay.takeAt(0)
            w = it.widget()
            if w is not None:                   # hemen gizle + ayır: silinene dek eski yerinde 'hayalet' kalıyordu
                w.hide()
                w.setParent(None)
                w.deleteLater()
        self.rows = []
        icon_of = dict(_pages())
        q = (text or "").strip()
        files = history.recent(6)
        if not q:
            self._section("pal.top")
            for pid in history.top_tools(5):
                self._add(icon_of.get(pid, "search"), t(f"nav.{pid}"), t(f"page.{pid}.sub"), ("page", pid))
            if files:
                self._section("pal.recent")
                for f in files[:4]:
                    self._add(_file_icon(f), Path(f["path"]).name, t(f"nav.{f['pid']}") if f["pid"] else "", ("file", f["path"]))
        else:
            hits = sorted(((score(q, pid), pid) for pid, _i in _pages()), key=lambda x: -x[0])
            hits = [pid for s, pid in hits if s > 0][:MAX_ROWS]
            fq = fold(q)
            fhits = [f for f in files if fq in fold(Path(f["path"]).name)][:3]
            if hits:
                self._section("pal.tools")
                for pid in hits:
                    self._add(icon_of.get(pid, "search"), t(f"nav.{pid}"), t(f"page.{pid}.sub"), ("page", pid))
            if fhits:
                self._section("pal.recent")
                for f in fhits:
                    self._add(_file_icon(f), Path(f["path"]).name, t(f"nav.{f['pid']}") if f["pid"] else "", ("file", f["path"]))
            if not hits and not fhits:
                none = QLabel(t("pal.none"))
                none.setStyleSheet(f"color: {theme.current()['muted']}; padding: 10px 12px;")
                self.rows_lay.addWidget(none)
        self.select(0)
        for i in range(self.rows_lay.count()):  # görünür kutuya eklenen widget Qt'de bir tur sonra görünür; o ana dek
            w = self.rows_lay.itemAt(i).widget()  # ölçüme girmez ve kart küçük kalıp satırlar üst üste biniyordu
            if w is not None:
                w.show()
        self.rows_lay.invalidate()              # yeni satırlarla ölç (yoksa kart eski boyda kalıp satırlar sıkışıyordu)
        self.place()
        self.rows_lay.activate()

    def select(self, i: int):
        if not self.rows:
            self.index = 0
            return
        self.index = i % len(self.rows)
        for k, r in enumerate(self.rows):
            r.sel = k == self.index
            r.update()

    def _go(self, row=None):
        row = row or (self.rows[self.index] if self.rows else None)
        if row is None:
            return
        kind, val = row.act
        win = self.win
        if kind == "page":
            self.close_overlay(lambda: win.show_page(val))
        else:
            def open_file():
                win.show_page("home")
                home = win.pages.get("home")
                if home is not None and hasattr(home, "show_files"):
                    home.show_files([val])
            self.close_overlay(open_file)

    # ------------------------------------------------------------------ klavye
    def eventFilter(self, obj, ev):  # noqa: N802
        if obj is self.input and ev.type() == ev.Type.KeyPress:
            k = ev.key()
            if k in (Qt.Key.Key_Down, Qt.Key.Key_Up):
                self.select(self.index + (1 if k == Qt.Key.Key_Down else -1))
                return True
            if k in (Qt.Key.Key_Return, Qt.Key.Key_Enter):
                self._go()
                return True
            if k == Qt.Key.Key_Escape or (k == Qt.Key.Key_K and ev.modifiers() & Qt.KeyboardModifier.ControlModifier):
                self.close_overlay()            # Esc ya da ikinci Ctrl+K kapatır
                return True
            if ev.modifiers() & Qt.KeyboardModifier.ControlModifier and k not in (
                    Qt.Key.Key_A, Qt.Key.Key_C, Qt.Key.Key_V, Qt.Key.Key_X, Qt.Key.Key_Z, Qt.Key.Key_Backspace):
                return True                     # Ctrl+O, Ctrl+J … arkada bir şey açmasın
        return super().eventFilter(obj, ev)


def open_palette(win):
    """Ctrl+K: açık değilse aç, açıksa kapat. Başka bir kutu / katman açıkken açılmaz."""
    from . import dialogs, overlay

    cur = overlay.current()
    if isinstance(cur, Palette):
        cur.close_overlay()
        return None
    if cur is not None or dialogs.current() is not None:
        return None
    p = Palette(win)
    p.open()
    return p
