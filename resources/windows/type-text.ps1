param(
    [Parameter(Mandatory = $true)]
    [string]$TextBase64,
    [string]$TargetHandle = '0',
    [int]$TargetProcessId = 0,
    [string]$TargetTitle = ''
)

$ErrorActionPreference = 'Stop'

function Write-Result {
    param([hashtable]$Value)
    [Console]::Out.WriteLine(($Value | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class JarvisTextHandoff {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern void keybd_event(byte virtualKey, byte scanCode, uint flags, UIntPtr extraInfo);
    [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool altTab);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
}
'@

function Get-WindowTitle {
    param([IntPtr]$Handle)
    $builder = New-Object System.Text.StringBuilder 1024
    [void][JarvisTextHandoff]::GetWindowText($Handle, $builder, 1024)
    return $builder.ToString()
}

function Focus-Target {
    param([IntPtr]$Handle, [int]$ProcessId)
    if ($Handle -eq [IntPtr]::Zero -or $ProcessId -le 0) {
        throw 'Jarvis did not capture a target window. Focus the app you want me to type into, then ask again.'
    }

    for ($attempt = 0; $attempt -lt 3; $attempt++) {
        try {
            $windowShell = New-Object -ComObject WScript.Shell
            [void]$windowShell.AppActivate($ProcessId)
            Start-Sleep -Milliseconds 350
        }
        catch {
        }
        if ([JarvisTextHandoff]::GetForegroundWindow() -eq $Handle) { return }

        [void][JarvisTextHandoff]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 60
        [void][JarvisTextHandoff]::ShowWindowAsync($Handle, 9)
        [void][JarvisTextHandoff]::SetForegroundWindow($Handle)
        [void][JarvisTextHandoff]::BringWindowToTop($Handle)
        [void][JarvisTextHandoff]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 400
        if ([JarvisTextHandoff]::GetForegroundWindow() -eq $Handle) { return }

        [void][JarvisTextHandoff]::SwitchToThisWindow($Handle, $true)
        Start-Sleep -Milliseconds 400
        if ([JarvisTextHandoff]::GetForegroundWindow() -eq $Handle) { return }
    }

    throw 'Could not focus the target window. Nothing was typed.'
}

try {
    $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($TextBase64)).Trim()
    if ([string]::IsNullOrWhiteSpace($text)) { throw 'The text is empty.' }

    $handle = [IntPtr]([Int64]$TargetHandle)
    Focus-Target -Handle $handle -ProcessId $TargetProcessId
    $title = Get-WindowTitle -Handle $handle
    if ([string]::IsNullOrWhiteSpace($title)) { $title = $TargetTitle }

    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $focused) {
        throw 'The target app does not have a focused control. Nothing was typed.'
    }
    if ($focused.Current.IsPassword) {
        throw 'The focused control is a password field. Jarvis will not type into it.'
    }
    if ($TargetProcessId -gt 0 -and $focused.Current.ProcessId -ne $TargetProcessId) {
        throw 'Focus moved away from the target app. Nothing was typed.'
    }

    $controlType = $focused.Current.ControlType
    $allowed = @(
        [System.Windows.Automation.ControlType]::Edit,
        [System.Windows.Automation.ControlType]::Document,
        [System.Windows.Automation.ControlType]::ComboBox
    )
    if ($allowed -notcontains $controlType) {
        throw "The focused control ($($controlType.ProgrammaticName)) does not look like a text field. Nothing was typed."
    }

    $before = $null
    $textPattern = $null
    $valuePattern = $null
    try {
        $textPattern = $focused.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
        $before = $textPattern.DocumentRange.GetText(20000)
    }
    catch {
        try {
            $valuePattern = $focused.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $before = $valuePattern.Current.Value
        }
        catch {
        }
    }

    $oldClipboard = $null
    try {
        if ([System.Windows.Forms.Clipboard]::ContainsText()) {
            $oldClipboard = [System.Windows.Forms.Clipboard]::GetText()
        }
    }
    catch {
    }

    try {
        [System.Windows.Forms.Clipboard]::SetText($text)
        $focused.SetFocus()
        Start-Sleep -Milliseconds 120
        [System.Windows.Forms.SendKeys]::SendWait('^v')
        Start-Sleep -Milliseconds 900
    }
    finally {
        try {
            if ($null -ne $oldClipboard) {
                [System.Windows.Forms.Clipboard]::SetText($oldClipboard)
            }
            else {
                [System.Windows.Forms.Clipboard]::Clear()
            }
        }
        catch {
        }
    }

    if ($null -ne $textPattern -and $null -ne $before) {
        $after = $textPattern.DocumentRange.GetText(20000)
        if ($after -eq $before) {
            throw 'The target app did not accept the text. Jarvis is not claiming success.'
        }
    }
    elseif ($null -ne $valuePattern -and $null -ne $before) {
        $after = $valuePattern.Current.Value
        if ($after -eq $before) {
            throw 'The target app did not accept the text. Jarvis is not claiming success.'
        }
    }

    Write-Result @{ ok = $true; targetTitle = $title }
    exit 0
}
catch {
    Write-Result @{ ok = $false; message = $_.Exception.Message }
    exit 0
}
