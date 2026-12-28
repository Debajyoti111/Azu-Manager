# Builds the Microsoft Store package (docs/MICROSOFT_STORE.md). It is not signed: the Store does that.
# Usage: make-msix.ps1 -Exe <built exe> -OutFile <Questline.msix>
param(
  [Parameter(Mandatory)][string]$Exe,
  [Parameter(Mandatory)][string]$OutFile
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

# The Store wants a first number above 0, keeps the last one for itself, and takes an update only
# with a higher version. All betas are 0.1.0, so the number that rises with each release is used.
$config = Get-Content "$root\apps\desktop-mobile\src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json
$release = [int]$config.bundle.android.versionCode
if ($release -lt 1) { throw 'No versionCode in tauri.conf.json' }
$version = "1.0.$release.0"

function Get-SdkTool([string]$name) {
  $tool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\$name" -ErrorAction SilentlyContinue |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
  if (-not $tool) { throw "$name not found; install the Windows SDK" }
  $tool.FullName
}
function Invoke-Tool([string]$path, [string[]]$arguments) {
  & $path @arguments
  if ($LASTEXITCODE -ne 0) { throw "$(Split-Path $path -Leaf) failed with $LASTEXITCODE" }
}

$work = Join-Path ([IO.Path]::GetTempPath()) "questline-msix-$([guid]::NewGuid().ToString('N'))"
$stage = "$work\stage"
try {
  New-Item -ItemType Directory -Path $stage | Out-Null
  Copy-Item $Exe "$stage\Questline.exe"
  Copy-Item "$root\msix\Assets" "$stage\Assets" -Recurse
  $xml = (Get-Content "$root\msix\AppxManifest.xml" -Raw).Replace('Version="{{VERSION}}"', "Version=`"$version`"")
  [IO.File]::WriteAllText("$stage\AppxManifest.xml", $xml, [Text.UTF8Encoding]::new($false))

  # The index of the icon sizes; without it Windows uses only the plain names.
  $makepri = Get-SdkTool 'makepri.exe'
  $priConfig = "$work\priconfig.xml"
  Invoke-Tool $makepri @('createconfig', '/cf', $priConfig, '/dq', 'en-US', '/o')
  # One file for all sizes, not one per scale.
  $pri = [xml](Get-Content $priConfig -Raw)
  $packaging = $pri.SelectSingleNode('//packaging')
  if ($packaging) { [void]$packaging.ParentNode.RemoveChild($packaging) }
  $pri.Save($priConfig)
  Invoke-Tool $makepri @('new', '/pr', $stage, '/cf', $priConfig, '/mn', "$stage\AppxManifest.xml", '/of', "$stage\resources.pri", '/o')

  New-Item -ItemType Directory -Path (Split-Path ([IO.Path]::GetFullPath($OutFile, $PWD.Path))) -Force | Out-Null
  Invoke-Tool (Get-SdkTool 'makeappx.exe') @('pack', '/o', '/d', $stage, '/p', $OutFile)
  "Packed version $version"
} finally {
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}
