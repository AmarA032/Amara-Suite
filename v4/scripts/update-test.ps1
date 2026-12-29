# Presses the update button of the installed Amara Suite and checks what comes of it. For GitHub's Windows machines.
#   update-test.ps1 -Release <file with the release info, or nothing for the real address> -Version <what should be installed afterwards>
param([string]$Release = '', [Parameter(Mandatory)] [string]$Version)
$ErrorActionPreference = 'Stop'
trap { Write-Host "::error::$($_.Exception.Message)"; exit 1 }

# The runner is an administrator, and WebView2 then only accepts a debugging port from this policy.
$policy = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
New-Item $policy -Force | Out-Null
New-ItemProperty $policy -Name 'amara-suite.exe' -Value '--remote-debugging-port=9333' -Force | Out-Null

$exe = Join-Path $env:LOCALAPPDATA 'Amara Suite/amara-suite.exe'
$marker = Join-Path $env:LOCALAPPDATA 'Amara Suite/.amara_install'
$data = Join-Path $env:APPDATA 'AmaraSuite'
$settings = Join-Path $data 'settings_v4.json'
Get-Process amara-suite -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 3
New-Item -ItemType Directory -Force $data | Out-Null
'{"update_checked":0,"auto_update":true,"language":"tr","special_theme":"moon"}' | Set-Content $settings -Encoding utf8NoBOM

Write-Host "Installed: $((Get-Item $exe).VersionInfo.ProductVersion), wanted: $Version"
# The two can have the same number, so the installer has to write this file anew.
'before the update' | Set-Content $marker
$address = if ($Release) { ([Uri]$Release).AbsoluteUri } else { '' }
node --experimental-websocket (Join-Path $PSScriptRoot 'update-click.mjs') $exe $address install
if ($LASTEXITCODE) { throw 'The update button did not do what it should' }

$end = (Get-Date).AddSeconds(120)
do {
  Start-Sleep 2
  $now = "$(Get-Content $marker -ErrorAction SilentlyContinue)".Trim()
  $open = Get-Process amara-suite -ErrorAction SilentlyContinue
} until (($now -eq $Version -and $open) -or (Get-Date) -gt $end)
if ($now -ne $Version) { throw "The update was not installed, the version file says: $now" }
if (-not $open) { throw 'The app did not come back after the update' }
$file = (Get-Item $exe).VersionInfo.ProductVersion
if ($file -ne $Version) { throw "The app itself is still $file" }
Start-Sleep 5
$kept = Get-Content $settings -Raw | ConvertFrom-Json
if ($kept.language -ne 'tr' -or $kept.special_theme -ne 'moon') { throw 'The update lost the settings' }
$left = Get-ChildItem (Join-Path $data 'temp/update') -ErrorAction SilentlyContinue
if ($left) { throw "The update left files behind: $($left.Name)" }
Get-Process amara-suite -ErrorAction SilentlyContinue | Stop-Process -Force
Write-Host "Version $Version was installed by the button, opened again, and the settings are still there"
