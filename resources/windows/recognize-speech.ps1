param([switch]$Probe)

$ErrorActionPreference = 'Stop'
$engine = $null
$stream = $null

try {
    Add-Type -AssemblyName System.Speech

    if ($Probe) {
        $recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | Select-Object -First 1
        if ($null -eq $recognizer) {
            [Console]::Error.WriteLine('No Windows desktop speech recognizer is installed.')
            exit 2
        }
        [pscustomobject]@{
            culture = $recognizer.Culture.Name
            description = $recognizer.Description
        } | ConvertTo-Json -Compress
        exit 0
    }

    $base64 = [Console]::In.ReadToEnd()
    $bytes = [Convert]::FromBase64String($base64)
    $stream = [System.IO.MemoryStream]::new($bytes)
    $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine
    $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
    $engine.SetInputToWaveStream($stream)
    $result = $engine.Recognize()

    [pscustomobject]@{
        text = if ($null -eq $result) { '' } else { $result.Text }
        confidence = if ($null -eq $result) { 0 } else { $result.Confidence }
    } | ConvertTo-Json -Compress
    exit 0
}
catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
finally {
    if ($null -ne $engine) { $engine.Dispose() }
    if ($null -ne $stream) { $stream.Dispose() }
}
