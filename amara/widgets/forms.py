"""Ayar formları için küçük yapı taşları: açılır 'Gelişmiş' bölümü, değerli kaydırıcı, alan ızgarası."""
from PySide6.QtCore import QEasingCurve, QPropertyAnimation, Qt, Signal
from PySide6.QtWidgets import (QCheckBox, QDoubleSpinBox, QGridLayout, QLabel, QLineEdit, QPushButton, QSizePolicy,
                             QSlider, QSpinBox, QVBoxLayout, QWidget)

from ..i18n import i18n, t
from .basic import combo, hbox, label, tip


class FieldBox(QWidget):
    """Küçük başlık + kontrol. Devre dışı bırakılınca başlık da soluklaşır."""

    def __init__(self, key: str, widget: QWidget, hint: str = ""):
        super().__init__()
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(3)
        self.title = label(key, "FieldLabel")
        lay.addWidget(self.title)
        lay.addWidget(widget)
        self.widget = widget
        if hint:
            tip(self.title, hint)
            tip(widget, hint)

    def setEnabled(self, on: bool):  # noqa: N802
        super().setEnabled(on)
        self.title.setEnabled(on)


def grid(items, cols=2, hspace=32, vspace=18) -> QGridLayout:
    """items: QWidget listesi (None = boş hücre). Soldan sağa, yukarıdan aşağı dizer."""
    g = QGridLayout()
    g.setHorizontalSpacing(hspace)
    g.setVerticalSpacing(vspace)
    for c in range(cols):
        g.setColumnStretch(c, 1)
    for i, w in enumerate(items):
        if w is not None:
            g.addWidget(w, i // cols, i % cols)
    return g


def repack(g: QGridLayout, items, cols=2):
    """Gizli olanları atlayıp görünenleri yeniden diz (gizli alan ızgarada boş hücre bırakmasın)."""
    for w in items:
        g.removeWidget(w)
    for i, w in enumerate(w for w in items if not w.isHidden()):
        g.addWidget(w, i // cols, i % cols)


def page(*items, spacing=18) -> QWidget:
    """Sekme içeriği: alt alta düzenler/widget'lar."""
    w = QWidget()
    lay = QVBoxLayout(w)
    lay.setContentsMargins(0, 14, 0, 4)
    lay.setSpacing(spacing)
    for it in items:
        if isinstance(it, QWidget):
            lay.addWidget(it)
        else:
            lay.addLayout(it)
    lay.addStretch(1)
    return w


class ValueSlider(QWidget):
    """Kaydırıcı + sağda canlı değer metni. fmt(v) → gösterilecek metin."""
    valueChanged = Signal(int)

    def __init__(self, lo, hi, value, fmt=None, width=64):
        super().__init__()
        self.fmt = fmt or (lambda v: str(v))
        self.slider = QSlider(Qt.Orientation.Horizontal)
        self.slider.setRange(lo, hi)
        self.slider.setValue(value)
        self.text = QLabel()
        self.text.setObjectName("Muted")
        self.text.setMinimumWidth(width)
        self.text.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        lay = hbox(self.slider, self.text, spacing=12)
        self.setLayout(lay)
        self.slider.valueChanged.connect(self._changed)
        i18n.bind(self, lambda w: w._refresh())

    def _refresh(self):
        self.text.setText(self.fmt(self.slider.value()))

    def _changed(self, v):
        self._refresh()
        self.valueChanged.emit(v)

    def value(self) -> int:
        return self.slider.value()

    def setValue(self, v):  # noqa: N802
        self.slider.setValue(int(v))
        self._refresh()

    def setRange(self, lo, hi):  # noqa: N802
        self.slider.setRange(lo, hi)


class Collapsible(QWidget):
    """'GELİŞMİŞ ▾' yazılı küçük düğme; tıklayınca altındaki bölüm yumuşakça açılır."""
    toggled = Signal(bool)

    def __init__(self, key="common.advanced", content: QWidget | None = None, open_=False, setting: str = ""):
        super().__init__()
        from ..settings import settings

        self._key, self._setting = key, setting
        if setting:
            open_ = bool(settings.get(setting) if settings.get(setting) is not None else open_)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(10)
        self.btn = QPushButton()
        self.btn.setObjectName("Ghost")
        self.btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.btn.setSizePolicy(QSizePolicy.Policy.Maximum, QSizePolicy.Policy.Fixed)
        self.btn.clicked.connect(lambda: self.set_open(not self._open))
        lay.addLayout(hbox(self.btn, None))
        self.body = content or QWidget()
        lay.addWidget(self.body)
        self._open = open_
        self.body.setVisible(open_)
        self._anim = None
        i18n.bind(self, lambda w: w._label())

    def _label(self):
        from .basic import chevron

        self.btn.setText(t(self._key))
        if getattr(self.btn, "_chev", None) is None:
            chevron(self.btn, lambda: self._open)
        self.btn._chev.place()

    def is_open(self) -> bool:
        return self._open

    def set_open(self, on: bool):
        from ..settings import settings

        self._open = on
        self._label()
        if self._setting:
            settings.set(self._setting, on)
        if on:
            self.body.setVisible(True)
            if settings.get("animations"):
                self.body.setMaximumHeight(0)
                end = self.body.sizeHint().height()
                anim = QPropertyAnimation(self.body, b"maximumHeight", self)
                anim.setDuration(220)
                anim.setStartValue(0)
                anim.setEndValue(max(1, end))
                anim.setEasingCurve(QEasingCurve.Type.OutCubic)
                anim.finished.connect(lambda: self.body.setMaximumHeight(16777215))
                anim.start(QPropertyAnimation.DeletionPolicy.DeleteWhenStopped)
                self._anim = anim
        else:
            self.body.setVisible(False)
        self.toggled.emit(on)


def spin(lo, hi, value, suffix="", step=1, width=120, decimals=None):
    s = QDoubleSpinBox() if decimals is not None else QSpinBox()
    if decimals is not None:
        s.setDecimals(decimals)
    s.setRange(lo, hi)
    s.setSingleStep(step)
    s.setValue(value)
    if suffix:
        s.setSuffix(suffix)
    s.setMinimumWidth(width)
    # NoButtons KULLANMA: temadaki '::up-button { width: 0 }' ile birleşince yazı alanı 1 px'e düşüyor
    s.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
    s.wheelEvent = lambda e: e.ignore()  # sayfa kayarken değer değişmesin
    return s


def check(text: str, checked=False) -> QCheckBox:
    c = QCheckBox(text)
    c.setChecked(checked)
    c.setCursor(Qt.CursorShape.PointingHandCursor)
    return c


def line(placeholder_key: str = "") -> QLineEdit:
    e = QLineEdit()
    if placeholder_key:
        i18n.bind(e, lambda w: w.setPlaceholderText(t(placeholder_key)))
    return e


def select(keys=None, items=None, data=None):
    """Çevrilebilir seçenek kutusu; data verilirse her öğeye değer bağlanır."""
    c = combo(keys, items)
    if data is not None:
        for i, d in enumerate(data):
            if i < c.count():
                c.setItemData(i, d)
    return c


def set_by_data(c, value):
    i = c.findData(value)
    if i >= 0:
        c.setCurrentIndex(i)
