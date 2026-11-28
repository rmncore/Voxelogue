param(
    [Parameter(Mandatory = $true)][string]$InputPath,
    [Parameter(Mandatory = $true)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$lines = Get-Content -LiteralPath $InputPath -Raw -Encoding UTF8 | ConvertFrom-Json
$synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
    foreach ($line in $lines) {
        $voice = $synth.GetInstalledVoices() | Where-Object {
            $_.Enabled -and (!$line.voice -or $_.VoiceInfo.Name -eq $line.voice)
        } | Select-Object -First 1
        if (!$voice) { throw "Installed SAPI voice unavailable: $($line.voice)" }
        $synth.SelectVoice($voice.VoiceInfo.Name)
        $synth.Rate = $line.rate
        $synth.SetOutputToWaveFile((Join-Path $OutputDirectory $line.file))
        $synth.Speak($line.text)
        $synth.SetOutputToNull()
    }
} finally {
    $synth.Dispose()
}
