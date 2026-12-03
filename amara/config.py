"""Yayın ayarları: depo, hata bildirimi, bağış sayfası, güncelleme deposu, imza açık anahtarı."""

# GitHub deposu ve hata bildirimi
REPO_URL = "https://github.com/AmarA032/Amara-Suite"
ISSUES_URL = "https://github.com/AmarA032/Amara-Suite/issues"

# İsteğe bağlı destek / bağış sayfası (Buy Me a Coffee, itch.io, GitHub Sponsors vb.). Boşsa "Destek ol" gizlenir.
DONATE_URL = "https://buymeacoffee.com/Amara032"

# Güncellemelerin alınacağı GitHub deposu: "kullanici/depo". Boşsa güncelleme denetimi kapalıdır.
# Bu depoda "Releases" altında "vX.Y.Z" etiketli sürümler ve "Amara Suite Setup.exe" (+ .sig) olmalı.
UPDATE_REPO = "AmarA032/Amara-Suite"
# (Test için) GitHub yerine doğrudan bir "latest release" JSON adresi. Normalde boş kalır.
UPDATE_API = ""

# Güncelleme dosyalarının (.sig) imzasını doğrulayan AÇIK anahtar.
# Gizli anahtar sadece geliştiricinin bilgisayarında, keys/ klasöründe durur. Paylaşma, GitHub'a yükleme!
PUBLIC_KEY_HEX = "fcc7ef9c654f0e8da0441033eacc66d649e95b21d586059f4ed3ad2f5376f885"
