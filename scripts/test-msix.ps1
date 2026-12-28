# Installs the Store package on a throwaway Windows machine (the CI runner) and tries it there.
# It trusts a certificate made on the spot, so do not run it on a PC you use.
# Usage: test-msix.ps1 -Package <Questline.msix> -WebsiteExe <azu-manager.exe> -OutDir <folder>
param(
  [Parameter(Mandatory)][string]$Package,
  [Parameter(Mandatory)][string]$WebsiteExe,
  [Parameter(Mandatory)][string]$OutDir
)
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'This is for the CI runner only.' }
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

# A signed copy; the package for the Store stays as it is.
$publisher = ([xml](Get-Content "$PSScriptRoot\..\msix\AppxManifest.xml" -Raw)).Package.Identity.Publisher
$cert = New-SelfSignedCertificate -Type Custom -Subject $publisher -KeyUsage DigitalSignature `
  -CertStoreLocation Cert:\CurrentUser\My `
  -TextExtension '2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}'
$cer = Join-Path $env:RUNNER_TEMP 'questline-test.cer'
Export-Certificate -Cert $cert -FilePath $cer | Out-Null
Import-Certificate -FilePath $cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null
$signed = Join-Path $env:RUNNER_TEMP 'questline-test.msix'
Copy-Item $Package $signed -Force
$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
  Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
& $signtool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint $signed
if ($LASTEXITCODE -ne 0) { throw 'signing the test copy failed' }

Add-AppxPackage $signed
$installed = Get-AppxPackage azulul.Questline
"Installed $($installed.PackageFullName)"
# Partner Center shows this name; Windows works it out from Name and Publisher.
if ($installed.PackageFamilyName -ne 'azulul.Questline_gfa5j5h3bh5hg') { throw 'The identity does not match Partner Center' }
$rules = @(Get-NetFirewallRule -PolicyStore ActiveStore | Where-Object {
    ($_ | Get-NetFirewallApplicationFilter).Program -like '*azulul.Questline*' })
$rules | Format-List DisplayName, Enabled, Direction, Action, Profile | Out-String
if ($rules.Count -lt 2) { throw 'The firewall rules for Wi-Fi sync are missing' }

# How test-msix.mjs talks to the two web views. The runner is an administrator, and WebView2 takes
# extra arguments for such programs only from this policy, not from the environment.
$policy = 'HKLM:\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
New-Item $policy -Force | Out-Null
$ports = @{ (Split-Path $WebsiteExe -Leaf) = 9301; 'Questline.exe' = 9302; "$($installed.PackageFamilyName)!Questline" = 9302 }
foreach ($name in $ports.Keys) {
  New-ItemProperty $policy -Name $name -Value "--remote-debugging-port=$($ports[$name])" -Force | Out-Null
}

node "$PSScriptRoot\test-msix.mjs" $WebsiteExe $installed.PackageFamilyName $OutDir
if ($LASTEXITCODE -ne 0) { throw 'The installed app did not pass' }

Get-Process Questline -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 2
Remove-AppxPackage $installed.PackageFullName
if (Test-Path "$env:LOCALAPPDATA\Packages\$($installed.PackageFamilyName)\LocalCache\Roaming\com.azublaze.questline") {
  throw 'Uninstalling left data behind'
}
if (-not (Test-Path "$env:APPDATA\com.azulul.azu\azu.sqlite")) { throw 'The website version lost its data' }
'Uninstalled; the website version kept its data'
