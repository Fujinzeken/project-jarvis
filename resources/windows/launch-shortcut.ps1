param(
    [Parameter(Mandatory = $true)]
    [string]$ShortcutPath
)

$ErrorActionPreference = 'Stop'

try {
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($ShortcutPath)
    $target = $shortcut.TargetPath
    if ([string]::IsNullOrWhiteSpace($target) -or -not $target.EndsWith('.exe', [StringComparison]::OrdinalIgnoreCase)) {
        exit 2
    }

    $workingDirectory = $shortcut.WorkingDirectory
    if (-not (Test-Path -LiteralPath $target)) {
        $executableName = Split-Path -Leaf $target
        $versionDirectory = Split-Path -Parent $target
        $installDirectory = Split-Path -Parent $versionDirectory
        $replacement = Get-ChildItem -LiteralPath $installDirectory -Directory -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            ForEach-Object { Join-Path $_.FullName $executableName } |
            Where-Object { Test-Path -LiteralPath $_ } |
            Select-Object -First 1
        if (-not $replacement) { exit 3 }
        $target = $replacement
        $workingDirectory = Split-Path -Parent $replacement
    }

    if ([string]::IsNullOrWhiteSpace($shortcut.Arguments)) {
        Start-Process -FilePath $target -WorkingDirectory $workingDirectory
    }
    else {
        Start-Process -FilePath $target -ArgumentList $shortcut.Arguments -WorkingDirectory $workingDirectory
    }
    exit 0
}
catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
