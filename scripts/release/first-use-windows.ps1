#requires -Version 7.0
param([Parameter(Mandatory)][int]$AppPid, [Parameter(Mandatory)][string]$ProfileRoot, [switch]$Quit)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -ne 'brucewang5638/privacy-cockpit' -or !$IsWindows) { throw 'Hosted Windows required' }
$root = (Resolve-Path -LiteralPath $ProfileRoot).Path
$process = Get-Process -Id $AppPid
if ((Split-Path -Parent $root) -ne (Resolve-Path -LiteralPath $env:RUNNER_TEMP).Path -or
    !$process.Path.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected process' }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
$window = [System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
$descendants = [System.Windows.Automation.TreeScope]::Descendants
$all = [System.Windows.Automation.Condition]::TrueCondition
$buttons = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
# 查找范围固定为本次启动的主窗口，只输出预先定义的操作名和计数。
function Find-Action([string]$Label, [bool]$AnyType = $false, $Container = $window, [bool]$Focusable = $false) {
    $condition = if ($AnyType) { $all } else { $buttons }
    $stop = [datetime]::UtcNow.AddSeconds(12)
    do {
        $items = $Container.FindAll($descendants, $condition)
        foreach ($item in $items) {
            try {
                if ($Focusable -and !$item.Current.IsKeyboardFocusable) { continue }
                if ($item.Current.Name.Trim().StartsWith($Label) -and $item.Current.IsEnabled) { return $item }
            } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
        }
        Start-Sleep -Milliseconds 200
    } while ([datetime]::UtcNow -lt $stop)
    throw "Missing UI action $Label, candidates $($items.Count)"
}
function Invoke-Action([string]$Label, $Container = $window) {
    $item = Find-Action $Label $false $Container
    $item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Start-Sleep -Milliseconds 400
}
function Wait-Preference([string]$File, [string]$Key, [bool]$Expected) {
    $stop = [datetime]::UtcNow.AddSeconds(8)
    do {
        if (Test-Path -LiteralPath $File) {
            $value = (Get-Content -LiteralPath $File -Raw | ConvertFrom-Json).$Key
            if ($value -is [bool] -and $value -eq $Expected) { return }
        }
        Start-Sleep -Milliseconds 200
    } while ([datetime]::UtcNow -lt $stop)
    throw "Preference mismatch $Key"
}
function Wait-ActionFocus([string]$Label, [switch]$Request, [switch]$AnyType) {
    # WebView2 首次加载可能重建控件。每轮从本次主窗口重取，确认实际焦点后才发送按键。
    # 收起面板时只观察，不能通过脚本强制聚焦来掩盖应用没有归还焦点的问题。
    $stop = [datetime]::UtcNow.AddSeconds(8)
    $attempts = 0
    do {
        $attempts++
        try {
            $item = Find-Action $Label $AnyType.IsPresent $window $true
            if ($Request -and !$item.Current.HasKeyboardFocus) {
                if ($attempts -eq 4) { $window.SetFocus() }
                $item.SetFocus()
            }
            Start-Sleep -Milliseconds 200
            if ($item.Current.HasKeyboardFocus) {
                Write-Host "PASS keyboard focus, request $($Request.IsPresent), attempts $attempts"
                return
            }
        } catch [System.Windows.Automation.ElementNotAvailableException] {
            Start-Sleep -Milliseconds 100
        }
    } while ([datetime]::UtcNow -lt $stop)
    throw "Missing keyboard focus $Label after $attempts attempts"
}
function Set-Preference([string]$Label, [string]$File, [string]$Key, [bool]$Expected) {
    # 开关旁的静态说明也可能同名。只对可聚焦控件操作，并从磁盘确认结果。
    $item = Find-Action $Label $true $window $true
    $pattern = $null
    if ($item.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
        if (($pattern.Current.ToggleState -eq 'On') -eq $Expected) { throw "Unexpected initial state $Label" }
        $pattern.Toggle()
    } else {
        Wait-ActionFocus $Label -Request -AnyType
        [System.Windows.Forms.SendKeys]::SendWait(' ')
    }
    Wait-Preference $File $Key $Expected
    Start-Sleep -Milliseconds 450
}

if ($Quit) {
    # 首次退出保留产品默认询问。只确认本次退出，不替用户记住选择。
    if (!$process.CloseMainWindow()) { throw 'Could not request a normal window close' }
    $stop = [datetime]::UtcNow.AddSeconds(15)
    do {
        foreach ($item in $window.FindAll($descendants, $buttons)) {
            if ($item.Current.Name -match '^(退出应用|Quit Application)') {
                $item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                Write-Host 'PASS default close confirmation and quit action'
                exit 0
            }
        }
        Start-Sleep -Milliseconds 250
    } while ([datetime]::UtcNow -lt $stop)
    throw 'Missing first-run quit confirmation'
}

$consent = Join-Path $root 'vault/privacy_consent.json'
# 更新设置与统计授权同在隐私目录，插件发现文件才在账号数据目录。
$update = Join-Path $root 'vault/update_settings.json'
$null = Find-Action '检查要发给 AI 的文字'
$null = Find-Action '检查项目'
$null = Find-Action '添加账号'
Write-Host 'PASS three first-use actions'
Wait-ActionFocus '检查要发给 AI 的文字' -Request
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
Invoke-Action '试用示例'
$null = Find-Action '删掉第 4 行'
Invoke-Action '删掉第 3 行'
Invoke-Action '删掉第 3 行'
$null = Find-Action '暂未发现常见密码或密钥特征' $true
Invoke-Action '收起粘贴检查'
Wait-ActionFocus '检查要发给 AI 的文字'
if ((Test-Path -LiteralPath $consent) -and (Get-Content -LiteralPath $consent -Raw | ConvertFrom-Json).basicUsageStatsEnabled) {
    throw 'Sample must not enable analytics'
}
Write-Host 'PASS keyboard, line removal, focus and sample without consent'
Invoke-Action '设置'
Set-Preference '自动检查更新' $update 'auto_check' $false
Set-Preference '后台默认自动下载更新' $update 'auto_install' $false
Write-Host 'PASS update defaults on, explicit disable saved'
Set-Preference '允许松松在本地统计与分析' $consent 'basicUsageStatsEnabled' $true
Set-Preference '允许松松在本地统计与分析' $consent 'basicUsageStatsEnabled' $false
Wait-Preference $consent 'localSemanticEnabled' $false
Write-Host 'PASS local analytics granted then revoked'
Invoke-Action '工作台'
Invoke-Action '添加账号'
$null = Find-Action '添加账号 ·' $true
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 550
if ($window.FindAll($descendants, $all) | Where-Object { $_.Current.Name.StartsWith('添加账号 ·') }) {
    throw 'Add dialog did not close'
}
Invoke-Action '工作台'
$null = Find-Action '检查项目'
Write-Host 'PASS cancel account setup and return to dashboard'
