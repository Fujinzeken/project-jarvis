$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class JarvisForegroundWindow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
'@

$handle = [JarvisForegroundWindow]::GetForegroundWindow()
if ($handle -eq [IntPtr]::Zero) {
    @{ handle = '0'; processId = 0; processName = ''; title = '' } | ConvertTo-Json -Compress
    exit 0
}

$processId = [uint32]0
[void][JarvisForegroundWindow]::GetWindowThreadProcessId($handle, [ref]$processId)
$titleBuilder = New-Object System.Text.StringBuilder 1024
[void][JarvisForegroundWindow]::GetWindowText($handle, $titleBuilder, 1024)
$processName = ''
try {
    $processName = (Get-Process -Id $processId -ErrorAction Stop).ProcessName
}
catch {
}

@{
    handle = $handle.ToInt64().ToString()
    processId = [int]$processId
    processName = $processName
    title = $titleBuilder.ToString()
} | ConvertTo-Json -Compress
