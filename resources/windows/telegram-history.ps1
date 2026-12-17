param(
    [Parameter(Mandatory = $true)]
    [string]$RecipientBase64,
    [int]$Count = 3
)

$ErrorActionPreference = 'Stop'

function Write-Result {
    param([hashtable]$Value)
    [Console]::Out.WriteLine(($Value | ConvertTo-Json -Compress -Depth 6))
    [Console]::Out.Flush()
}

function ConvertTo-Compact {
    param([string]$Value)
    return ($Value.ToLowerInvariant() -replace '[^a-z0-9]', '')
}

function ConvertTo-SendKeysLiteral {
    param([string]$Value)
    return ($Value -replace '([+^%~(){}\[\]])', '{$1}')
}

function Get-TelegramProcess {
    $telegram = Get-Process Telegram -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 } |
        Select-Object -First 1
    if ($null -ne $telegram) { return $telegram }

    $shortcutPath = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Telegram Desktop\Telegram.lnk'
    if (-not (Test-Path -LiteralPath $shortcutPath)) { throw 'Telegram is not installed; the Telegram shortcut was not found.' }
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
    if (-not (Test-Path -LiteralPath $shortcut.TargetPath)) { throw 'Telegram is not installed; the Telegram executable was not found.' }

    Start-Process -FilePath $shortcut.TargetPath -WorkingDirectory $shortcut.WorkingDirectory
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        Start-Sleep -Milliseconds 300
        $telegram = Get-Process Telegram -ErrorAction SilentlyContinue |
            Where-Object { $_.MainWindowHandle -ne 0 } |
            Select-Object -First 1
        if ($null -ne $telegram) { return $telegram }
    }

    $running = Get-Process Telegram -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $running) {
        throw 'Telegram is running but its window is not available. Open Telegram once from the tray, then try again.'
    }
    throw 'Telegram is installed but did not open. Try opening it once, then try again.'
}

function Test-CurrentChat {
    param([string]$WindowTitle, [string]$Recipient)
    $titleKey = ConvertTo-Compact $WindowTitle
    $recipientKey = ConvertTo-Compact $Recipient
    return $recipientKey.Length -ge 2 -and $titleKey.Contains($recipientKey)
}

function Get-MessageElement {
    param($Window)
    $listCondition = New-Object System.Windows.Automation.AndCondition(
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::List
        )),
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::NameProperty,
            'Messages'
        ))
    )
    return $Window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $listCondition)
}

function ConvertTo-MessageRecord {
    param([string]$Name, [string]$Recipient)

    $lines = @($Name -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
    if ($lines.Count -eq 0) { return $null }

    $index = 0
    if ($lines[0] -match '^(Seen|Not seen)$') { $index = 1 }
    if ($lines.Count -le $index) { return $null }

    $sender = $lines[$index]
    $bodyEnd = $lines.Count
    $when = ''
    if ($lines.Count -gt $index + 1 -and $lines[$lines.Count - 1] -match '^(Sent|Received) at (.+)$') {
        $when = $Matches[2].Trim()
        $bodyEnd = $lines.Count - 1
    }

    $bodyLines = @()
    if ($bodyEnd -gt $index + 1) {
        $bodyLines = $lines[($index + 1)..($bodyEnd - 1)]
    }

    $text = ($bodyLines -join "`n").Trim()
    if ($text.Length -gt 800) { $text = $text.Substring(0, 800) + '...' }

    $direction = if ($sender -ieq 'Me') { 'me' } else { 'them' }
    return [pscustomobject]@{
        direction = $direction
        sender = if ($direction -eq 'me') { 'You' } else { $sender }
        text = $text
        when = $when
    }
}

try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JarvisTelegramHistoryWindow {
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern void keybd_event(byte virtualKey, byte scanCode, uint flags, UIntPtr extraInfo);
    [DllImport("user32.dll")] public static extern bool SwitchToThisWindow(IntPtr hWnd, bool altTab);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@

    function Focus-TelegramWindow {
        param([IntPtr]$Handle)
        for ($attempt = 0; $attempt -lt 4; $attempt++) {
            [void][JarvisTelegramHistoryWindow]::ShowWindowAsync($Handle, 9)
            Start-Sleep -Milliseconds 250
            [void][JarvisTelegramHistoryWindow]::SetForegroundWindow($Handle)
            [void][JarvisTelegramHistoryWindow]::BringWindowToTop($Handle)
            Start-Sleep -Milliseconds 300
            if ([JarvisTelegramHistoryWindow]::GetForegroundWindow() -eq $Handle) { return }

            [void][JarvisTelegramHistoryWindow]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 60
            [void][JarvisTelegramHistoryWindow]::ShowWindowAsync($Handle, 9)
            [void][JarvisTelegramHistoryWindow]::SetForegroundWindow($Handle)
            [void][JarvisTelegramHistoryWindow]::BringWindowToTop($Handle)
            [void][JarvisTelegramHistoryWindow]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 400
            if ([JarvisTelegramHistoryWindow]::GetForegroundWindow() -eq $Handle) { return }

            [void][JarvisTelegramHistoryWindow]::SwitchToThisWindow($Handle, $true)
            Start-Sleep -Milliseconds 400
            if ([JarvisTelegramHistoryWindow]::GetForegroundWindow() -eq $Handle) { return }
        }
        throw 'Could not bring Telegram to the foreground. Open Telegram and try again.'
    }

    $recipient = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($RecipientBase64)).Trim()
    if ([string]::IsNullOrWhiteSpace($recipient)) {
        Write-Result @{ ok = $false; message = 'A contact name is required.' }
        exit 0
    }
    if ($Count -lt 1) { $Count = 1 }
    if ($Count -gt 5) { $Count = 5 }

    $telegram = Get-TelegramProcess
    Focus-TelegramWindow -Handle $telegram.MainWindowHandle

    if (-not (Test-CurrentChat -WindowTitle $telegram.MainWindowTitle -Recipient $recipient)) {
        [System.Windows.Forms.SendKeys]::SendWait('^j')
        Start-Sleep -Milliseconds 450
        [System.Windows.Forms.SendKeys]::SendWait('^a')
        [System.Windows.Forms.SendKeys]::SendWait((ConvertTo-SendKeysLiteral $recipient))
        Start-Sleep -Milliseconds 1400

        $window = [System.Windows.Automation.AutomationElement]::FromHandle($telegram.MainWindowHandle)
        $listCondition = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::ListItem
        )
        $opened = $false
        for ($attempt = 0; $attempt -lt 10; $attempt++) {
            $items = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $listCondition)
            $target = $null
            foreach ($item in $items) {
                if ($item.Current.IsOffscreen) { continue }
                $label = ($item.Current.Name -split ',')[0].Trim()
                if ($label -ieq $recipient) { $target = $item; break }
            }
            if ($null -ne $target) {
                try {
                    $target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                }
                catch {
                    $rectangle = $target.Current.BoundingRectangle
                    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(
                        [int]($rectangle.Left + ($rectangle.Width / 2)),
                        [int]($rectangle.Top + ($rectangle.Height / 2))
                    )
                    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JarvisTelegramHistoryMouse {
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);
}
'@
                    [JarvisTelegramHistoryMouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
                    [JarvisTelegramHistoryMouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
                }
                Start-Sleep -Milliseconds 1000
                $opened = $true
                break
            }
            Start-Sleep -Milliseconds 350
            $window = [System.Windows.Automation.AutomationElement]::FromHandle($telegram.MainWindowHandle)
        }

        if (-not $opened) {
            [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
            Write-Result @{ ok = $false; message = "No exact Telegram contact named $recipient was found." }
            exit 0
        }

        $telegram = Get-Process Telegram -ErrorAction SilentlyContinue |
            Where-Object { $_.MainWindowHandle -ne 0 } |
            Select-Object -First 1
        if (-not (Test-CurrentChat -WindowTitle $telegram.MainWindowTitle -Recipient $recipient)) {
            Write-Result @{ ok = $false; message = "Telegram did not open a chat matching $recipient." }
            exit 0
        }
    }

    $window = [System.Windows.Automation.AutomationElement]::FromHandle($telegram.MainWindowHandle)
    $messageList = $null
    for ($attempt = 0; $attempt -lt 10; $attempt++) {
        $messageList = Get-MessageElement -Window $window
        if ($null -ne $messageList) { break }
        Start-Sleep -Milliseconds 250
        $window = [System.Windows.Automation.AutomationElement]::FromHandle($telegram.MainWindowHandle)
    }
    if ($null -eq $messageList) {
        Write-Result @{ ok = $false; message = "Telegram did not show the message history for $recipient." }
        exit 0
    }

    $listCondition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::ListItem
    )
    $items = $messageList.FindAll([System.Windows.Automation.TreeScope]::Descendants, $listCondition)
    $messages = @()
    foreach ($item in $items) {
        $name = $item.Current.Name
        if ([string]::IsNullOrWhiteSpace($name)) { continue }
        $record = ConvertTo-MessageRecord -Name $name -Recipient $recipient
        if ($null -ne $record) { $messages += $record }
    }

    if ($messages.Count -eq 0) {
        Write-Result @{ ok = $true; contact = $recipient; messages = @() }
        exit 0
    }

    $tail = @($messages | Select-Object -Last $Count)
    Write-Result @{ ok = $true; contact = $recipient; messages = $tail }
    exit 0
}
catch {
    Write-Result @{ ok = $false; message = $_.Exception.Message }
    exit 0
}
