param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('read', 'send', 'status', 'open-session', 'open-project', 'clear-draft')]
    [string]$Mode,
    [string]$MessageBase64 = '',
    [string]$QueryBase64 = '',
    [switch]$ClearDraft
)

$ErrorActionPreference = 'Stop'

function Write-Result {
    param([hashtable]$Value)
    [Console]::Out.WriteLine(($Value | ConvertTo-Json -Compress -Depth 6))
    [Console]::Out.Flush()
}

function Get-OpenCodeWindow {
    $process = Get-Process -ErrorAction SilentlyContinue |
        Where-Object { $_.ProcessName -match '^opencode' -and $_.MainWindowHandle -ne 0 } |
        Sort-Object { if ($_.ProcessName -match 'desktop|electron') { 0 } else { 1 } } |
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
    [DllImport("user32.dll")] public static extern void keybd_event(byte virtualKey, byte scanCode, uint flags, UIntPtr extraInfo);
}
'@
    $handle = $Process.MainWindowHandle
    [void][JarvisOpenCodeWindow]::ShowWindowAsync($handle, 9)
    Start-Sleep -Milliseconds 200

    # WScript AppActivate is the same focus path used by the app/window adapter.
    try {
        $windowShell = New-Object -ComObject WScript.Shell
        [void]$windowShell.AppActivate($Process.Id)
        Start-Sleep -Milliseconds 350
    }
    catch {
    }

    if ([JarvisOpenCodeWindow]::GetForegroundWindow() -ne $handle) {
        try {
            # A synthetic Alt key unlocks the foreground lock for SetForegroundWindow.
            [void][JarvisOpenCodeWindow]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 60
            [void][JarvisOpenCodeWindow]::SetForegroundWindow($handle)
            [void][JarvisOpenCodeWindow]::BringWindowToTop($handle)
            [void][JarvisOpenCodeWindow]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 350
        }
        catch {
        }
    }

    if ([JarvisOpenCodeWindow]::GetForegroundWindow() -ne $handle) {
        throw 'Could not bring OpenCode to the foreground.'
    }
}

function Get-VisibleElements {
    param($Window)
    $condition = [System.Windows.Automation.Condition]::TrueCondition
    $elements = $Window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
    return @($elements | Where-Object {
        try { -not $_.Current.IsOffscreen } catch { $false }
    })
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

function Get-Composer {
    param($Window)
    $condition = New-Object System.Windows.Automation.AndCondition(
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Edit
        )),
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::NameProperty,
            'Prompt'
        ))
    )
    return $Window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition) |
        Where-Object { -not $_.Current.IsOffscreen } |
        Select-Object -First 1
}

function Get-ActiveSessionElement {
    param($Window)
    $visible = Get-VisibleElements -Window $Window
    foreach ($element in $visible) {
        try {
            if ($element.Current.ControlType -ne [System.Windows.Automation.ControlType]::TabItem) { continue }
            if ([string]::IsNullOrWhiteSpace($element.Current.Name)) { continue }
            $patterns = @($element.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName }) -join ','
            if ($patterns -notmatch 'SelectionItemPattern') { continue }
            $pattern = $element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
            if ($pattern.Current.IsSelected) { return $element }
        }
        catch {
        }
    }
    foreach ($element in $visible) {
        try {
            if ($element.Current.ClassName -like '*session-title-rename*' -and
                -not [string]::IsNullOrWhiteSpace($element.Current.Name)) {
                return $element
            }
        }
        catch {
        }
    }
    return $null
}

function Get-ActiveProjectName {
    param($Window, $SessionElement)
    if ($null -eq $SessionElement) { return '' }
    if ($SessionElement.Current.ControlType -eq [System.Windows.Automation.ControlType]::TabItem) { return '' }
    $titleRect = $SessionElement.Current.BoundingRectangle
    $buttons = Get-VisibleElements -Window $Window | Where-Object {
        try {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            -not [string]::IsNullOrWhiteSpace($_.Current.Name) -and
            $_.Current.BoundingRectangle.Left -lt $titleRect.Left -and
            [Math]::Abs($_.Current.BoundingRectangle.Top - $titleRect.Top) -lt 16
        }
        catch { $false }
    }
    $project = $buttons | Where-Object {
        $patterns = @($_.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName })
        $patterns -match 'ExpandCollapsePattern'
    } | Sort-Object { $_.Current.BoundingRectangle.Left } -Descending | Select-Object -First 1
    if ($null -eq $project) { return '' }
    return $project.Current.Name
}

function Test-EmptyText {
    param([string]$Text)
    if ($null -eq $Text) { return $true }
    $normalized = $Text -replace '[\u200B-\u200D\uFEFF]', ''
    return [string]::IsNullOrWhiteSpace($normalized)
}

function Get-ComposerValue {
    param($Composer)
    if ($null -eq $Composer) { return '' }
    $pattern = $Composer.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $value = [string]$pattern.Current.Value
    if (Test-EmptyText -Text $value) { return '' }
    return $value
}

function Test-Working {
    param($Window)
    return $null -ne (Get-VisibleElements -Window $Window | Where-Object {
        try {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            ($_.Current.Name -eq 'Stop' -or $_.Current.Name -like 'Press Ctrl+B*')
        }
        catch { $false }
    } | Select-Object -First 1)
}

function Invoke-Control {
    param($Element)
    $patterns = @($Element.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName })
    if ($patterns -match 'InvokePattern') {
        $Element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
    elseif ($patterns -match 'SelectionItemPattern') {
        $Element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
    }
    elseif ($patterns -match 'ExpandCollapsePattern') {
        $pattern = $Element.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
        if ($pattern.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed) {
            $pattern.Expand()
        }
    }
    elseif ($patterns -match 'TogglePattern') {
        $Element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
    }
    else {
        throw "The control '$($Element.Current.Name)' cannot be invoked."
    }
    Start-Sleep -Milliseconds 350
}

function Get-SessionRows {
    param($Window)
    return @(Get-VisibleElements -Window $Window | Where-Object {
        try {
            if ($_.Current.ControlType -ne [System.Windows.Automation.ControlType]::ListItem) { return $false }
            if ([string]::IsNullOrWhiteSpace($_.Current.Name)) { return $false }
            return $true
        }
        catch { $false }
    })
}

function Get-VisibleTabs {
    param($Window)
    return @(Get-VisibleElements -Window $Window | Where-Object {
        try {
            if ($_.Current.ControlType -eq [System.Windows.Automation.ControlType]::TabItem) {
                return -not [string]::IsNullOrWhiteSpace($_.Current.Name)
            }
            return (
                $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Hyperlink -and
                $_.Current.ClassName -like '*flex h-full*' -and
                $_.Current.Name -notmatch 'Close tab' -and
                -not [string]::IsNullOrWhiteSpace($_.Current.Name)
            )
        }
        catch { $false }
    })
}

function Send-TextToFocusedControl {
    param([string]$Text)
    $oldClipboard = $null
    try {
        if ([System.Windows.Forms.Clipboard]::ContainsText()) {
            $oldClipboard = [System.Windows.Forms.Clipboard]::GetText()
        }
    }
    catch {
    }

    try {
        [System.Windows.Forms.Clipboard]::SetText($Text)
        [System.Windows.Forms.SendKeys]::SendWait('^a')
        Start-Sleep -Milliseconds 80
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
}

function Select-SessionRow {
    param($Window, [string]$Query)
    $rows = Get-SessionRows -Window $Window
    $matches = @($rows | Where-Object {
        try { $_.Current.Name -match [regex]::Escape($Query) } catch { $false }
    })
    if ($matches.Count -eq 0) {
        return @{ ok = $false; code = 'not_found'; message = "No OpenCode session matching '$Query' was visible." }
    }
    if ($matches.Count -gt 1) {
        return @{
            ok = $false
            code = 'ambiguous'
            message = "Multiple OpenCode sessions match '$Query'."
            candidates = @($matches | ForEach-Object { $_.Current.Name })
        }
    }
    $row = $matches[0]
    Invoke-Control -Element $row
    Start-Sleep -Milliseconds 1200
    return @{ ok = $true; row = $row }
}

function Open-Session {
    param($Window, $Process, [string]$Query)

    # Already active: do not disturb the current session or open a search palette.
    $title = Get-ActiveSessionElement -Window $Window
    if ($null -ne $title -and $title.Current.Name -match [regex]::Escape($Query)) {
        return @{ ok = $true; session = $title.Current.Name; alreadyOpen = $true }
    }

    # Already open in a tab: switch to that tab instead of searching.
    $tabs = Get-VisibleTabs -Window $Window
    $tabMatches = @($tabs | Where-Object {
        try { $_.Current.Name -match [regex]::Escape($Query) } catch { $false }
    })
    if ($tabMatches.Count -eq 1) {
        Invoke-Control -Element $tabMatches[0]
        Start-Sleep -Milliseconds 1000
        $title = Get-ActiveSessionElement -Window $Window
        if ($null -ne $title -and $title.Current.Name -match [regex]::Escape($Query)) {
            return @{ ok = $true; session = $title.Current.Name; alreadyOpen = $true }
        }
        return @{ ok = $false; code = 'verification'; message = 'OpenCode did not activate the matching tab.' }
    }
    if ($tabMatches.Count -gt 1) {
        return @{
            ok = $false
            code = 'ambiguous'
            message = "Multiple open OpenCode tabs match '$Query'."
            candidates = @($tabMatches | ForEach-Object { $_.Current.Name })
        }
    }

    $searchButton = Get-VisibleElements -Window $Window | Where-Object {
        try {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            $_.Current.Name -eq 'Search sessions'
        }
        catch { $false }
    } | Select-Object -First 1
    if ($null -eq $searchButton) { throw 'OpenCode session search was not found.' }
    Invoke-Control -Element $searchButton
    Start-Sleep -Milliseconds 900

    # The recent list may already contain the target.
    $match = Select-SessionRow -Window $Window -Query $Query
    if (-not $match.ok -and $match.code -eq 'not_found') {
        # Search the full history by typing into the palette.
        Focus-OpenCode -Process $Process
        Send-TextToFocusedControl -Text $Query
        $match = Select-SessionRow -Window $Window -Query $Query
    }
    if (-not $match.ok) { return $match }

    $title = Get-ActiveSessionElement -Window $Window
    if ($null -eq $title) {
        return @{ ok = $false; code = 'verification'; message = 'OpenCode did not expose the active session after switching.' }
    }
    if ($title.Current.Name -notmatch [regex]::Escape($Query)) {
        return @{
            ok = $false
            code = 'verification'
            message = "OpenCode switched, but the active session is '$($title.Current.Name)', not '$Query'."
        }
    }
    return @{ ok = $true; session = $title.Current.Name }
}

function Open-Project {
    param($Window, $Process, [string]$Query)

    $activeTitle = Get-ActiveSessionElement -Window $Window
    $activeProject = Get-ActiveProjectName -Window $Window -SessionElement $activeTitle
    if ($activeProject -match [regex]::Escape($Query)) {
        return @{
            ok = $true
            project = $activeProject
            session = if ($null -ne $activeTitle) { $activeTitle.Current.Name } else { '' }
            alreadyOpen = $true
        }
    }

    $homeButton = Get-VisibleElements -Window $Window | Where-Object {
        try {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            $_.Current.Name -eq 'Home'
        }
        catch { $false }
    } | Select-Object -First 1
    if ($null -eq $homeButton) { throw 'OpenCode Home was not found.' }

    $toggle = $homeButton.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    if ($toggle.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::On) {
        $toggle.Toggle()
        Start-Sleep -Milliseconds 900
    }

    # Prefer the project's most recent session; it gives a verifiable active project.
    $sessionRows = @(Get-VisibleElements -Window $Window | Where-Object {
        try {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            $_.Current.ClassName -like '*h-10*' -and
            $_.Current.BoundingRectangle.Left -gt 650 -and
            $_.Current.Name -match "(^|\s)$([regex]::Escape($Query))(\s|$)"
        }
        catch { $false }
    })
    if ($sessionRows.Count -gt 0) {
        Invoke-Control -Element $sessionRows[0]
        Start-Sleep -Milliseconds 1200
        $title = Get-ActiveSessionElement -Window $Window
        $project = Get-ActiveProjectName -Window $Window -SessionElement $title
        if ($null -ne $title -and $project -match [regex]::Escape($Query)) {
            return @{ ok = $true; project = $project; session = $title.Current.Name }
        }
        return @{
            ok = $false
            code = 'verification'
            message = "OpenCode did not open a session in '$Query'."
        }
    }

    # No recent session: select the project row, then create a session in it.
    $ignored = @('New session', 'More options', 'Add project', 'Settings', 'Help', 'Home', 'Search sessions', 'OpenCode menu')
    $projects = @(Get-VisibleElements -Window $Window | Where-Object {
        try {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            -not [string]::IsNullOrWhiteSpace($_.Current.Name) -and
            $_.Current.BoundingRectangle.Left -lt 650 -and
            $ignored -notcontains $_.Current.Name -and
            $_.Current.Name -match "(^|\s)$([regex]::Escape($Query))$"
        }
        catch { $false }
    })
    if ($projects.Count -eq 0) {
        return @{ ok = $false; code = 'not_found'; message = "No OpenCode project matching '$Query' was visible." }
    }
    if ($projects.Count -gt 1) {
        return @{
            ok = $false
            code = 'ambiguous'
            message = "Multiple OpenCode projects match '$Query'."
            candidates = @($projects | ForEach-Object { $_.Current.Name })
        }
    }

    $projectRow = $projects[0]
    $rowY = $projectRow.Current.BoundingRectangle.Top
    Invoke-Control -Element $projectRow
    Start-Sleep -Milliseconds 500

    $newSession = Get-VisibleElements -Window $Window | Where-Object {
        try {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            $_.Current.Name -eq 'New session' -and
            $_.Current.BoundingRectangle.Left -lt 650 -and
            [Math]::Abs($_.Current.BoundingRectangle.Top - $rowY) -lt 35
        }
        catch { $false }
    } | Select-Object -First 1
    if ($null -eq $newSession) {
        return @{
            ok = $false
            code = 'not_found'
            message = "The '$Query' project has no recent session and its New session button was not found."
        }
    }

    Invoke-Control -Element $newSession
    Start-Sleep -Milliseconds 1200
    $title = Get-ActiveSessionElement -Window $Window
    $project = Get-ActiveProjectName -Window $Window -SessionElement $title
    if ($null -eq $title -or $project -notmatch [regex]::Escape($Query)) {
        return @{
            ok = $false
            code = 'verification'
            message = "OpenCode did not open a new session in '$Query'."
        }
    }
    return @{ ok = $true; project = $project; session = $title.Current.Name }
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

    if ($Mode -eq 'status') {
        $title = Get-ActiveSessionElement -Window $window
        if ($null -eq $title) { throw 'OpenCode does not have an active session.' }
        $composer = Get-Composer -Window $window
        Write-Result @{
            ok = $true
            session = $title.Current.Name
            project = Get-ActiveProjectName -Window $window -SessionElement $title
            draft = Get-ComposerValue -Composer $composer
            working = Test-Working -Window $window
        }
        exit 0
    }

    if ($Mode -eq 'open-session') {
        $query = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($QueryBase64)).Trim()
        if ([string]::IsNullOrWhiteSpace($query)) { throw 'The session name is empty.' }

        $result = Open-Session -Window $window -Process $process -Query $query
        if ($result.ok) {
            $result.project = Get-ActiveProjectName -Window $window -SessionElement (Get-ActiveSessionElement -Window $window)
        }
        Write-Result $result
        exit 0
    }

    if ($Mode -eq 'open-project') {
        $query = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($QueryBase64)).Trim()
        if ([string]::IsNullOrWhiteSpace($query)) { throw 'The project name is empty.' }
        $result = Open-Project -Window $window -Process $process -Query $query
        Write-Result $result
        exit 0
    }

    if ($Mode -eq 'clear-draft') {
        $composer = Get-Composer -Window $window
        if ($null -eq $composer) { throw 'OpenCode prompt composer was not found.' }
        $valuePattern = $composer.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $valuePattern.SetValue('')
        Start-Sleep -Milliseconds 250
        if (-not (Test-EmptyText -Text $valuePattern.Current.Value)) {
            throw 'OpenCode did not clear the existing draft.'
        }
        Write-Result @{ ok = $true }
        exit 0
    }

    # send
    Focus-OpenCode -Process $process
    $composer = Get-Composer -Window $window
    if ($null -eq $composer) { throw 'OpenCode prompt composer was not found.' }

    $valuePattern = $composer.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    if (-not (Test-EmptyText -Text $valuePattern.Current.Value)) {
        if (-not $ClearDraft) {
            Write-Result @{
                ok = $false
                code = 'draft'
                message = 'OpenCode already has a draft. Say "clear the draft and send this to OpenCode" if you want Jarvis to replace it.'
            }
            exit 0
        }
        $valuePattern.SetValue('')
        Start-Sleep -Milliseconds 250
        if (-not (Test-EmptyText -Text $valuePattern.Current.Value)) {
            throw 'OpenCode did not clear the existing draft; nothing was sent.'
        }
    }

    $message = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($MessageBase64)).Trim()
    if ([string]::IsNullOrWhiteSpace($message)) { throw 'The prompt is empty.' }

    $oldClipboard = $null
    try {
        if ([System.Windows.Forms.Clipboard]::ContainsText()) {
            $oldClipboard = [System.Windows.Forms.Clipboard]::GetText()
        }
    }
    catch {
    }

    try {
        [System.Windows.Forms.Clipboard]::SetText($message)
        $composer.SetFocus()
        Start-Sleep -Milliseconds 150
        [System.Windows.Forms.SendKeys]::SendWait('^a')
        Start-Sleep -Milliseconds 80
        [System.Windows.Forms.SendKeys]::SendWait('^v')
        Start-Sleep -Milliseconds 450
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

    $inserted = Get-ComposerValue -Composer $composer
    if ($inserted.Trim() -ne $message) {
        $valuePattern.SetValue('')
        throw 'OpenCode did not accept the pasted prompt; nothing was sent.'
    }

    $sendButton = Get-VisibleElements -Window $window | Where-Object {
        try {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            $_.Current.Name -eq 'Send'
        }
        catch { $false }
    } | Select-Object -First 1

    if ($null -ne $sendButton -and $sendButton.Current.IsEnabled) {
        try {
            Invoke-Control -Element $sendButton
        }
        catch {
            $composer.SetFocus()
            [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
        }
    }
    else {
        $composer.SetFocus()
        [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    }
    Start-Sleep -Milliseconds 1200

    if (-not (Test-EmptyText -Text $valuePattern.Current.Value)) {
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
