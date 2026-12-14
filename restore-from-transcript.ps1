# Reconstruct RustNative files from Cursor agent transcript (Write + StrReplace only).
$ErrorActionPreference = "Stop"
$TranscriptPath = "C:\Users\konon\.cursor\projects\c-Users-konon-Desktop-RustNative\agent-transcripts\5adf64e3-888b-409f-ad95-e10ebd1ef2bb\5adf64e3-888b-409f-ad95-e10ebd1ef2bb.jsonl"
$Root = "C:\Users\konon\Desktop\RustNative"
$files = @{}
$writes = 0
$replaces = 0
$skippedReplace = 0

function Normalize-ProjectPath([string]$p) {
    if ([string]::IsNullOrWhiteSpace($p)) { return $null }
    $p = $p.Trim()
    if ($p -match '(?i)RustNative[\\/](.+)$') {
        return (Join-Path $Root ($matches[1] -replace '/', '\'))
    }
    if ($p.StartsWith($Root, [StringComparison]::OrdinalIgnoreCase)) {
        return $p
    }
    return $null
}

function Replace-First([string]$text, [string]$old, [string]$new, [bool]$all) {
    if ($all) {
        return $text.Replace($old, $new)
    }
    $idx = $text.IndexOf($old, [StringComparison]::Ordinal)
    if ($idx -lt 0) { return $null }
    return $text.Substring(0, $idx) + $new + $text.Substring($idx + $old.Length)
}

Get-Content -LiteralPath $TranscriptPath -Encoding UTF8 | ForEach-Object {
    $line = $_
    if (-not $line.TrimStart().StartsWith("{")) { return }
    try {
        $obj = $line | ConvertFrom-Json -Depth 64
    }
    catch {
        return
    }
    if ($obj.role -ne "assistant") { return }
    $content = $obj.message.content
    if (-not $content) { return }
    foreach ($item in $content) {
        if ($item.type -ne "tool_use") { continue }
        $name = $item.name
        $inp = $item.input
        if (-not $inp) { continue }

        if ($name -eq "Write") {
            $path = Normalize-ProjectPath $inp.path
            if (-not $path) { continue }
            $files[$path] = [string]$inp.contents
            $writes++
            continue
        }

        if ($name -eq "StrReplace") {
            $path = Normalize-ProjectPath $inp.path
            if (-not $path) { continue }
            $old = [string]$inp.old_string
            $new = [string]$inp.new_string
            $all = $false
            if ($inp.PSObject.Properties.Name -contains "replace_all") {
                $all = [bool]$inp.replace_all
            }
            $text = $null
            if ($files.ContainsKey($path)) {
                $text = $files[$path]
            }
            elseif (Test-Path -LiteralPath $path) {
                $text = [System.IO.File]::ReadAllText($path)
            }
            if ($null -eq $text) {
                $skippedReplace++
                continue
            }
            $updated = Replace-First $text $old $new $all
            if ($null -eq $updated) {
                $skippedReplace++
                continue
            }
            $files[$path] = $updated
            $replaces++
        }
    }
}

foreach ($path in $files.Keys) {
    $dir = Split-Path -Parent $path
    if ($dir -and -not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $enc = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($path, $files[$path], $enc)
}

Write-Host "Restored files: $($files.Count) (Write ops: $writes, StrReplace ok: $replaces, StrReplace skipped: $skippedReplace)"
Write-Host "Root: $Root"