param([Parameter(Mandatory)][string]$Publisher, [Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
[xml]$xml = Get-Content -Raw -LiteralPath "$PSScriptRoot\AppxManifest.xml"
$pkg = $xml.DocumentElement
$pkg.Identity.SetAttribute("Name","AmaraSuite.Explorer")
$pkg.Identity.SetAttribute("Publisher",$Publisher)
$version = (Get-Content -Raw "$PSScriptRoot\..\..\tauri.conf.json" | ConvertFrom-Json).version
$pkg.Identity.SetAttribute("Version","$version.0")
$uap = 'http://schemas.microsoft.com/appx/manifest/uap/windows10/10'
$pkg.SetAttribute('xmlns:uap10',$uap)
$pkg.SetAttribute('IgnorableNamespaces', $pkg.IgnorableNamespaces + ' uap10')
$allow = $xml.CreateElement('uap10','AllowExternalContent',$uap)
$allow.InnerText = "true"
[void]$pkg.Properties.AppendChild($allow)
$app = $pkg.Applications.Application
$app.RemoveAttribute('EntryPoint')
foreach ($pair in @{RuntimeBehavior='win32App'; TrustLevel='mediumIL'}.GetEnumerator()) {
    $attr = $xml.CreateAttribute('uap10',$pair.Key,$uap)
    $attr.Value = $pair.Value
    [void]$app.Attributes.Append($attr)
}
$cap = $pkg.Capabilities.FirstChild.CloneNode($true)
$cap.SetAttribute('Name','unvirtualizedResources')
[void]$pkg.Capabilities.AppendChild($cap)
$xml.Save($Destination)
