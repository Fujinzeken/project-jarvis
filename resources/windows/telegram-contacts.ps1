param(
    [Parameter(Mandatory = $true)]
    [string]$RecipientBase64
)

$ErrorActionPreference = 'Stop'

function Write-Result {
    param([hashtable]$Value)
    [Console]::Out.WriteLine(($Value | ConvertTo-Json -Compress -Depth 4))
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

try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JarvisTelegramContactsWindow {
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern void keybd_event(byte virtualKey, byte scanCode, uint flags, UIntPtr extraInfo);
    [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool altTab);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@

    function Focus-TelegramWindow {
        param([IntPtr]$Handle)
        for ($attempt = 0; $attempt -lt 3; $attempt++) {
            [void][JarvisTelegramContactsWindow]::ShowWindowAsync($Handle, 9)
            Start-Sleep -Milliseconds 250
            [void][JarvisTelegramContactsWindow]::SetForegroundWindow($Handle)
            [void][JarvisTelegramContactsWindow]::BringWindowToTop($Handle)
            Start-Sleep -Milliseconds 300
            if ([JarvisTelegramContactsWindow]::GetForegroundWindow() -eq $Handle) { return }

            [void][JarvisTelegramContactsWindow]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 60
            [void][JarvisTelegramContactsWindow]::ShowWindowAsync($Handle, 9)
            [void][JarvisTelegramContactsWindow]::SetForegroundWindow($Handle)
            [void][JarvisTelegramContactsWindow]::BringWindowToTop($Handle)
            [void][JarvisTelegramContactsWindow]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 400
            if ([JarvisTelegramContactsWindow]::GetForegroundWindow() -eq $Handle) { return }

            [void][JarvisTelegramContactsWindow]::SwitchToThisWindow($Handle, $true)
            Start-Sleep -Milliseconds 400
            if ([JarvisTelegramContactsWindow]::GetForegroundWindow() -eq $Handle) { return }
        }
        throw 'Could not bring Telegram to the foreground. Open Telegram and try again.'
    }

    $recipient = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($RecipientBase64)).Trim()
    $queryKey = ConvertTo-Compact $recipient
    if ($queryKey.Length -lt 2) {
        Write-Result @{ ok = $false; message = 'The contact name is too short.' }
        exit 0
    }

    $telegram = Get-TelegramProcess
    $handle = $telegram.MainWindowHandle
    Focus-TelegramWindow -Handle $handle

    $title = $telegram.MainWindowTitle
    $titleContact = ($title -replace '^[\u200E\u200F\u202A-\u202E\uFEFF\?]+', '' -replace '\s+[-\u2013\u2014]\s+\(\d+\)\s*$', '').Trim()
    if ((ConvertTo-Compact $titleContact).Contains($queryKey)) {
        Write-Result @{
            ok = $true
            candidates = @(
                [pscustomobject]@{ name = $titleContact; detail = 'Current Telegram chat' }
            )
        }
        exit 0
    }

    [System.Windows.Forms.SendKeys]::SendWait('^j')
    Start-Sleep -Milliseconds 400
    [System.Windows.Forms.SendKeys]::SendWait('^a')
    [System.Windows.Forms.SendKeys]::SendWait((ConvertTo-SendKeysLiteral $recipient))
    Start-Sleep -Milliseconds 1200

    $window = [System.Windows.Automation.AutomationElement]::FromHandle($telegram.MainWindowHandle)
    $listCondition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::ListItem
    )

    $candidates = @()
    $seen = @{}
    for ($attempt = 0; $attempt -lt 8; $attempt++) {
        $items = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $listCondition)
        foreach ($item in $items) {
            if ($item.Current.IsOffscreen) { continue }
            $label = ($item.Current.Name -split ',')[0].Trim()
            if ([string]::IsNullOrWhiteSpace($label)) { continue }
            if ($label -match '^(Channel|Group|Bot)\b') { continue }
            $labelKey = ConvertTo-Compact $label
            if ($labelKey.Length -lt 2) { continue }
            if (-not ($labelKey.Contains($queryKey) -or $queryKey.Contains($labelKey))) { continue }
            if ($seen.ContainsKey($labelKey)) { continue }
            $seen[$labelKey] = $true
            $candidates += [pscustomobject]@{ name = $label; detail = 'Telegram contact' }
        }

        $exact = @($candidates | Where-Object { (ConvertTo-Compact $_.name) -eq $queryKey })
        if ($exact.Count -gt 0) { break }
        Start-Sleep -Milliseconds 350
        $window = [System.Windows.Automation.AutomationElement]::FromHandle($telegram.MainWindowHandle)
    }

    [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
    if ($candidates.Count -eq 0) {
        Write-Result @{ ok = $false; message = "No Telegram contact matching $recipient was found." }
    }
    else {
        $exact = @($candidates | Where-Object { (ConvertTo-Compact $_.name) -eq $queryKey })
        $result = if ($exact.Count -gt 0) { $exact } else { $candidates }
        Write-Result @{ ok = $true; candidates = @($result | Select-Object -First 8) }
    }
    exit 0
}
catch {
    Write-Result @{ ok = $false; message = $_.Exception.Message }
    exit 0
}
