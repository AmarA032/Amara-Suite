import time

from PySide6.QtCore import Qt, QTimer
from PySide6.QtGui import QImage, QPixmap
from PySide6.QtWidgets import QApplication, QLabel, QLineEdit, QPlainTextEdit, QStackedWidget, QVBoxLayout, QWidget

from .. import fmt
from ..i18n import i18n, t
from ..notify import notify
from ..paths import output_dir, unique_path
from ..widgets.basic import Card, Segmented, button, combo, hbox, label, toggle_row
from .base import Page

COLORS = [("#000000", "qr.c.black"), ("#5b21b6", "qr.c.purple"), ("#1d4ed8", "qr.c.blue"),
          ("#b91c1c", "qr.c.red"), ("#15803d", "qr.c.green"), ("#db2777", "qr.c.pink")]
SIZES = [6, 10, 16, 28]


class QrPage(Page):
    def build(self):
        self._img = None
        card = Card()
        card.add(label("qr.type", "FieldLabel"))
        self.kind = Segmented(["qr.k.link", "qr.k.text", "qr.k.wifi"])
        self.kind.changed.connect(self._kind_changed)
        card.add(self.kind)
        self.inputs = QStackedWidget()
        self.link = QLineEdit()
        i18n.bind(self.link, lambda w: w.setPlaceholderText(t("qr.link_ph")))
        self.text = QPlainTextEdit()
        self.text.setFixedHeight(90)
        i18n.bind(self.text, lambda w: w.setPlaceholderText(t("qr.text_ph")))
        wifi = QWidget()
        wl = QVBoxLayout(wifi)
        wl.setContentsMargins(0, 0, 0, 0)
        self.ssid = QLineEdit()
        i18n.bind(self.ssid, lambda w: w.setPlaceholderText(t("qr.ssid")))
        self.pwd = QLineEdit()
        self.pwd.setEchoMode(QLineEdit.EchoMode.PasswordEchoOnEdit)
        i18n.bind(self.pwd, lambda w: w.setPlaceholderText(t("qr.password")))
        self.sec = combo(items=[("WPA/WPA2/WPA3", "WPA"), ("WEP", "WEP"), ("—", "nopass")])
        row, self.hidden = toggle_row("qr.hidden")
        wl.addWidget(self.ssid)
        wl.addWidget(self.pwd)
        wl.addLayout(hbox(self.sec, 16, row, None))
        for w in (self.link, self.text, wifi):
            self.inputs.addWidget(w)
        self.inputs.setFixedHeight(130)
        card.add(self.inputs)
        self.color = combo([k for _, k in COLORS])
        self.size = Segmented(["qr.s.small", "qr.s.medium", "qr.s.large", "qr.s.print"], index=1)
        card.add(hbox(label("qr.color", "FieldLabel"), self.color, None))
        card.add(label("qr.size", "FieldLabel"))
        card.add(self.size)

        pv = Card()
        self.preview = QLabel()
        self.preview.setFixedSize(240, 240)
        self.preview.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.preview.setWordWrap(True)        # uzun çevirilerde ipucu yazısı kutudan taşıyordu
        self.preview.setStyleSheet("background:#ffffff; border-radius:12px; color:#777;")
        pv.add(self.preview)
        self.save_btn = button("qr.save", "Primary", "⤓")
        self.save_btn.clicked.connect(self.save)
        self.copy_btn = button("qr.copy", "", "⎘")
        self.copy_btn.clicked.connect(self.copy)
        pv.add(self.save_btn)
        pv.add(self.copy_btn)
        pv.lay.addStretch(1)
        self.add(self.two_col(card, pv, spacing=16))
        self.status = label("", "Muted", wrap=True)
        self.add(self.status)

        self._timer = QTimer(self)
        self._timer.setSingleShot(True)
        self._timer.setInterval(180)
        self._timer.timeout.connect(self.render)
        for sig in (self.link.textChanged, self.text.textChanged, self.ssid.textChanged, self.pwd.textChanged,
                    self.sec.currentIndexChanged, self.hidden.toggled, self.color.currentIndexChanged):
            sig.connect(lambda *_: self._timer.start())
        self.size.changed.connect(lambda *_: self._timer.start())
        i18n.bind(self, lambda w: w.render())

    def _kind_changed(self, i):
        self.inputs.setCurrentIndex(i)
        self._timer.start()

    def payload(self) -> str:
        k = self.kind.index()
        if k == 0:
            url = self.link.text().strip()
            if url and "://" not in url:
                url = "https://" + url
            return url
        if k == 1:
            return self.text.toPlainText().strip()
        ssid = self.ssid.text().strip()
        if not ssid:
            return ""

        def esc(s):
            for ch in "\\;,:\"":
                s = s.replace(ch, "\\" + ch)
            return s

        sec = self.sec.currentData()
        pw = "" if sec == "nopass" else f"P:{esc(self.pwd.text())};"
        return f"WIFI:T:{sec};S:{esc(ssid)};{pw}{'H:true;' if self.hidden.isChecked() else ''};"

    def render(self):
        data = self.payload()
        self._img = None
        if not data:
            self.preview.setPixmap(QPixmap())
            self.preview.setText(t("qr.empty"))
            self.status.setText("")
            return
        try:
            import qrcode
        except ImportError:
            self.preview.setText("qrcode?")
            self.status.setText(t("dep.missing", name="qrcode"))
            return
        q = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=SIZES[self.size.index()], border=3)
        q.add_data(data)
        q.make(fit=True)
        n = q.modules_count
        color = COLORS[self.color.currentIndex()][0]
        box, border = SIZES[self.size.index()], 3
        side = (n + border * 2) * box
        img = QImage(side, side, QImage.Format.Format_RGB32)
        img.fill(Qt.GlobalColor.white)
        from PySide6.QtGui import QColor, QPainter

        p = QPainter(img)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(QColor(color))
        for r, row in enumerate(q.modules):
            for c, on in enumerate(row):
                if on:
                    p.drawRect((c + border) * box, (r + border) * box, box, box)
        p.end()
        self._img = img
        self.preview.setPixmap(QPixmap.fromImage(img).scaled(
            self.preview.size(), Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.FastTransformation))
        self.status.setText(t("qr.info", n=n, px=side, chars=len(data)))

    def save(self):
        if self._img is None:
            self.render()
        if self._img is None:
            notify(t("qr.empty"), "", "warning")
            return
        out = unique_path(output_dir() / f"Amara_QR_{time.strftime('%Y%m%d_%H%M%S')}.png")
        self._img.save(str(out), "PNG")
        notify(t("qr.saved"), f"{out.name} · {fmt.size(out.stat().st_size)}", "success")

    def copy(self):
        if self._img is not None:
            QApplication.clipboard().setImage(self._img)
            notify(t("qr.copied"), "", "success")
