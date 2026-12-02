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
    if (-not (Test-Path -LiteralPath $shortcutPath)) { throw 'Telegram shortcut not found.' }
    Start-Process -FilePath $shortcutPath
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Milliseconds 300
        $telegram = Get-Process Telegram -ErrorAction SilentlyContinue |
            Where-Object { $_.MainWindowHandle -ne 0 } |
            Select-Object -First 1
        if ($null -ne $telegram) { return $telegram }
    }
    throw 'Telegram did not open in time.'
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
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@

    $recipient = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($RecipientBase64)).Trim()
    $queryKey = ConvertTo-Compact $recipient
    if ($queryKey.Length -lt 2) {
        Write-Result @{ ok = $false; message = 'The contact name is too short.' }
        exit 0
    }

    $telegram = Get-TelegramProcess
    $handle = $telegram.MainWindowHandle
    [void][JarvisTelegramContactsWindow]::ShowWindowAsync($handle, 9)
    Start-Sleep -Milliseconds 250
    [void][JarvisTelegramContactsWindow]::SetForegroundWindow($handle)
    [void][JarvisTelegramContactsWindow]::BringWindowToTop($handle)
    Start-Sleep -Milliseconds 300
    if ([JarvisTelegramContactsWindow]::GetForegroundWindow() -ne $handle) {
        throw 'Could not bring Telegram to the foreground.'
    }

    $title = $telegram.MainWindowTitle
    $titleContact = ($title -replace '^\?', '' -replace '\s+-\s+\(\d+\)\s*$', '').Trim()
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
    for ($attempt = 0; $attempt -lt 10; $attempt++) {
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
        if ($candidates.Count -gt 0) { break }
        Start-Sleep -Milliseconds 300
        $window = [System.Windows.Automation.AutomationElement]::FromHandle($telegram.MainWindowHandle)
    }

    [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
    if ($candidates.Count -eq 0) {
        Write-Result @{ ok = $false; message = "No Telegram contact matching $recipient was found." }
    }
    else {
        Write-Result @{ ok = $true; candidates = @($candidates | Select-Object -First 8) }
    }
    exit 0
}
catch {
    Write-Result @{ ok = $false; message = $_.Exception.Message }
    exit 0
}
