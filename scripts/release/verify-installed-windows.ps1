#requires -Version 7.0
param([Parameter(Mandatory)][ValidateSet('msi', 'nsis')][string]$Kind)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# 演练必须在独占的托管机上运行，严禁使用开发者现有安装目录。
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -ne 'brucewang5638/privacy-cockpit' -or !$IsWindows) { throw 'Hosted Windows required' }
$root = (Resolve-Path -LiteralPath $env:PAIR_DIR).Path
if ((Split-Path -Parent $root) -ne (Resolve-Path -LiteralPath $env:RUNNER_TEMP).Path) { throw 'Unexpected root' }
$pair = Get-Content -LiteralPath (Join-Path $root 'pair.json') -Raw | ConvertFrom-Json
$base = if ($Kind -eq 'msi') { $env:ProgramFiles } else { $env:LOCALAPPDATA }
$install = Join-Path $base 'Privacy Cockpit'
$exe = Join-Path $install 'privacy-cockpit.exe'
$cli = Join-Path $install 'cockpit-cli-bundled.exe'
$uninstaller = Join-Path $install 'uninstall.exe'
if (Test-Path -LiteralPath $install) { throw 'Installation directory must not already exist' }
$data = Join-Path $env:USERPROFILE '.privacy_cockpit'
$null = New-Item -Path $data -ItemType Directory
$marker = Join-Path $data 'acceptance-fixture.txt'
Set-Content -LiteralPath $marker -Value 'isolated-data' -NoNewline

function Assert-FixtureRetained {
    if ((Get-Content -LiteralPath $marker -Raw) -cne 'isolated-data') { throw 'Fixture changed' }
}
function Invoke-Setup([string]$Program, [string[]]$Arguments) {
    $result = Start-Process -FilePath $Program -ArgumentList $Arguments -WindowStyle Hidden -PassThru -Wait
    if ($result.ExitCode -ne 0) { throw "Installer failed with code $($result.ExitCode)" }
    Assert-FixtureRetained
}
function Get-SetupPackage([string]$Label) {
    $suffix = if ($Kind -eq 'msi') { '_x64_en-US.msi' } else { '_x64-setup.exe' }
    return Join-Path $root "$Label/Privacy.Cockpit_$($pair.$Label.version)$suffix"
}
function Install-TestBuild([string]$Label, [bool]$Updating) {
    $package = Get-SetupPackage $Label
    if ($Kind -eq 'msi') {
        Invoke-Setup 'msiexec.exe' @('/i', ('"' + $package + '"'), '/qn', '/norestart')
    } elseif ($Updating) {
        Invoke-Setup $package @('/S', '/UPDATE')
    } else {
        Invoke-Setup $package @('/S')
    }
}
function Uninstall-TestBuild([string]$Label) {
    if ($Kind -eq 'msi') {
        Invoke-Setup 'msiexec.exe' @('/x', ('"' + (Get-SetupPackage $Label) + '"'), '/qn', '/norestart')
    } else {
        Invoke-Setup $uninstaller @('/S')
    }
    foreach ($file in @($exe, $cli, $uninstaller)) {
        if (Test-Path -LiteralPath $file) { throw "Uninstall left $file" }
    }
    Write-Host "PASS $Kind uninstall $Label retained data"
}

# 同版本重装不能只比版本号。分别和同批便携包里的主程序和 CLI 逐字节比对。
$expected = @{}
foreach ($label in 'previous', 'current') {
    $dir = Join-Path $root "$label-portable"
    Expand-Archive -LiteralPath (Join-Path $root "$label/Privacy.Cockpit_$($pair.$label.version)_x64-portable.zip") -DestinationPath $dir
    $expected[$label] = @{}
    foreach ($name in 'privacy-cockpit.exe', 'cockpit-cli-bundled.exe') {
        $matchesInArchive = @(Get-ChildItem -LiteralPath $dir -File -Filter $name -Recurse)
        if ($matchesInArchive.Count -ne 1) { throw "Missing or ambiguous $name" }
        $expected[$label][$name] = (Get-FileHash -LiteralPath $matchesInArchive[0].FullName).Hash
    }
}
if ($expected.previous['privacy-cockpit.exe'] -eq $expected.current['privacy-cockpit.exe']) { throw 'Duplicate binaries' }
function Assert-InstalledBuild([string]$Label, [string]$Phase) {
    foreach ($name in $expected[$Label].Keys) {
        if ((Get-FileHash -LiteralPath (Join-Path $install $name)).Hash -ne $expected[$Label][$name]) {
            throw "Wrong installed binary $name in $Phase"
        }
    }
    & "$PSScriptRoot/verify-embedded-frontend.ps1" -Executable $exe -ExpectedSha256 $expected[$Label]['privacy-cockpit.exe'] -EvidenceRoot $root
    Assert-FixtureRetained
    Write-Host "PASS $Kind $Phase installed executable, CLI, WebView2 and data retained"
}
Install-TestBuild 'previous' $false
Assert-InstalledBuild 'previous' 'first-install'
Install-TestBuild 'current' $true
Assert-InstalledBuild 'current' 'replacement'
Uninstall-TestBuild 'current'
Install-TestBuild 'current' $false
Assert-InstalledBuild 'current' 'reinstall'
Uninstall-TestBuild 'current'
Install-TestBuild 'previous' $false
Assert-InstalledBuild 'previous' 'rollback'
Uninstall-TestBuild 'previous'
