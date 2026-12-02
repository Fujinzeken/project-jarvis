param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('read', 'send')]
    [string]$Mode,
    [string]$MessageBase64 = ''
)

$ErrorActionPreference = 'Stop'

function Write-Result {
    param([hashtable]$Value)
    [Console]::Out.WriteLine(($Value | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
}

function Get-OpenCodeWindow {
    $process = Get-Process OpenCode -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 } |
        Select-Object -First 1
    if ($null -eq $process) { throw 'OpenCode is not running.' }
    return $process
}

function Focus-OpenCode {
    param($Process)
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JarvisOpenCodeWindow {
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
    $handle = $Process.MainWindowHandle
    [void][JarvisOpenCodeWindow]::ShowWindowAsync($handle, 9)
    Start-Sleep -Milliseconds 250
    [void][JarvisOpenCodeWindow]::SetForegroundWindow($handle)
    [void][JarvisOpenCodeWindow]::BringWindowToTop($handle)
    Start-Sleep -Milliseconds 300
    if ([JarvisOpenCodeWindow]::GetForegroundWindow() -ne $handle) {
        throw 'Could not bring OpenCode to the foreground.'
    }
}

function Get-ChatDocument {
    param($Window)
    $condition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Document
    )
    $documents = $Window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
    $best = $null
    $bestArea = 0
    foreach ($document in $documents) {
        if ($document.Current.IsOffscreen) { continue }
        $rectangle = $document.Current.BoundingRectangle
        if ($rectangle.Width -lt 300 -or $rectangle.Height -lt 200) { continue }
        $area = $rectangle.Width * $rectangle.Height
        if ($area -gt $bestArea) {
            $best = $document
            $bestArea = $area
        }
    }
    return $best
}

try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes

    $process = Get-OpenCodeWindow
    $window = [System.Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)

    if ($Mode -eq 'read') {
        $document = Get-ChatDocument -Window $window
        if ($null -eq $document) { throw 'OpenCode chat content was not found.' }
        $range = $document.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange
        $text = $range.GetText(20000)
        $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))
        Write-Result @{ ok = $true; textBase64 = $encoded }
        exit 0
    }

    Focus-OpenCode -Process $process
    $editCondition = New-Object System.Windows.Automation.AndCondition(
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Edit
        )),
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::NameProperty,
            'Prompt'
        ))
    )
    $composer = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCondition) |
        Where-Object { -not $_.Current.IsOffscreen } |
        Select-Object -First 1
    if ($null -eq $composer) { throw 'OpenCode prompt composer was not found.' }

    $valuePattern = $composer.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    if (-not [string]::IsNullOrWhiteSpace($valuePattern.Current.Value)) {
        Write-Result @{ ok = $false; message = 'OpenCode already has a draft. Clear it before sending a prompt through Jarvis.' }
        exit 0
    }

    $message = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($MessageBase64)).Trim()
    if ([string]::IsNullOrWhiteSpace($message)) { throw 'The prompt is empty.' }

    $valuePattern.SetValue($message)
    Start-Sleep -Milliseconds 250
    if ($valuePattern.Current.Value -ne $message) {
        $valuePattern.SetValue('')
        throw 'OpenCode did not accept the prompt draft; nothing was sent.'
    }

    $sendButton = $window.FindAll(
        [System.Windows.Automation.TreeScope]::Descendants,
        (New-Object System.Windows.Automation.AndCondition(
            (New-Object System.Windows.Automation.PropertyCondition(
                [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
                [System.Windows.Automation.ControlType]::Button
            )),
            (New-Object System.Windows.Automation.PropertyCondition(
                [System.Windows.Automation.AutomationElement]::NameProperty,
                'Send'
            ))
        ))
    ) | Where-Object { -not $_.Current.IsOffscreen } | Select-Object -First 1

    if ($null -ne $sendButton) {
        $sendButton.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
    else {
        $composer.SetFocus()
        [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    }
    Start-Sleep -Milliseconds 900

    if ($valuePattern.Current.Value -ne '') {
        $valuePattern.SetValue('')
        throw 'OpenCode did not confirm the send; the draft was cleared and no success is claimed.'
    }

    Write-Result @{ ok = $true }
    exit 0
}
catch {
    Write-Result @{ ok = $false; message = $_.Exception.Message }
    exit 0
}
