"""Kurulum ve kaldırma pencereleri için ortak, uygulamayla aynı tarzda kabuk."""
from PySide6.QtCore import Qt
from PySide6.QtGui import QFont, QIcon
from PySide6.QtWidgets import QApplication, QHBoxLayout, QLabel, QMainWindow, QProgressBar, QVBoxLayout

from . import APP_NAME, fonts, theme, winstyle
from .i18n import i18n
from .paths import resource
from .widgets.backdrop import Backdrop


def prepare_app():
    """Font, dil ve temayı yükler (QApplication oluşturulduktan sonra)."""
    app = QApplication.instance()
    app.setStyle("Fusion")
    fonts.init()
    i18n.set_language(i18n.detect())
    apply_style()


def apply_style():
    app = QApplication.instance()
    fam = fonts.body("")
    app.setStyleSheet(theme.build_qss("ufuk", fam, 10, True))     # 2.1: kurulum da Ufuk'un siyah-beyaz dilinde
    f = fonts.smooth(QFont(fam))
    f.setPointSize(10)
    app.setFont(f)


class Shell(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle(APP_NAME)
        self.setWindowIcon(QIcon(str(resource("assets", "app_icon.ico"))))
        self.setFixedSize(780, 580)
        from .widgets import ufuk

        ufuk._GL_OK = False                 # kurulum programında OpenGL yok: ufuk işlemciyle (aynı görünüş) çizilir
        self.backdrop = Backdrop()
        self.setCentralWidget(self.backdrop)
        lay = QVBoxLayout(self.backdrop)
        lay.setContentsMargins(56, 44, 56, 40)
        lay.setSpacing(0)
        self.kicker = QLabel()
        self.kicker.setObjectName("PageSub")      # sürüm bilgisi: sade, soluk tek satır
        self.title = QLabel()
        self.title.setObjectName("PageTitle")
        lay.addWidget(self.title)
        lay.addSpacing(4)
        lay.addWidget(self.kicker)
        lay.addSpacing(28)
        self.body = QVBoxLayout()
        self.body.setSpacing(14)
        lay.addLayout(self.body)
        lay.addStretch(1)
        self.status = QLabel()
        self.status.setObjectName("Muted")
        self.status.setWordWrap(True)
        self.bar = QProgressBar()
        self.bar.setTextVisible(False)
        self.bar.setRange(0, 100)
        self.bar.hide()
        lay.addWidget(self.status)
        lay.addSpacing(8)
        lay.addWidget(self.bar)
        lay.addSpacing(18)
        self.footer = QHBoxLayout()
        self.footer.setSpacing(14)
        lay.addLayout(self.footer)
        self._chrome = False
        self.setWindowOpacity(0.0)          # beyaz kutu olarak patlamasın: siyahtan belirir

    def showEvent(self, e):
        super().showEvent(e)
        if not self._chrome:
            self._chrome = True
            winstyle.apply_chrome(self, theme.current())
            # Ufuk: derin siyah, altta küre; ışık fareyi izler, toz zerreleri; açılışta ufuk soldan sağa yanar
            self.backdrop.set_ufuk(True, True)
            self.backdrop.start_reveal()
            from PySide6.QtCore import QTimer

            from .widgets.feel import Tween, ease_out

            def appear():
                tw = Tween(self, 450, lambda t: self.setWindowOpacity(ease_out(t)))
                tw.finished.connect(lambda: self.setWindowOpacity(1.0))
                tw.start()
                self._appear = tw
            QTimer.singleShot(60, appear)
            QTimer.singleShot(1200, lambda: self.setWindowOpacity(1.0))   # ne olursa olsun görünür kalsın

    def set_footer(self, *widgets, stretch_first=False):
        while self.footer.count():
            it = self.footer.takeAt(0)
            if it.widget():
                it.widget().hide()
                it.widget().setParent(None)
        for w in widgets:
            if w is None:
                self.footer.addStretch(1)
            else:
                self.footer.addWidget(w, 0, Qt.AlignmentFlag.AlignVCenter)
