@echo off
REM Amara Suite - derleme
REM Cift tikla: .venv kurar, paketleri yukler, dist\ icine uygulamayi ve kurulumu uretir.
REM Sonuc: dist\Amara Suite Setup.exe  (arkadaslarina gonderecegin dosya bu)
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo [*] Sanal ortam olusturuluyor...
    where uv >nul 2>nul && (uv venv .venv --python 3.13) || (python -m venv .venv)
    if not exist ".venv\Scripts\python.exe" goto :fail
)

echo [*] Paketler yukleniyor...
where uv >nul 2>nul && (uv pip install --python .venv\Scripts\python.exe -r requirements.txt pyinstaller) || (.venv\Scripts\python.exe -m pip install -r requirements.txt pyinstaller)
if errorlevel 1 goto :fail

.venv\Scripts\python.exe tools\build.py
if errorlevel 1 goto :fail

echo.
echo Hazir: dist\Amara Suite Setup.exe
pause
exit /b 0

:fail
echo.
echo HATA: Islem yarida kaldi. Yukaridaki mesaja bak.
pause
exit /b 1
