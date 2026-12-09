param(
    [Parameter(Mandatory = $true)]
    [string]$RecipientBase64,
    [Parameter(Mandatory = $true)]
    [string]$MessageBase64
)

$ErrorActionPreference = 'Stop'

function Write-Result {
    param([hashtable]$Value)
    [Console]::Out.WriteLine(($Value | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
}

function ConvertTo-SendKeysLiteral {
    param([string]$Value)
    return ($Value -replace '([+^%~(){}\[\]])', '{$1}')
}

function ConvertTo-Compact {
    param([string]$Value)
    return ($Value.ToLowerInvariant() -replace '[^a-z0-9]', '')
}

function Test-CurrentChat {
    param([string]$WindowTitle, [string]$Recipient)
    $titleKey = ConvertTo-Compact $WindowTitle
    $recipientKey = ConvertTo-Compact $Recipient
    return $recipientKey.Length -ge 2 -and $titleKey.Contains($recipientKey)
}

function Get-TelegramWindow {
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

function Get-ChatResult {
    param($Window, [string]$Recipient)

    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $condition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::ListItem
    )
    $items = $Window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
    $matches = @()
    foreach ($item in $items) {
        $label = ($item.Current.Name -split ',')[0].Trim()
        if ($label -ieq $Recipient -and -not $item.Current.IsOffscreen) {
            $matches += [pscustomobject]@{ Element = $item; Label = $label; Y = $item.Current.BoundingRectangle.Y }
        }
    }
    return @($matches | Sort-Object Y)
}

try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes

    $recipient = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($RecipientBase64)).Trim()
    $message = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($MessageBase64)).Trim()
    if ([string]::IsNullOrWhiteSpace($recipient) -or [string]::IsNullOrWhiteSpace($message)) {
        throw 'Recipient and message are required.'
    }

    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JarvisTelegramWindow {
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern void keybd_event(byte virtualKey, byte scanCode, uint flags, UIntPtr extraInfo);
    [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool altTab);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@

    function Focus-TelegramWindow {
        param([IntPtr]$Handle)
        for ($attempt = 0; $attempt -lt 3; $attempt++) {
            [void][JarvisTelegramWindow]::ShowWindowAsync($Handle, 9)
            Start-Sleep -Milliseconds 250
            [void][JarvisTelegramWindow]::SetForegroundWindow($Handle)
            [void][JarvisTelegramWindow]::BringWindowToTop($Handle)
            Start-Sleep -Milliseconds 300
            if ([JarvisTelegramWindow]::GetForegroundWindow() -eq $Handle) { return }

            [void][JarvisTelegramWindow]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 60
            [void][JarvisTelegramWindow]::ShowWindowAsync($Handle, 9)
            [void][JarvisTelegramWindow]::SetForegroundWindow($Handle)
            [void][JarvisTelegramWindow]::BringWindowToTop($Handle)
            [void][JarvisTelegramWindow]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 400
            if ([JarvisTelegramWindow]::GetForegroundWindow() -eq $Handle) { return }

            [void][JarvisTelegramWindow]::SwitchToThisWindow($Handle, $true)
            Start-Sleep -Milliseconds 400
            if ([JarvisTelegramWindow]::GetForegroundWindow() -eq $Handle) { return }
        }
        throw 'Could not bring Telegram to the foreground. Open Telegram and try again.'
    }

    $matchedLabel = $recipient
    $telegram = Get-TelegramWindow
    $handle = $telegram.MainWindowHandle
    Focus-TelegramWindow -Handle $handle

    if (-not (Test-CurrentChat -WindowTitle $telegram.MainWindowTitle -Recipient $recipient)) {
        [System.Windows.Forms.SendKeys]::SendWait('^j')
        Start-Sleep -Milliseconds 350
        [System.Windows.Forms.SendKeys]::SendWait('^a')
        [System.Windows.Forms.SendKeys]::SendWait((ConvertTo-SendKeysLiteral $recipient))
        Start-Sleep -Milliseconds 1000

        $window = [System.Windows.Automation.AutomationElement]::FromHandle($telegram.MainWindowHandle)
        $results = @()
        for ($attempt = 0; $attempt -lt 12; $attempt++) {
            $results = Get-ChatResult -Window $window -Recipient $recipient
            if ($results.Count -gt 0) { break }
            Start-Sleep -Milliseconds 300
            $window = [System.Windows.Automation.AutomationElement]::FromHandle($telegram.MainWindowHandle)
        }

        if ($results.Count -eq 0) {
            Write-Result @{ ok = $false; message = "No exact Telegram contact named $recipient was found." }
            exit 0
        }

        $result = $results[0]
        $matchedLabel = $result.Label
        try {
            $result.Element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        }
        catch {
            $rectangle = $result.Element.Current.BoundingRectangle
            [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(
                [int]($rectangle.Left + ($rectangle.Width / 2)),
                [int]($rectangle.Top + ($rectangle.Height / 2))
            )
            Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TelegramMouse {
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);
}
'@
            [TelegramMouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
            [TelegramMouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
        }
        Start-Sleep -Milliseconds 800

        $telegram = Get-Process Telegram -ErrorAction Stop |
            Where-Object { $_.MainWindowHandle -ne 0 } |
            Select-Object -First 1
        if (-not (Test-CurrentChat -WindowTitle $telegram.MainWindowTitle -Recipient $recipient)) {
            Write-Result @{ ok = $false; message = "Telegram did not open a chat matching $recipient; nothing was sent." }
            exit 0
        }
    }

    $window = [System.Windows.Automation.AutomationElement]::FromHandle($telegram.MainWindowHandle)
    $editCondition = New-Object System.Windows.Automation.AndCondition(
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Edit
        )),
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::NameProperty,
            'Write a message...'
        ))
    )
    $composer = $null
    for ($attempt = 0; $attempt -lt 10; $attempt++) {
        $edits = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCondition)
        $composer = $edits | Where-Object { -not $_.Current.IsOffscreen } | Select-Object -Last 1
        if ($null -ne $composer) { break }
        Start-Sleep -Milliseconds 200
        $window = [System.Windows.Automation.AutomationElement]::FromHandle($telegram.MainWindowHandle)
    }
    if ($null -eq $composer) { throw 'Telegram message composer was not found.' }

    $valuePattern = $composer.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    if (-not [string]::IsNullOrWhiteSpace($valuePattern.Current.Value)) {
        throw 'Telegram already has a draft in this chat. Clear it before asking Jarvis to send.'
    }
    $valuePattern.SetValue($message)
    Start-Sleep -Milliseconds 250
    if ($valuePattern.Current.Value -ne $message) {
        $valuePattern.SetValue('')
        throw 'Telegram did not accept the message draft; nothing was sent.'
    }

    $composer.SetFocus()
    Start-Sleep -Milliseconds 150
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    Start-Sleep -Milliseconds 700

    if ($valuePattern.Current.Value -ne '') {
        $valuePattern.SetValue('')
        throw 'Telegram did not confirm the send; the draft was cleared and no success is claimed.'
    }

    Write-Result @{ ok = $true; recipient = $matchedLabel }
    exit 0
}
catch {
    Write-Result @{ ok = $false; message = $_.Exception.Message }
    exit 0
}
