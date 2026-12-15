# Builds an unsigned Questline.msix for Microsoft Store upload (the Store signs it).
# Usage: make-msix.ps1 -Exe <built exe> -Version <0.1.0-beta.1> -OutFile <Questline.msix>
# Env: MSIX_IDENTITY_NAME, MSIX_PUBLISHER, MSIX_PUBLISHER_DISPLAY_NAME (from Partner Center).
param(
  [Parameter(Mandatory)][string]$Exe,
  [Parameter(Mandatory)][string]$Version,
  [Parameter(Mandatory)][string]$OutFile
)
$ErrorActionPreference = 'Stop'

foreach ($n in 'MSIX_IDENTITY_NAME', 'MSIX_PUBLISHER', 'MSIX_PUBLISHER_DISPLAY_NAME') {
  if (-not [Environment]::GetEnvironmentVariable($n)) { throw "$n is not set" }
}
# MSIX versions are four numbers; the Store reserves the last one for itself, so it stays 0.
if ($Version -notmatch '^(\d+)\.(\d+)\.(\d+)') { throw "Bad version: $Version" }
$msixVersion = "$($Matches[1]).$($Matches[2]).$($Matches[3]).0"

$root = Split-Path $PSScriptRoot -Parent
$stage = Join-Path ([IO.Path]::GetTempPath()) "questline-msix-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path "$stage\Assets" | Out-Null
Copy-Item $Exe "$stage\Questline.exe"
foreach ($a in 'StoreLogo.png', 'Square150x150Logo.png', 'Square44x44Logo.png') {
  Copy-Item "$root\apps\desktop-mobile\src-tauri\icons\$a" "$stage\Assets\$a"
}

$xml = Get-Content "$root\msix\AppxManifest.xml" -Raw
$map = @{
  IDENTITY_NAME             = $env:MSIX_IDENTITY_NAME
  PUBLISHER                 = $env:MSIX_PUBLISHER
  PUBLISHER_DISPLAY_NAME    = $env:MSIX_PUBLISHER_DISPLAY_NAME
  VERSION                   = $msixVersion
}
foreach ($k in $map.Keys) {
  $xml = $xml.Replace("{{$k}}", [Security.SecurityElement]::Escape($map[$k]))
}
if ($xml -match '\{\{') { throw 'Unfilled token in AppxManifest.xml' }
[IO.File]::WriteAllText("$stage\AppxManifest.xml", $xml, [Text.UTF8Encoding]::new($false))

$tool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makeappx.exe" -ErrorAction SilentlyContinue |
  Sort-Object FullName -Descending | Select-Object -First 1
if (-not $tool) { throw 'makeappx.exe not found; install the Windows 10/11 SDK' }

& $tool.FullName pack /o /d $stage /p $OutFile
if ($LASTEXITCODE -ne 0) { throw "makeappx failed with $LASTEXITCODE" }
Remove-Item $stage -Recurse -Force
