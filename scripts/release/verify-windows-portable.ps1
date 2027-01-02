#requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$Archive,
    [Parameter(Mandatory)][string]$ReleaseDir
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# 直接从成品读取，独立对照发行目录和 Tauri 配置，不沿用打包脚本的收集结果。
$tauri = Join-Path $PSScriptRoot '../../src-tauri'
$config = Get-Content -LiteralPath (Join-Path $tauri 'tauri.conf.json') -Raw | ConvertFrom-Json
$prefix = "Privacy.Cockpit_$($config.version)_x64-portable/"
$expected = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
$expected.Add('privacy-cockpit.exe', (Join-Path $ReleaseDir 'privacy-cockpit.exe'))
$expected.Add('cockpit-cli-bundled.exe', (Join-Path $ReleaseDir 'cockpit-cli.exe'))
$loader = Join-Path $ReleaseDir 'WebView2Loader.dll'
if (Test-Path -LiteralPath $loader -PathType Leaf) { $expected.Add('WebView2Loader.dll', $loader) }
foreach ($resource in $config.bundle.resources.PSObject.Properties) {
    $expected.Add($resource.Value, (Join-Path $tauri $resource.Name))
}
$expected.Add('cockpit-portable', '')
$expected.Add('README.txt', '')

$zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $Archive).Path)
try {
    foreach ($entry in $zip.Entries) {
        if (!$entry.FullName.StartsWith($prefix, [StringComparison]::Ordinal)) {
            throw "Wrong version or root in ZIP: $($entry.FullName)"
        }
        $name = $entry.FullName.Substring($prefix.Length)
        if (!$expected.ContainsKey($name)) { throw "Unexpected or duplicate ZIP entry: $name" }
        $source = $expected[$name]
        $null = $expected.Remove($name)
        if ($name -ceq 'cockpit-portable') {
            if ($entry.Length -ne 0) { throw 'Invalid portable marker' }
        } elseif ($name -ceq 'README.txt') {
            if ($entry.Length -eq 0) { throw 'Empty portable README' }
        } else {
            $file = Get-Item -LiteralPath $source
            if ($entry.Length -ne $file.Length) { throw "Size mismatch: $name" }
            $stream = $entry.Open()
            try { $actual = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
            finally { $stream.Dispose() }
            if ($actual -ne (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash) {
                throw "Content mismatch: $name"
            }
        }
    }
    if ($expected.Count) { throw "Missing ZIP entries: $($expected.Keys -join ', ')" }
    Write-Host "Verified $($zip.Entries.Count) portable entries for $($config.version)"
} finally { $zip.Dispose() }
