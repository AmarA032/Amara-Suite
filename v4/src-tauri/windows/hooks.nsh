; Amara Suite v4 — Custom NSIS Installer & Uninstaller Hooks
; 1) PREINSTALL: Safely removes legacy Python v3 installation (%LOCALAPPDATA%\Programs\Amara Suite
;    + HKCU Uninstall\AmaraSuite + old shortcuts/autostart) so users never end up with duplicate
;    Amara Suite entries. User settings, FFmpeg, and downloaded AI models in %APPDATA%\AmaraSuite
;    are ALWAYS preserved so v4 migrates them automatically on first launch.
; 2) POSTINSTALL: Writes .amara_install marker (enabling signed in-app auto-updates) and refreshes
;    Windows Explorer icon cache.
; 3) POSTUNINSTALL: Cleans autostart registry entries and, on interactive (non-silent) uninstall,
;    offers to remove %APPDATA%\AmaraSuite (settings, FFmpeg, AI models) with No as safe default.

!macro NSIS_HOOK_PREINSTALL
  Push $R0

  ; Check legacy v3 Uninstall registry entry for its InstallLocation
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AmaraSuite" "InstallLocation"
  ${If} $R0 != ""
    ${If} ${FileExists} "$R0\Amara Suite.exe"
    ${OrIf} ${FileExists} "$R0\.amara_install"
    ${OrIf} ${FileExists} "$R0\_internal\*.*"
      DetailPrint "Removing previous Amara Suite v3 installation..."
      nsExec::Exec 'taskkill.exe /IM "Amara Suite.exe" /F'
      Sleep 400
      ${If} $R0 != $INSTDIR
        RMDir /r "$R0"
      ${Else}
        RMDir /r "$INSTDIR\_internal"
        Delete "$INSTDIR\Amara Suite.exe"
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ; Fallback check for default legacy v3 folder (%LOCALAPPDATA%\Programs\Amara Suite)
  StrCpy $R0 "$LOCALAPPDATA\Programs\Amara Suite"
  ${If} $R0 != $INSTDIR
    ${If} ${FileExists} "$R0\Amara Suite.exe"
    ${OrIf} ${FileExists} "$R0\_internal\*.*"
    ${OrIf} ${FileExists} "$R0\.amara_install"
      DetailPrint "Cleaning up legacy Amara Suite folder..."
      nsExec::Exec 'taskkill.exe /IM "Amara Suite.exe" /F'
      Sleep 400
      RMDir /r "$R0"
    ${EndIf}
  ${EndIf}

  ; Clean legacy v3 registry keys & old shortcuts (prevents duplicate Apps & Features entries)
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AmaraSuite"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "AmaraSuite"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "AmaraSuite"
  Delete "$DESKTOP\Amara Suite.lnk"
  Delete "$SMPROGRAMS\Amara Suite.lnk"

  Pop $R0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Push $R1
  FileOpen $R1 "$INSTDIR\.amara_install" w
  ${If} $R1 != ""
    FileWrite $R1 "4.0.3"
    FileClose $R1
  ${EndIf}
  Pop $R1
!ifdef AMARA_EXPLORER
  ; Only the signed build includes the external-location package.
  SetOutPath "$INSTDIR"
  File "${AMARA_EXPLORER}\AmaraExplorer.dll"
  File "${AMARA_EXPLORER}\AmaraExplorer.msix"
  File "${AMARA_EXPLORER}\Logo.png"
  File "${AMARA_EXPLORER}\Small.png"
  Push $R1
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "if ([Environment]::OSVersion.Version.Build -ge 22000) { Add-AppxPackage -Path (Join-Path (Get-Location).Path AmaraExplorer.msix) -ExternalLocation (Get-Location).Path -ErrorAction Stop }"'
  Pop $R1
  ${If} $R1 != 0
    DetailPrint "Explorer integration could not be registered ($R1). Amara Suite is still available."
    IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "Amara Suite was installed, but Windows could not register the Explorer command."
  ${EndIf}
  Pop $R1
!endif
  ; Flush Windows Explorer icon cache so upgraded shortcuts show the fresh icon
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
!ifdef AMARA_EXPLORER
  Push $R1
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "Get-AppxPackage -Name AmaraSuite.Explorer | Remove-AppxPackage -ErrorAction Stop"'
  Pop $R1
  ${If} $R1 != 0
    DetailPrint "Explorer command removal failed ($R1)."
  ${EndIf}
  Pop $R1
  Delete "$INSTDIR\AmaraExplorer.msix"
  Delete /REBOOTOK "$INSTDIR\AmaraExplorer.dll"
  Delete "$INSTDIR\Logo.png"
  Delete "$INSTDIR\Small.png"
!endif
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\.amara_install"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "AmaraSuiteV4"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "AmaraSuiteV4"

  ; Only prompt when a user runs Uninstall interactively (NEVER during silent /S updates)
  ${Unless} ${Silent}
    ${If} ${FileExists} "$APPDATA\AmaraSuite\*.*"
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete Amara Suite settings, FFmpeg, and downloaded AI models in $APPDATA\AmaraSuite?$\r$\n$\r$\nChoose No to keep them for future installs." IDNO amara_keep_appdata
      RMDir /r "$APPDATA\AmaraSuite"
      amara_keep_appdata:
    ${EndIf}
  ${EndUnless}
!macroend
