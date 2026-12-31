# ============================================================
#  Tavo Maker - One-Click Installer
#  Fully automated: Node.js + npm deps + Electron + shortcut
# ============================================================
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# ===== Configuration =====
$script:AppVersion     = '1.0.3'
$script:NodeVersion    = '22.15.0'
$script:NodeMirror     = 'https://npmmirror.com/mirrors/node'
$script:NpmMirror      = 'https://registry.npmmirror.com'
$script:ElectronMirror = 'https://npmmirror.com/mirrors/electron/'

$script:projDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$script:desktop = [Environment]::GetFolderPath('Desktop')
$script:arch    = if ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' }
if ($env:PROCESSOR_ARCHITECTURE -match 'ARM') { $script:arch = 'arm64' }
$script:versionFile = Join-Path $script:projDir '.installed-version'

# ===== Detection =====
function Get-NodeInfo {
    $nodeExe = $null
    try { $nodeExe = (Get-Command node -ErrorAction Stop).Source } catch {
        foreach ($p in @(
            (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
            (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
            (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
        )) { if ($p -and (Test-Path $p)) { $nodeExe = $p; break } }
    }
    if ($nodeExe) {
        try { $v = (& $nodeExe --version 2>&1).Trim() } catch { $v = '?' }
        return @{ Found = $true; Version = $v; Path = $nodeExe }
    }
    return @{ Found = $false; Version = ''; Path = '' }
}

function Test-NpmDeps  { Test-Path (Join-Path $script:projDir 'node_modules') }
function Test-Lnk      { Test-Path (Join-Path $script:desktop 'Tavo Maker.lnk') }

function Test-NeedsNpmUpdate {
    if (-not (Test-NpmDeps)) { return $true }
    $pkg = Join-Path $script:projDir 'package.json'
    if (-not (Test-Path $pkg)) { return $false }
    $pkgHash = (Get-FileHash $pkg -Algorithm MD5).Hash
    if (Test-Path $script:versionFile) {
        $saved = (Get-Content $script:versionFile -ErrorAction SilentlyContinue)
        if ($saved -eq $pkgHash) { return $false }
    }
    return $true
}

function Update-EnvPath {
    $m = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $u = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$m;$u"
}

function Find-InPath([string]$name) {
    try { return (Get-Command $name -ErrorAction Stop).Source } catch { return $null }
}

# ================================================================
#  STEP 1: Install Node.js
# ================================================================
function Install-NodeJS {
    $msiFile = "node-v$($script:NodeVersion)-$($script:arch).msi"
    $msiUrl  = "$script:NodeMirror/v$($script:NodeVersion)/$msiFile"
    $msiPath = Join-Path $env:TEMP $msiFile

    $script:log.AppendText("  正在从国内镜像下载 Node.js v$($script:NodeVersion) ($($script:arch))...$([Environment]::NewLine)")
    $script:log.AppendText("  镜像源: npmmirror.com$([Environment]::NewLine)")
    $script:form.Update()

    try {
        Invoke-WebRequest -Uri $msiUrl -OutFile $msiPath -UseBasicParsing
    } catch {
        return "Node.js 下载失败，请检查网络连接。($($_.Exception.Message))"
    }
    if (-not (Test-Path $msiPath)) {
        return "下载文件丢失: $msiPath"
    }
    $script:log.AppendText("  下载完成。$([Environment]::NewLine)")

    $script:log.AppendText("  正在安装 Node.js（如弹出权限确认窗口请点击 [是]）...$([Environment]::NewLine)")
    $script:form.Update()

    $installOk = $false
    try {
        $proc = Start-Process msiexec.exe `
            -ArgumentList "/i `"$msiPath`" /passive /norestart ADDLOCAL=ALL" `
            -Verb RunAs -Wait -PassThru -ErrorAction Stop
        $installOk = ($proc.ExitCode -eq 0 -or $proc.ExitCode -eq 1641 -or $proc.ExitCode -eq 3010)
    } catch {
        if ($_.Exception.Message -match 'cancel|denied|abort') {
            return "用户拒绝了管理员权限，安装已取消。"
        }
        return "安装失败: $($_.Exception.Message)"
    } finally {
        Remove-Item $msiPath -Force -ErrorAction SilentlyContinue
    }

    if (-not $installOk) {
        return "Node.js 安装程序返回了异常退出码。"
    }

    # ===== Refresh PATH and verify =====
    $script:log.AppendText("  正在刷新环境变量 PATH...$([Environment]::NewLine)")

    # Broadcast WM_SETTINGCHANGE to notify explorer.exe and all top-level windows
    # This is the same mechanism the MSI installer uses, but we send it explicitly
    # to ensure the desktop shell picks up the new PATH immediately.
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class NativeMethods {
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    public static extern IntPtr SendMessageTimeout(
        IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam,
        uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
}
"@ -ErrorAction SilentlyContinue
    try {
        $HWND_BROADCAST = [IntPtr]0xffff
        $WM_SETTINGCHANGE = 0x001A
        $result = [UIntPtr]::Zero
        [NativeMethods]::SendMessageTimeout($HWND_BROADCAST, $WM_SETTINGCHANGE, [UIntPtr]::Zero, "Environment", 2, 5000, [ref]$result) | Out-Null
        $script:log.AppendText("  已通知系统刷新环境变量。$([Environment]::NewLine)")
    } catch {
        $script:log.AppendText("  (环境变量广播跳过: $($_.Exception.Message))$([Environment]::NewLine)")
    }

    $verified = $false
    for ($i = 0; $i -lt 5; $i++) {
        Start-Sleep -Seconds 1
        Update-EnvPath

        if ($env:Path -match 'nodejs') {
            $node = Get-NodeInfo
            if ($node.Found) {
                $script:log.AppendText("  PATH 已更新，检测到 Node.js $($node.Version)。$([Environment]::NewLine)")
                $verified = $true
                break
            }
        }
    }

    if (-not $verified) {
        $defaultPath = Join-Path $env:ProgramFiles 'nodejs'
        if (Test-Path (Join-Path $defaultPath 'node.exe')) {
            if ($env:Path -notmatch 'nodejs') {
                $env:Path = "$env:Path;$defaultPath"
                $script:log.AppendText("  已手动将 Node.js 添加到 PATH。$([Environment]::NewLine)")
            }
            $verified = $true
        }
    }

    if (-not $verified) {
        return "Node.js 已安装但无法检测到，请重启安装向导重试。"
    }

    # Verify npm
    $npmCmd = Find-InPath 'npm.cmd'
    if (-not $npmCmd) { $npmCmd = Find-InPath 'npm' }
    if ($npmCmd) {
        try {
            $npmVer = (& $npmCmd --version 2>&1).Trim()
            $script:log.AppendText("  npm 版本: $npmVer$([Environment]::NewLine)")
        } catch {
            $script:log.AppendText("  警告: npm 已找到但版本检测失败。$([Environment]::NewLine)")
        }
    } else {
        return "安装后未找到 npm 命令，PATH 环境变量可能未正确设置。"
    }

    return $null
}

# ================================================================
#  STEP 2: npm install (Chinese mirrors)
# ================================================================
function Install-NpmDeps {
    $npmCmd = Find-InPath 'npm.cmd'
    if (-not $npmCmd) { $npmCmd = Find-InPath 'npm' }
    if (-not $npmCmd) {
        return "未找到 npm，请确认 Node.js 已正确安装。"
    }

    $script:log.AppendText("  npm 路径: $npmCmd$([Environment]::NewLine)")
    $script:log.AppendText("  npm 镜像: $script:NpmMirror$([Environment]::NewLine)")
    $script:log.AppendText("  Electron 镜像: $script:ElectronMirror$([Environment]::NewLine)")
    $script:log.AppendText("  (安装过程约 1-3 分钟，请耐心等待...)$([Environment]::NewLine)")
    $script:form.Update()

    $script:progressBar.Style = 'Marquee'
    $script:progressBar.MarqueeAnimationSpeed = 30
    $script:form.Update()

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName               = $npmCmd
    $psi.Arguments              = "install --registry=$script:NpmMirror"
    $psi.WorkingDirectory       = $script:projDir
    $psi.UseShellExecute        = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError  = $true
    $psi.CreateNoWindow         = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.EnvironmentVariables['ELECTRON_MIRROR'] = $script:ElectronMirror

    try {
        $proc = [System.Diagnostics.Process]::Start($psi)
    } catch {
        return "启动 npm 失败: $($_.Exception.Message)"
    }

    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    $stdoutTask.Wait(); $stderrTask.Wait()

    $out = $stdoutTask.Result
    $err = $stderrTask.Result
    if ($out) { $script:log.AppendText($out) }
    if ($err) { $script:log.AppendText($err) }

    $proc.WaitForExit()
    $script:progressBar.Style = 'Continuous'

    if ($proc.ExitCode -eq 0) {
        $script:log.AppendText("  依赖安装成功。$([Environment]::NewLine)")
        return $null
    }
    return "npm install 失败 (退出码 $($proc.ExitCode))，请查看上方日志。"
}

# ================================================================
#  STEP 3: Desktop shortcut
# ================================================================
function New-DesktopShortcut {
    $lnkPath = Join-Path $script:desktop 'Tavo Maker.lnk'
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut($lnkPath)
    $sc.TargetPath      = 'wscript.exe'
    $sc.Arguments       = "`"$($script:projDir)\launch.vbs`""
    $sc.WorkingDirectory = $script:projDir
    $ico = Join-Path $script:projDir 'assets\icon.ico'
    if (Test-Path $ico) { $sc.IconLocation = "$ico,0" }
    $sc.Description = 'Tavo Maker'
    $sc.Save()
    $script:log.AppendText("  已创建桌面快捷方式。$([Environment]::NewLine)")
}

function Remove-DesktopShortcut {
    $lnkPath = Join-Path $script:desktop 'Tavo Maker.lnk'
    if (Test-Path $lnkPath) { Remove-Item $lnkPath -Force }
}

# ================================================================
#  UI Helpers
# ================================================================
function New-Btn {
    param([string]$Text, [int]$X, [int]$Y, [int]$W, [int]$H, [int]$Bg = 50, [int]$Fg = 255)
    $b = New-Object System.Windows.Forms.Button
    $b.Text = $Text; $b.Size = New-Object System.Drawing.Size($W, $H)
    $b.Location = New-Object System.Drawing.Point($X, $Y)
    $b.FlatStyle = 'Flat'
    $b.FlatAppearance.BorderColor = [System.Drawing.Color]::FromArgb(80, 80, 80)
    $b.BackColor = [System.Drawing.Color]::FromArgb($Bg, $Bg, $Bg)
    $b.ForeColor = [System.Drawing.Color]::FromArgb($Fg, $Fg, $Fg)
    $b.Cursor = 'Hand'
    $b.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
    return $b
}

function New-Lbl {
    param([string]$Text, [int]$X, [int]$Y, [int]$Size = 10,
          [int]$R = 255, [int]$G = 255, [int]$B = 255,
          [string]$FontFamily = 'Microsoft YaHei UI', [int]$Style = 0)
    $l = New-Object System.Windows.Forms.Label
    $l.Text = $Text; $l.Location = New-Object System.Drawing.Point($X, $Y)
    $l.AutoSize = $true
    $l.ForeColor = [System.Drawing.Color]::FromArgb($R, $G, $B)
    $l.Font = New-Object System.Drawing.Font($FontFamily, $Size, [System.Drawing.FontStyle]$Style)
    return $l
}

function Show-Msg([string]$Text, [string]$Title = 'Tavo Maker') {
    [System.Windows.Forms.MessageBox]::Show($Text, $Title, 'OK', 'Information')
}

# ================================================================
#  Build Form
# ================================================================
$form = New-Object System.Windows.Forms.Form
$form.Text = "Tavo Maker v$($script:AppVersion) 安装向导"
$form.Size = New-Object System.Drawing.Size(560, 620)
$form.StartPosition   = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox     = $false
$form.BackColor       = [System.Drawing.Color]::FromArgb(30, 30, 30)
$form.ForeColor       = [System.Drawing.Color]::White
$script:form          = $form

# --- Title ---
$form.Controls.Add((New-Lbl 'Tavo Maker' 24 16 22 0 200 150 'Segoe UI' 1))
$form.Controls.Add((New-Lbl "v$script:AppVersion" 178 22 11 150 150 150))
$form.Controls.Add((New-Lbl "AI 角色卡制作工具$([Environment]::NewLine)角色卡 / 世界书 / 正则 / 小说家" 26 54 9 160 160 160))

# --- Separator ---
$sep = New-Object System.Windows.Forms.Panel
$sep.Size = New-Object System.Drawing.Size(500, 1)
$sep.Location = New-Object System.Drawing.Point(24, 96)
$sep.BackColor = [System.Drawing.Color]::FromArgb(60, 60, 60)
$form.Controls.Add($sep)

# --- Status Panel ---
$form.Controls.Add((New-Lbl '环境检测' 24 106 11 255 255 255 'Microsoft YaHei UI' 1))

$script:lblNode = New-Lbl '' 32 136 10 180 180 180 'Consolas'
$script:lblDeps = New-Lbl '' 32 161 10 180 180 180 'Consolas'
$script:lblLnk  = New-Lbl '' 32 186 10 180 180 180 'Consolas'
$form.Controls.Add($script:lblNode)
$form.Controls.Add($script:lblDeps)
$form.Controls.Add($script:lblLnk)

# --- Separator ---
$sep2 = New-Object System.Windows.Forms.Panel
$sep2.Size = New-Object System.Drawing.Size(500, 1)
$sep2.Location = New-Object System.Drawing.Point(24, 216)
$sep2.BackColor = [System.Drawing.Color]::FromArgb(60, 60, 60)
$form.Controls.Add($sep2)

# --- Status Refresh ---
function Update-Status {
    $ok = [char]0x2714; $no = [char]0x2718
    $green = [System.Drawing.Color]::FromArgb(40, 167, 69)
    $red   = [System.Drawing.Color]::FromArgb(220, 53, 69)

    $node = Get-NodeInfo
    if ($node.Found) {
        $script:lblNode.Text = "Node.js          $ok  $($node.Version)"
        $script:lblNode.ForeColor = $green
    } else {
        $script:lblNode.Text = "Node.js          $no  未安装"
        $script:lblNode.ForeColor = $red
    }

    if (Test-NpmDeps) {
        $script:lblDeps.Text = "项目依赖         $ok  已安装"
        $script:lblDeps.ForeColor = $green
    } else {
        $script:lblDeps.Text = "项目依赖         $no  未安装"
        $script:lblDeps.ForeColor = $red
    }

    if (Test-Lnk) {
        $script:lblLnk.Text = "桌面快捷方式     $ok  已创建"
        $script:lblLnk.ForeColor = $green
    } else {
        $script:lblLnk.Text = "桌面快捷方式     $no  未创建"
        $script:lblLnk.ForeColor = $red
    }

    $ready = $node.Found -and (Test-NpmDeps)
    $script:btnLaunch.Enabled = $ready
    if ($ready) {
        $script:btnLaunch.BackColor = $green
        $script:btnLaunch.ForeColor = [System.Drawing.Color]::White
    } else {
        $script:btnLaunch.BackColor = [System.Drawing.Color]::FromArgb(60, 60, 60)
        $script:btnLaunch.ForeColor = [System.Drawing.Color]::FromArgb(120, 120, 120)
    }

    # Smart button text: update vs fresh install
    if ((Test-NpmDeps) -and (Test-Lnk)) {
        $script:btnOneClick.Text = '一键更新'
    } else {
        $script:btnOneClick.Text = '一键安装'
    }
}

# --- Buttons ---
$btnW = 240; $btnH = 38; $gap = 10; $fullW = $btnW * 2 + $gap

$btnOneClick = New-Btn '一键安装' 24 230 $fullW 48 0 120 215
$btnOneClick.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 12, 1)
$form.Controls.Add($btnOneClick)

$btnLaunch = New-Btn '启动 Tavo Maker' 24 294 $fullW 42 60 120
$btnLaunch.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 11, 1)
$btnLaunch.Enabled = $false
$form.Controls.Add($btnLaunch)

$btnRefresh   = New-Btn '刷新状态' 24               352 $btnW $btnH
$btnUninstall = New-Btn '卸载'     (24 + $btnW + $gap) 352 $btnW $btnH
$form.Controls.Add($btnRefresh)
$form.Controls.Add($btnUninstall)

# --- Progress ---
$script:progressBar = New-Object System.Windows.Forms.ProgressBar
$script:progressBar.Size     = New-Object System.Drawing.Size(500, 16)
$script:progressBar.Location = New-Object System.Drawing.Point(24, 402)
$script:progressBar.Style    = 'Continuous'
$script:progressBar.Visible  = $false
$form.Controls.Add($script:progressBar)

# --- Log ---
$script:log = New-Object System.Windows.Forms.TextBox
$script:log.Multiline   = $true
$script:log.ScrollBars  = 'Vertical'
$script:log.Font        = New-Object System.Drawing.Font('Consolas', 8.5)
$script:log.Size        = New-Object System.Drawing.Size(500, 140)
$script:log.Location    = New-Object System.Drawing.Point(24, 426)
$script:log.BackColor   = [System.Drawing.Color]::FromArgb(20, 20, 20)
$script:log.ForeColor   = [System.Drawing.Color]::FromArgb(180, 220, 180)
$script:log.ReadOnly    = $true
$script:log.Visible     = $false
$script:log.BorderStyle = 'FixedSingle'
$form.Controls.Add($script:log)

# ================================================================
#  Event Handlers
# ================================================================
$btnRefresh.Add_Click({ Update-Status })

$btnOneClick.Add_Click({
    $btnOneClick.Enabled = $false
    $btnOneClick.Text    = '正在安装，请稍候...'
    $script:progressBar.Visible = $true
    $script:log.Visible         = $true
    $script:log.Clear()
    $script:log.AppendText("Tavo Maker 一键安装/更新$([Environment]::NewLine)")
    $script:log.AppendText("========================================$([Environment]::NewLine)")
    $script:progressBar.Value = 5
    $form.Update()

    $node = Get-NodeInfo

    # ---- Step 1: Node.js ----
    if (-not $node.Found) {
        $script:log.AppendText("$([Environment]::NewLine)[1/3] 安装 Node.js 运行环境...$([Environment]::NewLine)")
        $script:progressBar.Value = 10
        $form.Update()

        $err = Install-NodeJS
        if ($err) {
            $script:log.AppendText("$([Environment]::NewLine)  错误: $err$([Environment]::NewLine)")
            $script:progressBar.Value = 0
            $script:progressBar.Style = 'Continuous'
            $btnOneClick.Text = '安装失败 - 点击重试'
            $btnOneClick.BackColor = [System.Drawing.Color]::FromArgb(180, 40, 40)
            $btnOneClick.Enabled = $true
            Update-Status
            return
        }
        $script:progressBar.Value = 33
    } else {
        $script:log.AppendText("$([Environment]::NewLine)[1/3] Node.js $($node.Version) - 已就绪$([Environment]::NewLine)")
        $script:progressBar.Value = 33
    }

    # ---- Step 2: npm install ----
    if (Test-NeedsNpmUpdate) {
        $script:log.AppendText("$([Environment]::NewLine)[2/3] 安装项目依赖（使用国内镜像）...$([Environment]::NewLine)")
        $script:progressBar.Value = 40
        $form.Update()

        $err = Install-NpmDeps
        if ($err) {
            $script:log.AppendText("$([Environment]::NewLine)  错误: $err$([Environment]::NewLine)")
            $script:progressBar.Value = 0
            $script:progressBar.Style = 'Continuous'
            $btnOneClick.Text = '安装失败 - 点击重试'
            $btnOneClick.BackColor = [System.Drawing.Color]::FromArgb(180, 40, 40)
            $btnOneClick.Enabled = $true
            Update-Status
            return
        }
        $script:progressBar.Value = 80
    } else {
        $script:log.AppendText("$([Environment]::NewLine)[2/3] 项目依赖 - 已是最新$([Environment]::NewLine)")
        $script:progressBar.Value = 80
    }

    # ---- Step 3: Desktop shortcut ----
    $script:log.AppendText("$([Environment]::NewLine)[3/3] 创建桌面快捷方式...$([Environment]::NewLine)")
    $form.Update()
    New-DesktopShortcut
    $pkg = Join-Path $script:projDir 'package.json'
    if (Test-Path $pkg) {
        (Get-FileHash $pkg -Algorithm MD5).Hash | Set-Content $script:versionFile
    }
    $script:progressBar.Value = 100

    $script:log.AppendText("$([Environment]::NewLine)========================================$([Environment]::NewLine)")
    $script:log.AppendText("安装完成！$([Environment]::NewLine)")
    $btnOneClick.Text    = '安装完成！'
    $btnOneClick.BackColor = [System.Drawing.Color]::FromArgb(40, 167, 69)

    Update-Status

    Show-Msg (
        "安装完成！$([Environment]::NewLine)$([Environment]::NewLine)" +
        "已在桌面创建 [Tavo Maker] 快捷方式。$([Environment]::NewLine)" +
        "双击即可启动应用。")
})

$btnLaunch.Add_Click({
    $vbs = Join-Path $script:projDir 'launch.vbs'
    Start-Process 'wscript.exe' -ArgumentList "`"$vbs`""
    $form.Close()
})

$btnUninstall.Add_Click({
    $r = [System.Windows.Forms.MessageBox]::Show(
        "将移除以下内容:$([Environment]::NewLine)" +
        "  - node_modules (项目依赖)$([Environment]::NewLine)" +
        "  - 桌面快捷方式$([Environment]::NewLine)$([Environment]::NewLine)" +
        "注意: 不会卸载 Node.js（其他软件可能也需要使用）。$([Environment]::NewLine)$([Environment]::NewLine)" +
        "是否继续？",
        '确认卸载', 'YesNo', 'Question')
    if ($r -ne 'Yes') { return }

    $nm = Join-Path $script:projDir 'node_modules'
    if (Test-Path $nm) {
        $script:log.Visible = $true
        $script:log.AppendText("正在删除 node_modules...$([Environment]::NewLine)")
        $form.Update()
        Remove-Item $nm -Recurse -Force -ErrorAction SilentlyContinue
        $script:log.AppendText("完成。$([Environment]::NewLine)")
    }
    Remove-DesktopShortcut

    Update-Status
    Show-Msg '卸载完成。'
})

# ===== Init =====
Update-Status
$ico = Join-Path $script:projDir 'assets\icon.ico'
if (Test-Path $ico) {
    try { $form.Icon = New-Object System.Drawing.Icon($ico) } catch {}
}
[void]$form.ShowDialog()
