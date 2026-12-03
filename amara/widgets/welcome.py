"""İlk açılış karşılaması: üç kısa adım (dil, görünüm, kayıt yeri + FFmpeg). Sadece ilk kurulumda bir kez
gösterilir; 'Atla' ile geçilebilir, seçimler anında uygulanır. Yeniden görmek için: Main.py --welcome"""
from PySide6.QtCore import QRectF, QSize, Qt
from PySide6.QtGui import QColor, QPainter, QPen
from PySide6.QtWidgets import (QAbstractButton, QButtonGroup, QDialog, QFileDialog, QHBoxLayout, QLabel,
                               QPushButton, QStackedWidget, QVBoxLayout, QWidget)

from .. import theme
from ..i18n import LANGUAGES, i18n, t, tr
from ..paths import output_dir
from ..settings import settings
from .basic import button, combo, hbox, label, soft_path

THEMES = ["graphite", "crimson", "porcelain", "uwu"]


class _ThemeCard(QAbstractButton):
    """Temanın küçük bir kopyası: kenar çubuğu, kart, vurgu rengi. Seçilince çerçevelenir."""

    def __init__(self, tid):
        super().__init__()
        self.tid = tid
        self.setCheckable(True)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setFixedSize(132, 112)
        i18n.bind(self, lambda w: w.update())

    def sizeHint(self):
        return QSize(132, 112)

    def paintEvent(self, e):
        th = theme.get(self.tid)
        cur = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        prev = QRectF(4, 4, self.width() - 8, 70)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(QColor(th["bg"]))
        p.drawRoundedRect(prev, 8, 8)
        p.setBrush(QColor(th["side"]))
        p.drawRoundedRect(QRectF(prev.left(), prev.top(), 30, prev.height()), 8, 8)
        p.setBrush(QColor(th["surface"]))
        p.drawRoundedRect(QRectF(prev.left() + 38, prev.top() + 12, prev.width() - 46, 30), 5, 5)
        p.setBrush(QColor(th["text"]))
        p.drawRoundedRect(QRectF(prev.left() + 44, prev.top() + 19, 40, 4), 2, 2)
        p.setBrush(QColor(th["muted"]))
        p.drawRoundedRect(QRectF(prev.left() + 44, prev.top() + 28, 56, 3), 1.5, 1.5)
        p.setBrush(QColor(th["accent"]))
        p.drawRoundedRect(QRectF(prev.left() + 38, prev.bottom() - 18, 34, 10), 3, 3)
        if self.isChecked() or self.underMouse():
            p.setPen(QPen(QColor(cur["accent"]) if self.isChecked() else QColor(cur["muted"]), 2))
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawRoundedRect(prev.adjusted(-2, -2, 2, 2), 10, 10)
        p.setPen(QColor(cur["text"] if self.isChecked() else cur["muted"]))
        name = t(f"theme.{self.tid}").split(" (")[0]
        p.drawText(QRectF(0, prev.bottom() + 8, self.width(), 24), Qt.AlignmentFlag.AlignCenter, name)

    def enterEvent(self, e):
        self.update()

    def leaveEvent(self, e):
        self.update()


class WelcomeDialog(QDialog):
    def __init__(self, win):
        super().__init__(win)
        self.win = win
        self.setModal(True)
        self.setObjectName("Welcome")
        self.setWindowTitle("Amara Suite")
        self.setFixedSize(640, 470)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(36, 30, 36, 26)
        lay.setSpacing(0)
        self.stack = QStackedWidget()
        lay.addWidget(self.stack, 1)
        self.stack.addWidget(self._step_lang())
        self.stack.addWidget(self._step_look())
        self.stack.addWidget(self._step_setup())
        foot = QHBoxLayout()
        self.dots = QLabel()
        self.dots.setObjectName("Hint")
        self.skip = button("welcome.skip", "Ghost")
        self.skip.clicked.connect(self.accept)
        self.back = button("welcome.back", "")
        self.back.clicked.connect(lambda: self._go(-1))
        self.next = button("welcome.next", "Primary")
        self.next.clicked.connect(lambda: self._go(1))
        foot.addWidget(self.dots)
        foot.addStretch(1)
        foot.addWidget(self.skip)
        foot.addSpacing(8)
        foot.addWidget(self.back)
        foot.addSpacing(8)
        foot.addWidget(self.next)
        lay.addLayout(foot)
        i18n.bind(self, lambda w: w._sync())
        self._sync()

    # ------------------------------------------------------------------ adımlar
    def _head(self, title_key, lead_key):
        box = QVBoxLayout()
        box.setSpacing(6)
        if title_key == "welcome.title":    # ilk sayfanın başlığı kendini yazar (sığmazsa düz görünür)
            from .write import WriteLabel

            title = WriteLabel(delay_ms=260)
            title.setObjectName("PageTitle")
            tr(title, title_key)
        else:
            title = label(title_key, "PageTitle", wrap=True)
        lead = label(lead_key, "PageSub", wrap=True)
        box.addWidget(title)
        box.addWidget(lead)
        box.addSpacing(22)
        return box

    def _step_lang(self):
        w = QWidget()
        v = QVBoxLayout(w)
        v.setContentsMargins(0, 0, 0, 0)
        v.addLayout(self._head("welcome.title", "welcome.lead"))
        self.lang = combo(items=[(name, code) for code, name in LANGUAGES])
        cur = settings.get("language") or i18n.lang
        codes = [c for c, _ in LANGUAGES]
        self.lang.setCurrentIndex(codes.index(cur) if cur in codes else 0)
        self.lang.setMaximumWidth(320)
        self.lang.currentIndexChanged.connect(lambda *_: settings.set("language", self.lang.currentData()))
        v.addWidget(label("welcome.lang", "FieldLabel"))
        v.addWidget(self.lang)
        v.addStretch(1)
        return w

    def _step_look(self):
        w = QWidget()
        v = QVBoxLayout(w)
        v.setContentsMargins(0, 0, 0, 0)
        v.addLayout(self._head("welcome.look_title", "welcome.look_lead"))
        row = QHBoxLayout()
        row.setSpacing(10)
        self.cards = QButtonGroup(self)
        self.cards.setExclusive(True)
        cur = settings.get("theme") or theme.DEFAULT_THEME
        for tid in THEMES:
            c = _ThemeCard(tid)
            c.setChecked(tid == cur)
            c.clicked.connect(lambda _=False, tid=tid: settings.set("theme", tid))
            self.cards.addButton(c)
            row.addWidget(c)
        row.addStretch(1)
        v.addLayout(row)
        v.addSpacing(14)
        v.addWidget(label("welcome.look_more", "Hint", wrap=True))
        v.addStretch(1)
        return w

    def _step_setup(self):
        from ..ffmpeg import find_ffmpeg

        w = QWidget()
        v = QVBoxLayout(w)
        v.setContentsMargins(0, 0, 0, 0)
        v.addLayout(self._head("welcome.setup_title", "welcome.setup_lead"))
        v.addWidget(label("welcome.out", "FieldLabel"))
        self.out_lb = QLabel()
        self.out_lb.setWordWrap(True)
        change = button("out.change", "", "▤")
        change.clicked.connect(self._pick_out)
        v.addLayout(hbox(self.out_lb, None, change))
        v.addSpacing(18)
        v.addWidget(label("welcome.ffmpeg", "FieldLabel"))
        self.ff_lb = label("", "Muted", wrap=True)
        self.ff_get = QPushButton()
        self.ff_get.setCursor(Qt.CursorShape.PointingHandCursor)
        i18n.bind(self.ff_get, lambda b: b.setText(t("welcome.ffmpeg_get")))
        self.ff_get.clicked.connect(self._get_ffmpeg)
        v.addLayout(hbox(self.ff_lb, None, self.ff_get))
        self._have_ff = bool(find_ffmpeg())
        v.addStretch(1)
        return w

    def _pick_out(self):
        d = QFileDialog.getExistingDirectory(self, t("out.change"), str(output_dir()))
        if d:
            settings.set("output_dir", d)
            self._sync()

    def _get_ffmpeg(self):
        """Pencere kapanır, Ayarlar'da FFmpeg indirmesi başlar (ilerleme orada görünür)."""
        self.accept()
        self.win.show_page("settings")
        page = self.win.pages.get("settings")
        if page is not None and hasattr(page, "install_ffmpeg"):
            from PySide6.QtCore import QTimer

            QTimer.singleShot(150, page.install_ffmpeg)

    # ------------------------------------------------------------------ gezinme
    def _go(self, d):
        i = self.stack.currentIndex() + d
        if i >= self.stack.count():
            self.accept()
            return
        self.stack.setCurrentIndex(max(0, i))
        self._sync()

    def _sync(self):
        import sys

        i, n = self.stack.currentIndex(), self.stack.count()
        self.dots.setText(t("welcome.step", i=i + 1, n=n))
        self.back.setVisible(i > 0)
        last = i == n - 1
        self.next.setText(t("welcome.start") if last else t("welcome.next"))
        self.skip.setVisible(not last)
        if hasattr(self, "out_lb"):
            self.out_lb.setText(soft_path(output_dir()))
            if self._have_ff:
                self.ff_lb.setText(t("welcome.ffmpeg_ok"))
            elif sys.platform == "win32":
                self.ff_lb.setText(t("welcome.ffmpeg_missing"))
            else:
                self.ff_lb.setText(t("ffmpeg.linux_install"))
            self.ff_get.setVisible(not self._have_ff and sys.platform == "win32")
        for c in getattr(self, "cards", QButtonGroup()).buttons():
            c.update()

    def done(self, r):
        settings.set("welcomed", True)
        super().done(r)
