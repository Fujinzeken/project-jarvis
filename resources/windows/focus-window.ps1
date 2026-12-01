param(
    [switch]$List,
    [int]$ProcessId = 0
)

$ErrorActionPreference = 'Stop'

if ($List) {
    $windows = Get-Process | Where-Object {
        $_.MainWindowHandle -ne 0 -and -not [string]::IsNullOrWhiteSpace($_.MainWindowTitle)
    } | ForEach-Object {
        [pscustomobject]@{
            processName = $_.ProcessName
            title = $_.MainWindowTitle
            processId = $_.Id
        }
    }
    ConvertTo-Json -InputObject @($windows) -Compress
    exit 0
}

if ($ProcessId -le 0) { exit 2 }

try {
    $windowShell = New-Object -ComObject WScript.Shell
    if (-not $windowShell.AppActivate($ProcessId)) { exit 3 }
    exit 0
}
catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
