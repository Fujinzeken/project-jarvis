param(
    [switch]$Autostart,
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $repoRoot 'node_modules\electron\dist\electron.exe'
$icon = Join-Path $repoRoot 'resources\windows\jarvis.ico'
$desktop = [Environment]::GetFolderPath('Desktop')
$programs = [Environment]::GetFolderPath('Programs')
$startup = [Environment]::GetFolderPath('Startup')

$targets = @(
    (Join-Path $desktop 'Jarvis.lnk'),
    (Join-Path $programs 'Jarvis.lnk')
)
if ($Autostart) {
    $targets += (Join-Path $startup 'Jarvis.lnk')
}

if ($Remove) {
    foreach ($target in $targets) {
        if (Test-Path -LiteralPath $target) {
            Remove-Item -LiteralPath $target -Force
            Write-Output "Removed $target"
        }
    }
    exit 0
}

if (-not (Test-Path -LiteralPath $electron)) {
    throw "Electron runtime not found at $electron. Run 'npm install' first."
}

$shell = New-Object -ComObject WScript.Shell
foreach ($target in $targets) {
    $shortcut = $shell.CreateShortcut($target)
    $shortcut.TargetPath = $electron
    $shortcut.Arguments = '.'
    $shortcut.WorkingDirectory = $repoRoot
    $shortcut.Description = 'Jarvis voice assistant'
    if (Test-Path -LiteralPath $icon) {
        $shortcut.IconLocation = "$icon,0"
    }
    else {
        $shortcut.IconLocation = "$electron,0"
    }
    $shortcut.Save()
    Write-Output "Created $target"
}
