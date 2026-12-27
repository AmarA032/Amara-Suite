# Default is a local-only preview. The Setup branch requires a trusted signing certificate.
param([string]$SetupCertificate, [switch]$ExtensionOnly)
$ErrorActionPreference = 'Stop'
if ($PSBoundParameters.ContainsKey('SetupCertificate') -and [string]::IsNullOrWhiteSpace($SetupCertificate)) {
    throw 'An explicit certificate thumbprint is required for Setup'
}
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$vswhere = "\Microsoft Visual Studio\Installer\vswhere.exe"
$vswhere = [Environment]::GetFolderPath('ProgramFilesX86') + $vswhere
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'Visual Studio C++ tools are required' }
Import-Module "$vs\Common7\Tools\Microsoft.VisualStudio.DevShell.dll"
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64' | Out-Null
$stage = Join-Path "$root\target" ("explorer-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $stage | Out-Null
Push-Location "$root\target"
try {
    & cl.exe /nologo /std:c++17 /utf-8 /EHsc /O2 /MT /LD "$PSScriptRoot\command.cpp" /link /OUT:"$stage\AmaraExplorer.dll" /DEF:"$PSScriptRoot\command.def" /IMPLIB:AmaraExplorer.lib ole32.lib shlwapi.lib uuid.lib
    if ($LASTEXITCODE) { throw 'Explorer extension compilation failed' }
    if ($ExtensionOnly) { return }
    if ($SetupCertificate) {
        $cert = Get-Item -LiteralPath "Cert:\CurrentUser\My\$SetupCertificate"
        if (!$cert.HasPrivateKey -or $cert.NotAfter -lt (Get-Date)) { throw 'Signing certificate unavailable' }
        $manifest = Join-Path $stage "AppxManifest.xml"
        & "$PSScriptRoot\identity.ps1" -Publisher $cert.Subject -Destination $manifest
        & winapp.exe pack $manifest --output "$stage\AmaraExplorer.msix"
        if ($LASTEXITCODE) { throw 'Sparse package build failed' }
        $exe = "$root\target\release\amara-suite.exe"
        & winapp.exe embed-identity $exe --manifest $manifest
        if ($LASTEXITCODE) { throw 'Identity embedding failed' }
        foreach ($file in @("$stage\AmaraExplorer.msix","$stage\AmaraExplorer.dll",$exe)) {
            & signtool.exe sign /sha1 $cert.Thumbprint /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 $file
            if ($LASTEXITCODE) { throw "Failed to sign $file" }
            & signtool.exe verify /pa $file
            if ($LASTEXITCODE) { throw "Failed to verify $file" }
        }
        # Generate a private copy of the hooks for this signed bundle only.
        $hooks = Join-Path $stage 'signed-hooks.nsh'
        $define = '!define AMARA_EXPLORER "' + $stage + '"'
        $source = Get-Content -Raw -LiteralPath "$root\windows\hooks.nsh"
        Set-Content -Encoding utf8 -LiteralPath $hooks -Value ($define + [Environment]::NewLine + $source)
        Copy-Item -LiteralPath "$root\icons\128x128.png" -Destination "$stage\Logo.png"
        Copy-Item -LiteralPath "$root\icons\32x32.png" -Destination "$stage\Small.png"
        $config = Join-Path $stage 'explorer.conf.json'
        @{bundle=@{windows=@{nsis=@{installerHooks=$hooks}}}} | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 -LiteralPath $config
        Push-Location (Split-Path $root)
        try {
            & npx tauri bundle --bundles nsis --config $config --no-binary-patching
            if ($LASTEXITCODE) { throw 'NSIS bundling failed' }
            $installer = Get-ChildItem "$root\target\release\bundle\nsis" -Filter '*-setup.exe' |
                Sort-Object LastWriteTime -Descending | Select-Object -First 1
            if (!$installer) { throw 'Setup not found' }
            & signtool.exe sign /sha1 $cert.Thumbprint /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 $installer.FullName
            if ($LASTEXITCODE) { throw 'Setup signature failed' }
        } finally { Pop-Location }
        return
    }
    Copy-Item -LiteralPath "$PSScriptRoot\AppxManifest.xml" -Destination $stage
    Copy-Item -LiteralPath "$root\icons\128x128.png" -Destination "$stage\Logo.png"
    Copy-Item -LiteralPath "$root\icons\32x32.png" -Destination "$stage\Small.png"
    Copy-Item -LiteralPath "$root\target\release\amara-suite.exe" -Destination $stage
    & MakeAppx.exe pack /d $stage /p "$root\target\release\AmaraSuite-Explorer-Preview.msix" /o
    if ($LASTEXITCODE) { throw 'MSIX packaging failed' }
} finally { Pop-Location }
