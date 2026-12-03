"""Görevler paneli: tüm sayfalardaki işler tek listede (sağdan kayarak açılır).

Satırlar yerinde güncellenir (her ilerleme adımında yeniden kurulmaz); güncellemeler saniyede ~8 kez
toplanır. Kenar çubuğundaki düğme çalışan işlerin genel ilerlemesini halka olarak gösterir.
"""
from PySide6.QtCore import QEasingCurve, QPoint, QPointF, QPropertyAnimation, QRectF, QSize, Qt, QTimer, Signal
from PySide6.QtGui import QColor, QPainter, QPen
from PySide6.QtWidgets import (QFrame, QHBoxLayout, QLabel, QProgressBar, QPushButton, QScrollArea, QVBoxLayout,
                               QWidget)

from .. import fmt, icons, theme
from ..i18n import i18n, t
from ..paths import reveal
from ..tasks import center

WIDTH = 360


def _icon_btn(name, tip_key, col="muted") -> QPushButton:
    b = QPushButton()
    b.setObjectName("Ghost")
    b.setCursor(Qt.CursorShape.PointingHandCursor)
    b.setFixedSize(30, 30)
    icons.apply(b, name, 16, col)
    i18n.bind(b, lambda w: (w.setToolTip(t(tip_key)), w.setAccessibleName(t(tip_key))))
    return b


class _Row(QFrame):
    open_page = Signal(str)

    def __init__(self, task):
        super().__init__()
        self.task = task
        self.setObjectName("TaskRow")
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        lay = QHBoxLayout(self)
        lay.setContentsMargins(12, 10, 8, 10)
        lay.setSpacing(10)
        from ..pages import PAGE_INDEX

        self.ic = QLabel()
        self.ic.setFixedSize(18, 18)
        self.ic.setPixmap(icons.pixmap(PAGE_INDEX.get(task.pid, ("", "", ""))[2], 18, "muted"))
        lay.addWidget(self.ic, 0, Qt.AlignmentFlag.AlignTop)
        col = QVBoxLayout()
        col.setSpacing(3)
        self.title = QLabel(t(f"page.{task.pid}.title"))
        self.title.setObjectName("TaskTitle")
        self.name = QLabel()
        self.name.setObjectName("Hint")
        self.bar = QProgressBar()
        self.bar.setTextVisible(False)
        self.bar.setRange(0, 100)
        self.status = QLabel()
        self.status.setObjectName("Hint")
        self.status.setWordWrap(True)
        for w in (self.title, self.name, self.bar, self.status):
            col.addWidget(w)
        lay.addLayout(col, 1)
        self.cancel_btn = _icon_btn("x", "tasks.cancel")
        self.cancel_btn.clicked.connect(lambda: self.task.cancel())
        self.open_btn = _icon_btn("folder-open", "job.show")
        self.open_btn.clicked.connect(lambda: reveal(self.task.out) if self.task.out else None)
        lay.addWidget(self.cancel_btn, 0, Qt.AlignmentFlag.AlignTop)
        lay.addWidget(self.open_btn, 0, Qt.AlignmentFlag.AlignTop)
        i18n.bind(self, lambda w: w.sync())     # dil / tema değişince (durum rengi açık temada koyu) yeniden

    def mouseReleaseEvent(self, e):
        if e.button() == Qt.MouseButton.LeftButton:
            self.open_page.emit(self.task.pid)

    def sync(self):
        tk = self.task
        short = self.name.fontMetrics().elidedText(tk.name, Qt.TextElideMode.ElideMiddle, 250)
        self.name.setText(short)
        self.name.setToolTip(tk.name if short != tk.name else "")      # kısaldıysa tam adı üzerine gelince
        self.name.setVisible(bool(tk.name))
        running = tk.state == "running"
        self.cancel_btn.setVisible(running)
        self.open_btn.setVisible(tk.state == "done" and bool(tk.out))
        self.bar.setVisible(running)
        if running:
            if tk.progress < 0:
                self.bar.setRange(0, 0)
            else:
                self.bar.setRange(0, 100)
                self.bar.setValue(tk.progress)
            eta = tk.eta()
            pct = "…" if tk.progress < 0 else f"%{tk.progress}" if i18n.lang == "tr" else f"{tk.progress}%"
            self.status.setText(pct + (f"  ·  {t('tasks.left', time=fmt.clock(eta))}" if eta and eta >= 1 else ""))
            self.status.setStyleSheet("")
        elif tk.state == "done":
            self.status.setText(t("tasks.done", time=fmt.clock(tk.ended - tk.started)))
            self.status.setStyleSheet(f"color: {theme.SUCCESS};")
        elif tk.state == "cancelled":
            self.status.setText(t("job.cancelled"))
            self.status.setStyleSheet("")
        else:
            first = (tk.msg or "").strip().splitlines()[0] if tk.msg else ""
            self.status.setText(t("tasks.failed") + (f": {first[:140]}" if first else ""))
            self.status.setStyleSheet(f"color: {theme.DANGER};")


class TaskPanel(QFrame):
    """Pencerenin sağından kayan görev listesi."""
    open_page = Signal(str)
    opened = Signal(bool)

    def __init__(self, window):
        super().__init__(window)
        self.setObjectName("TaskPanel")
        self.win = window
        self.setFixedWidth(WIDTH)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(18, 18, 14, 14)
        lay.setSpacing(10)
        head = QHBoxLayout()
        self.head = QLabel()
        self.head.setObjectName("Section")
        i18n.bind(self.head, lambda w: w.setText(t("tasks.title")))
        self.clear_btn = QPushButton()
        self.clear_btn.setObjectName("Ghost")
        self.clear_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        i18n.bind(self.clear_btn, lambda w: w.setText(t("tasks.clear")))
        self.clear_btn.clicked.connect(center.clear_finished)
        close = _icon_btn("x", "tasks.close")
        close.clicked.connect(lambda: self.toggle(False))
        head.addWidget(self.head)
        head.addStretch(1)
        head.addWidget(self.clear_btn)
        head.addWidget(close)
        lay.addLayout(head)
        self.scroll = QScrollArea()
        self.scroll.setObjectName("TaskScroll")
        self.scroll.setWidgetResizable(True)
        self.scroll.setFrameShape(QFrame.Shape.NoFrame)
        self.scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        inner = QWidget()
        inner.setObjectName("TaskInner")
        self.list = QVBoxLayout(inner)
        self.list.setContentsMargins(0, 0, 4, 0)
        self.list.setSpacing(8)
        self.empty = QLabel()
        self.empty.setObjectName("Muted")
        self.empty.setWordWrap(True)
        self.empty.setAlignment(Qt.AlignmentFlag.AlignCenter)
        i18n.bind(self.empty, lambda w: w.setText(t("tasks.empty")))
        self.list.addWidget(self.empty)
        self.list.addStretch(1)
        self.scroll.setWidget(inner)
        lay.addWidget(self.scroll, 1)
        self._rows: dict[int, _Row] = {}
        self._open = False
        self._anim = QPropertyAnimation(self, b"pos", self)
        self._anim.setDuration(220)
        self._anim.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._anim.finished.connect(lambda: None if self._open else self.hide())
        self._pending = QTimer(self)
        self._pending.setSingleShot(True)
        self._pending.setInterval(120)
        self._pending.timeout.connect(self._sync)
        center.changed.connect(self._pending.start)
        i18n.bind(self, lambda w: w._sync(rebuild=True))
        self.hide()

    # ------------------------------------------------------------------ aç / kapa
    def _top(self) -> int:
        """Kendi üst şeridimiz varsa panel onun altından başlar (küçült/kapat düğmeleri hep erişilebilir)."""
        strip = getattr(self.win, "title_strip", None)
        return strip.HEIGHT if strip is not None else 0

    def place(self):
        r = self.win.rect()
        self.setFixedHeight(r.height() - self._top())
        self.move(self._x(self._open), self._top())

    def _x(self, open_: bool) -> int:
        w = self.win.width()
        return w - WIDTH if open_ else w

    def toggle(self, on=None):
        from ..settings import settings

        on = (not self._open) if on is None else on
        if on == self._open:
            return
        self._open = on
        self.opened.emit(on)
        self.setFixedHeight(self.win.height() - self._top())
        if on:
            self._sync()
            self.show()
            self.raise_()
        self._anim.stop()
        if settings.get("animations"):
            self._anim.setStartValue(QPoint(self.x() if self.isVisible() else self._x(False), self._top()))
            self._anim.setEndValue(QPoint(self._x(on), self._top()))
            self._anim.start()
        else:
            self.move(self._x(on), self._top())
            if not on:
                self.hide()

    def is_open(self) -> bool:
        return self._open

    # ------------------------------------------------------------------ liste
    def _sync(self, rebuild=False):
        if rebuild:
            for row in self._rows.values():
                row.deleteLater()
            self._rows.clear()
        ids = {tk.id for tk in center.tasks}
        for tid in [k for k in self._rows if k not in ids]:
            self._rows.pop(tid).deleteLater()
        for tk in center.tasks:                       # eskiden yeniye; her yeni satır başa: en yeni üstte
            row = self._rows.get(tk.id)
            if row is None:
                row = _Row(tk)
                row.open_page.connect(self.open_page.emit)
                self._rows[tk.id] = row
                self.list.insertWidget(0, row)
            else:
                row.sync()
        self.empty.setVisible(not center.tasks)
        self.clear_btn.setVisible(any(tk.state != "running" for tk in center.tasks))


class TaskButton(QPushButton):
    """Kenar çubuğundaki görevler düğmesi: çalışan iş varsa simgenin etrafında genel ilerleme halkası ve sayı."""

    def __init__(self):
        super().__init__()
        self.setObjectName("TaskButton")
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self.setFixedSize(34, 34)
        self._spin = 0.0
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._tick)
        from .. import frames
        from PySide6.QtCore import QElapsedTimer

        frames.bind(self._timer, 40)
        self._clock = QElapsedTimer()
        self._clock.start()
        center.changed.connect(self._changed)
        i18n.bind(self, lambda w: w._changed())

    def _tick(self):
        dt = min(0.1, self._clock.restart() / 1000.0)
        self._spin = (self._spin + 300.0 * dt) % 360      # süreye bağlı: kare hızı artınca hızlanmaz
        self.update()

    def _changed(self):
        n = len(center.running())
        self.setToolTip(t("tasks.tip_running", n=n) if n else t("tasks.title"))
        self.setAccessibleName(self.toolTip())
        if center.overall() == -1 and not self._timer.isActive():
            self._timer.start()
        elif center.overall() != -1:
            self._timer.stop()
        self.update()

    def sizeHint(self):
        return QSize(34, 34)

    def enterEvent(self, e):
        self.update()
        super().enterEvent(e)

    def leaveEvent(self, e):
        self.update()
        super().leaveEvent(e)

    def paintEvent(self, e):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        hov = self.underMouse()
        if hov:
            bg = QColor(theme.current()["text"])
            bg.setAlphaF(0.06)
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(bg)
            p.drawEllipse(QRectF(1, 1, 32, 32))
        overall = center.overall()
        col = "text" if (hov or overall is not None) else "muted"
        p.drawPixmap(QPointF(8, 8), icons.pixmap("list-checks", 18, col))
        if overall is None:
            return
        r = QRectF(2.5, 2.5, 29, 29)
        track = QColor(theme.current()["text"])
        track.setAlphaF(0.12)
        p.setPen(QPen(track, 2))
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.drawEllipse(r)
        p.setPen(QPen(QColor(theme.current()["accent"]), 2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        if overall < 0:
            p.drawArc(r, int((90 - self._spin) * 16), int(-90 * 16))
        else:
            p.drawArc(r, 90 * 16, int(-360 * 16 * overall / 100))
        n = len(center.running())
        if n > 1:       # birden fazla iş: köşede küçük sayı
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(QColor(theme.current()["accent"]))
            p.drawEllipse(QRectF(21, 0, 13, 13))
            f = p.font()
            f.setPointSizeF(7)
            f.setBold(True)
            p.setFont(f)
            p.setPen(QColor(theme.current().get("on_accent", "#ffffff")))   # vurgu dolgusu üstünde okunur
            p.drawText(QRectF(21, 0, 13, 13), Qt.AlignmentFlag.AlignCenter, str(n))
