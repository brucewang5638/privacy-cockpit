#requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$ReleaseDir,
    [Parameter(Mandatory)][string]$EvidenceRoot,
    [string]$CertificateThumbprint
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$seven = (Get-Command 7z.exe -CommandType Application -ErrorAction Stop).Source
$tauri = Join-Path $PSScriptRoot '../../src-tauri'
$config = Get-Content -LiteralPath (Join-Path $tauri 'tauri.conf.json') -Raw | ConvertFrom-Json
$base = "Privacy Cockpit_$($config.version)_x64"
$release = (Resolve-Path -LiteralPath $ReleaseDir).Path
$msi = Join-Path $release "bundle/msi/$($base)_en-US.msi"
$nsis = Join-Path $release "bundle/nsis/$base-setup.exe"

# MSI 的压缩文件用 File 表主键命名，读取真实包内映射，不能依赖构建时的临时文件名。
$installer = New-Object -ComObject WindowsInstaller.Installer
$db = $installer.OpenDatabase($msi, 0)
$view = $db.OpenView('SELECT File, FileName FROM File')
$view.Execute()
$ids = @{}
try {
    while ($record = $view.Fetch()) {
        $name = $record.StringData(2).Split('|')[-1]
        $ids.Add($name, $record.StringData(1))
    }
} finally { $view.Close() }

$expected = @{
    'privacy-cockpit.exe' = (Join-Path $release 'privacy-cockpit.exe')
    'cockpit-cli-bundled.exe' = (Join-Path $release 'cockpit-cli.exe')
}
foreach ($resource in $config.bundle.resources.PSObject.Properties) {
    $expected.Add($resource.Value, (Join-Path $tauri $resource.Name))
}

# 仅解压检查，不运行安装程序。每次在全新的临时子目录内操作。
$parent = (Resolve-Path -LiteralPath $EvidenceRoot).Path
$work = Join-Path $parent ('cockpit-installer-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -Path $work -ItemType Directory
Write-Host "Installer evidence: $work"
foreach ($file in @($msi, $nsis)) {
    $dir = Join-Path $work ([IO.Path]::GetExtension($file).TrimStart('.'))
    & $seven x -y "-o$dir" $file | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Cannot unpack $file" }
    foreach ($name in $expected.Keys) {
        $relative = if ($file -eq $msi) { $ids[[IO.Path]::GetFileName($name)] } else { $name }
        if (!$relative) { throw "Missing MSI file: $name" }
        $path = Join-Path $dir $relative
        # WiX 主程序在压缩包里只有内部编号。保留可识别的扩展名供签名检查和隔离复验。
        if ($file -eq $msi -and $name.EndsWith('.exe')) {
            $target = Join-Path $dir $name
            if ($target -ne $path) { Copy-Item -LiteralPath $path -Destination $target }
            $path = $target
        }
        $entry = Get-Item -LiteralPath $path
        if (!$entry.Length -or $entry.LinkType) { throw "Invalid installer file: $name" }
        if ($CertificateThumbprint -and $name.EndsWith('.exe')) {
            $signature = Get-AuthenticodeSignature -LiteralPath $path
            if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $CertificateThumbprint) {
                throw "Invalid packaged signer: $name"
            }
        }
        if ($name -eq 'privacy-cockpit.exe') {
            # Tauri 分别写入 MSI、NSIS 标记，主程序的文件摘要可以不同。
            if ($entry.VersionInfo.ProductVersion -ne $config.version) { throw "App version mismatch in $file" }
        } elseif ($name -ne 'cockpit-cli-bundled.exe' -or !$CertificateThumbprint) {
            $digest = (Get-FileHash -LiteralPath $expected[$name] -Algorithm SHA256).Hash
            if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $digest) {
                throw "Installer content mismatch: $name"
            }
        }
    }
    Write-Host "Verified $($expected.Count) files in $([IO.Path]::GetFileName($file))"
}
