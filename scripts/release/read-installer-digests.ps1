#requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$Package,
    [Parameter(Mandatory)][string]$Destination
)
$ErrorActionPreference = 'Stop'
$seven = (Get-Command 7z.exe -CommandType Application -ErrorAction Stop).Source
# Tauri 在不同安装格式的主程序中嵌入不同标记。只和同批、同格式安装件中的原始文件比较。
$names = @('privacy-cockpit.exe', 'cockpit-cli-bundled.exe')
$ids = @{}
if ([IO.Path]::GetExtension($Package) -eq '.msi') {
    $installer = New-Object -ComObject WindowsInstaller.Installer
    $db = $installer.OpenDatabase($Package, 0)
    $view = $db.OpenView('SELECT File, FileName FROM File')
    $null = $view.Execute()
    try {
        while ($record = $view.Fetch()) {
            $name = $record.StringData(2).Split('|')[-1]
            if ($name -in $names) { $ids.Add($name, $record.StringData(1)) }
        }
    } finally { $null = $view.Close() }
} else {
    foreach ($name in $names) { $ids[$name] = $name }
}
$null = New-Item -ItemType Directory -Path $Destination
& $seven x -y "-o$Destination" $Package | Out-Null
if ($LASTEXITCODE) { throw 'Cannot extract package' }
if ([IO.Path]::GetExtension($Package) -eq '.zip') {
    # 便携包顶层必须是与包名一致的版本目录，禁止递归查找并误选其他文件。
    $Destination = Join-Path $Destination ([IO.Path]::GetFileNameWithoutExtension($Package))
}
$result = @{}
foreach ($name in $names) {
    $id = $ids[$name]
    if (!$id -or [IO.Path]::GetFileName($id) -ne $id) { throw "Invalid file mapping for $name" }
    $file = Get-Item -LiteralPath (Join-Path $Destination $id)
    if (!$file.Length -or $file.LinkType) { throw "Invalid entry $name" }
    $result[$name] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
}
return $result
