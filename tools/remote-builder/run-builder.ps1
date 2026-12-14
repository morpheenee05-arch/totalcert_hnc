# Remote My Build agent - runs on your Windows PC.
# Polls the panel, runs build-client.ps1 locally, uploads the exe. No prompts.
#
# Usage:
#   1) Copy builder.env.example to builder.env and fill PANEL_URL / BUILDER_TOKEN / REPO_ROOT
#   2) powershell -NoProfile -ExecutionPolicy Bypass -File .\run-builder.ps1
#
$ErrorActionPreference = "Stop"
$AgentRoot = $PSScriptRoot
$EnvFile = Join-Path $AgentRoot "builder.env"

function Load-EnvFile([string]$path) {
    if (-not (Test-Path $path)) { return }
    Get-Content $path -Encoding UTF8 | ForEach-Object {
        $line = $_.Trim()
        if (-not $line -or $line.StartsWith("#")) { return }
        $eq = $line.IndexOf("=")
        if ($eq -le 0) { return }
        $key = $line.Substring(0, $eq).Trim()
        $val = $line.Substring($eq + 1).Trim()
        if (
            ($val.StartsWith('"') -and $val.EndsWith('"')) -or
            ($val.StartsWith("'") -and $val.EndsWith("'"))
        ) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        Set-Item -Path "Env:$key" -Value $val
    }
}

Load-EnvFile $EnvFile

$PanelUrl = [string]$env:PANEL_URL
$Token = [string]$env:BUILDER_TOKEN
$RepoRoot = [string]$env:REPO_ROOT
if ($PanelUrl) { $PanelUrl = $PanelUrl.Trim().TrimEnd("/") } else { $PanelUrl = "" }
if ($Token) { $Token = $Token.Trim() } else { $Token = "" }
if ($RepoRoot) { $RepoRoot = $RepoRoot.Trim() } else { $RepoRoot = "" }
$BuilderName = if ($env:BUILDER_NAME) { $env:BUILDER_NAME.Trim() } else { $env:COMPUTERNAME }
$PollSec = 5
if ($env:POLL_SEC -match '^\d+$') { $PollSec = [int]$env:POLL_SEC }

if (-not $PanelUrl) { throw "PANEL_URL missing - set in builder.env" }
if ($Token.Length -lt 16) { throw "BUILDER_TOKEN missing or too short (need 16+) - set in builder.env" }
if (-not $RepoRoot -or -not (Test-Path (Join-Path $RepoRoot "build-client.ps1"))) {
    throw "REPO_ROOT invalid - must contain build-client.ps1: $RepoRoot"
}

# Must match cloudflare/src/server/constants.ts ADMIN_BASE + /totalcontrol/api/builder
$AdminBase = if ($env:ADMIN_BASE) { $env:ADMIN_BASE.Trim().TrimEnd("/") } else { "/81038-3818nf-3fhaf" }
if (-not $AdminBase.StartsWith("/")) { $AdminBase = "/$AdminBase" }
$ApiBase = "$PanelUrl$AdminBase/totalcontrol/api/builder"

function Write-Agent([string]$msg) {
    $ts = Get-Date -Format "HH:mm:ss"
    Write-Host "[$ts] $msg"
}

function Invoke-BuilderApi {
    param(
        [string]$Method,
        [string]$Url,
        [object]$Body = $null,
        [hashtable]$ExtraHeaders = @{},
        [byte[]]$RawBody = $null,
        [string]$ContentType = $null
    )
    $hdr = @{ Authorization = "Bearer $Token" }
    foreach ($k in $ExtraHeaders.Keys) { $hdr[$k] = $ExtraHeaders[$k] }
    $params = @{
        Method = $Method
        Uri = $Url
        Headers = $hdr
        TimeoutSec = 600
    }
    if ($null -ne $RawBody) {
        $params.Body = $RawBody
        if ($ContentType) { $params.ContentType = $ContentType }
        else { $params.ContentType = "application/octet-stream" }
    } elseif ($null -ne $Body) {
        $params.Body = ($Body | ConvertTo-Json -Compress -Depth 6)
        $params.ContentType = "application/json"
    }
    return Invoke-RestMethod @params
}

function Send-Log([string]$JobId, [string]$Chunk) {
    if ([string]::IsNullOrWhiteSpace($Chunk)) { return }
    try {
        Invoke-BuilderApi -Method POST -Url "$ApiBase/$JobId/log" -Body @{ chunk = $Chunk } | Out-Null
    } catch {
        Write-Agent "log upload warn: $($_.Exception.Message)"
    }
}

function Sign-ExeIfConfigured([string]$ExePath) {
    $pfx = [string]$env:SIGN_PFX
    if ($pfx) { $pfx = $pfx.Trim() } else { $pfx = "" }
    if (-not $pfx) {
        Write-Agent "sign: skipped (no SIGN_PFX)"
        return
    }
    if (-not (Test-Path $pfx)) { throw "SIGN_PFX not found: $pfx" }
    $signtool = [string]$env:SIGNTOOL
    if ($signtool) { $signtool = $signtool.Trim() } else { $signtool = "" }
    if (-not $signtool) {
        $candidates = @(
            "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe",
            "${env:ProgramFiles}\Windows Kits\10\bin\*\x64\signtool.exe"
        )
        foreach ($pat in $candidates) {
            $hit = Get-Item $pat -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
            if ($hit) { $signtool = $hit.FullName; break }
        }
    }
    if (-not $signtool -or -not (Test-Path $signtool)) {
        throw "signtool.exe not found - install Windows SDK or set SIGNTOOL="
    }
    $pwd = [string]$env:SIGN_PFX_PASSWORD
    $signArgs = @(
        "sign", "/fd", "SHA256", "/td", "SHA256",
        "/tr", "http://timestamp.digicert.com",
        "/f", $pfx
    )
    if ($pwd) { $signArgs += @("/p", $pwd) }
    $signArgs += $ExePath
    Write-Agent "sign: $signtool $($signArgs -join ' ')"
    & $signtool @signArgs
    if ($LASTEXITCODE -ne 0) { throw "signtool failed exit=$LASTEXITCODE" }
    Write-Agent "sign: OK"
}

function Invoke-OneBuild($Job) {
    $jobId = $Job.id
    $name = [IO.Path]::GetFileNameWithoutExtension($Job.filename)
    $work = Join-Path $env:TEMP "jb-remote-build-$jobId"
    $outDir = Join-Path $work "out"
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
    Send-Log $jobId "[agent] $BuilderName claimed job - building on PC"
    Write-Agent "BUILD start job=$jobId file=$($Job.filename)"

    $script = Join-Path $RepoRoot "build-client.ps1"
    $psiArgs = @(
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $script,
        "-Server", $Job.panelUrl,
        "-Out", $outDir,
        "-Name", $name,
        "-SkipApiServer"
    )
    if ($Job.ownerKey) {
        $psiArgs += @("-OwnerId", $Job.ownerKey)
    }

    $logFile = Join-Path $work "build.log"
    $p = Start-Process -FilePath "powershell.exe" -ArgumentList $psiArgs `
        -WorkingDirectory $RepoRoot -PassThru -NoNewWindow `
        -RedirectStandardOutput $logFile -RedirectStandardError "$logFile.err"

    $lastSent = 0
    $lastBeat = Get-Date
    while (-not $p.HasExited) {
        Start-Sleep -Seconds 2
        # Keep panel "builder online" + refresh remote job timeout while cargo runs
        if (((Get-Date) - $lastBeat).TotalSeconds -ge 20) {
            $lastBeat = Get-Date
            try {
                Invoke-BuilderApi -Method POST -Url "$ApiBase/heartbeat" -Body @{ name = $BuilderName } | Out-Null
                Send-Log $jobId "[agent] still building…"
            } catch {
                Write-Agent "heartbeat warn: $($_.Exception.Message)"
            }
        }
        if (Test-Path $logFile) {
            $all = Get-Content $logFile -Raw -ErrorAction SilentlyContinue
            if ($all -and $all.Length -gt $lastSent) {
                $chunk = $all.Substring($lastSent)
                $lastSent = $all.Length
                Send-Log $jobId $chunk
            }
        }
    }
    if (Test-Path "$logFile.err") {
        $errTail = Get-Content "$logFile.err" -Raw -ErrorAction SilentlyContinue
        if ($errTail) { Send-Log $jobId $errTail }
    }
    if (Test-Path $logFile) {
        $all = Get-Content $logFile -Raw -ErrorAction SilentlyContinue
        if ($all -and $all.Length -gt $lastSent) {
            Send-Log $jobId $all.Substring($lastSent)
        }
    }

    $exe = Join-Path $outDir $Job.filename
    if (-not (Test-Path $exe)) {
        $any = Get-ChildItem $outDir -Filter *.exe -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($any) { $exe = $any.FullName }
    }

    if ($p.ExitCode -ne 0 -or -not (Test-Path $exe)) {
        $msg = "local build failed exit=$($p.ExitCode) exe=$exe"
        Write-Agent $msg
        try {
            Invoke-BuilderApi -Method POST -Url "$ApiBase/$jobId/fail" -Body @{
                error = $msg
                exitCode = $p.ExitCode
            } | Out-Null
        } catch {
            Write-Agent "fail report error: $($_.Exception.Message)"
        }
        return
    }

    try {
        Sign-ExeIfConfigured $exe
    } catch {
        $msg = "sign failed: $($_.Exception.Message)"
        Write-Agent $msg
        try {
            Invoke-BuilderApi -Method POST -Url "$ApiBase/$jobId/fail" -Body @{
                error = $msg
                exitCode = $p.ExitCode
            } | Out-Null
        } catch { }
        return
    }

    # Re-read after short settle — AV may still be scanning
    Start-Sleep -Seconds 1
    $bytes = $null
    for ($ri = 1; $ri -le 8; $ri++) {
        try {
            $bytes = [IO.File]::ReadAllBytes($exe)
            if ($bytes.Length -ge 1000000 -and $bytes[0] -eq 0x4D -and $bytes[1] -eq 0x5A) { break }
            $bytes = $null
        } catch { $bytes = $null }
        Start-Sleep -Seconds 1
    }
    if (-not $bytes) {
        $msg = "local exe invalid/unreadable after build: $exe"
        Write-Agent $msg
        try {
            Invoke-BuilderApi -Method POST -Url "$ApiBase/$jobId/fail" -Body @{
                error = $msg
                exitCode = $p.ExitCode
            } | Out-Null
        } catch { }
        return
    }
    $fname = [IO.Path]::GetFileName($exe)
    Write-Agent "UPLOAD $fname ($($bytes.Length) bytes)"
    $url = "$ApiBase/$jobId/artifact?filename=$([uri]::EscapeDataString($fname))"
    $uploaded = $false
    $lastErr = ""
    for ($attempt = 1; $attempt -le 10; $attempt++) {
        try {
            $resp = Invoke-BuilderApi -Method POST -Url $url -RawBody $bytes `
                -ExtraHeaders @{ "X-Filename" = $fname } `
                -ContentType "application/octet-stream"
            if (-not $resp -or [int]$resp.size -lt 1000000) {
                throw "panel rejected or returned bad size: $($resp | ConvertTo-Json -Compress)"
            }
            if ([int]$resp.size -ne $bytes.Length) {
                throw "size mismatch local=$($bytes.Length) panel=$($resp.size)"
            }
            Write-Agent "DONE $($resp.filename) size=$($resp.size) (attempt $attempt)"
            Send-Log $jobId "[agent] uploaded OK size=$($resp.size)"
            $uploaded = $true
            break
        } catch {
            $lastErr = $_.Exception.Message
            Write-Agent "upload attempt $attempt/10 failed: $lastErr"
            Start-Sleep -Seconds ([Math]::Min(45, 3 * $attempt))
            # Re-read file in case AV rewrote it
            try {
                $again = [IO.File]::ReadAllBytes($exe)
                if ($again.Length -ge 1000000 -and $again[0] -eq 0x4D -and $again[1] -eq 0x5A) {
                    $bytes = $again
                }
            } catch { }
        }
    }
    if (-not $uploaded) {
        try {
            Invoke-BuilderApi -Method POST -Url "$ApiBase/$jobId/fail" -Body @{
                error = "upload failed after retries: $lastErr"
            } | Out-Null
        } catch { }
    }
    # Keep work dir a bit if upload failed so admin can grab the exe manually
    if ($uploaded) {
        try { Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue } catch { }
    } else {
        Write-Agent "KEEP $work (upload failed — exe still there)"
    }
}

Write-Agent "Remote builder starting"
Write-Agent "panel=$PanelUrl repo=$RepoRoot name=$BuilderName"
Write-Agent "Press Ctrl+C to stop. Jobs build automatically."

while ($true) {
    try {
        Invoke-BuilderApi -Method POST -Url "$ApiBase/heartbeat" -Body @{ name = $BuilderName } | Out-Null
        $claim = Invoke-BuilderApi -Method POST -Url "$ApiBase/claim" -Body @{ name = $BuilderName }
        if ($claim.job) {
            Invoke-OneBuild $claim.job
        }
    } catch {
        Write-Agent "poll error: $($_.Exception.Message)"
    }
    Start-Sleep -Seconds $PollSec
}
