<#
.SYNOPSIS
  Build jbootstrap.exe with a baked-in API server URL (and optional HTTP proxy / OwnerId).

.EXAMPLE
  .\build-client.ps1 -Server http://127.0.0.1:9090

.EXAMPLE
  .\build-client.ps1 -Server https://panel.example.com -OwnerId <32hex>

.EXAMPLE
  # Template for TotalControl self-serve builds (upload to super-admin)
  .\build-client.ps1 -Template -Out dist -Name agent-template

.EXAMPLE
  .\build-client.ps1 -Server https://panel.example.com -Proxy "user:pass@host:port"
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory = $false, Position = 0)]
    [Alias("Api", "Url")]
    [string]$Server = "",

    [Alias("O")]
    [string]$Out = "dist",

    [Alias("N")]
    [string]$Name = "jbootstrap",

    [ValidateRange(1, 3600)]
    [int]$Heartbeat = 2,

    # HTTP proxy: user:pass@host:port  (empty / omit = direct)
    [Alias("P")]
    [string]$Proxy = "",

    # TotalControl owner key (32 hex) - binds agents to one operator
    [Alias("Owner", "OwnerKey")]
    [string]$OwnerId = "",

    # Build placeholder template (optional / legacy)
    [switch]$Template,

    # cargo --target (e.g. x86_64-pc-windows-gnu when building on Linux)
    [string]$Target = "",

    [switch]$SkipApiServer,

    [switch]$OpenFolder
)

$ErrorActionPreference = "Stop"
# PowerShell 7+: cargo/javac write progress to stderr — don't treat as terminating errors.
if (Get-Variable -Name PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
    $PSNativeCommandUseErrorActionPreference = $false
}
$Root = $PSScriptRoot
Set-Location $Root

# Fixed markers - must match ApiConfig.java / agent_build.rs / agent-build.ts
$script:MARKER_OWNER = "JB_OWNER_ID_PLACEHOLDER_00000001"   # 32
$script:MARKER_TAG   = "JB_BUILD_TAGXXXX"                   # 16
$script:MARKER_BASE  = "https://JB_BASE_URL_PLACEHOLDER" + ("_" * (128 - "https://JB_BASE_URL_PLACEHOLDER".Length))
$script:MARKER_PROXY = " " * 128

if ([string]::IsNullOrWhiteSpace($Proxy) -and -not [string]::IsNullOrWhiteSpace($env:JB_BUILD_PROXY)) {
    $Proxy = $env:JB_BUILD_PROXY.Trim()
}
if ([string]::IsNullOrWhiteSpace($OwnerId) -and -not [string]::IsNullOrWhiteSpace($env:JB_BUILD_OWNER)) {
    $OwnerId = $env:JB_BUILD_OWNER.Trim()
}
$OwnerId = ($OwnerId -replace '[^a-fA-F0-9]', '').ToLowerInvariant()
if ($OwnerId.Length -gt 32) { $OwnerId = $OwnerId.Substring(0, 32) }

function Read-LogDelta([string]$Path, [ref]$Pos) {
    # Read only new bytes (share with writer). Never load whole cargo log into the pipe.
    if (-not (Test-Path -LiteralPath $Path)) { return @() }
    try {
        $fs = [System.IO.File]::Open(
            $Path,
            [System.IO.FileMode]::Open,
            [System.IO.FileAccess]::Read,
            [System.IO.FileShare]::ReadWrite
        )
        try {
            if ($fs.Length -lt $Pos.Value) { $Pos.Value = 0 }
            $fs.Position = $Pos.Value
            $sr = New-Object System.IO.StreamReader($fs, [Text.Encoding]::UTF8, $true, 4096, $true)
            $chunk = $sr.ReadToEnd()
            $Pos.Value = $fs.Position
            if ([string]::IsNullOrEmpty($chunk)) { return @() }
            return @($chunk -split "`r?`n" | Where-Object { $_ -ne "" })
        } finally {
            $fs.Dispose()
        }
    } catch {
        return @()
    }
}

function Invoke-Native([string]$FilePath, [string[]]$ArgumentList, [string]$WorkDir = $Root) {
    # CRITICAL: never attach cargo to the panel pipe and never dump the full cargo log.
    # Dumping megabytes via Write-Host after -Wait deadlocks the pipe → copy step never runs
    # even though target/release/jbootstrap.exe is already built.
    $tag = [guid]::NewGuid().ToString("n").Substring(0, 8)
    $outLog = Join-Path $env:TEMP ("jb-native-$tag.out.log")
    $errLog = Join-Path $env:TEMP ("jb-native-$tag.err.log")
    $null = New-Item -Path $outLog -ItemType File -Force -ErrorAction SilentlyContinue
    $null = New-Item -Path $errLog -ItemType File -Force -ErrorAction SilentlyContinue
    $procName = Split-Path -Leaf $FilePath
    $outPos = [int64]0
    $errPos = [int64]0
    $keepRe = [regex]'(?i)Finished|error\[|error:|FAILED|panic|Compiling jbootstrap|Linking|warning:\s*jbootstrap|native-exit'
    try {
        $p = Start-Process -FilePath $FilePath `
            -ArgumentList $ArgumentList `
            -WorkingDirectory $WorkDir `
            -NoNewWindow `
            -PassThru `
            -RedirectStandardOutput $outLog `
            -RedirectStandardError $errLog
        if (-not $p) { return 1 }

        $started = Get-Date
        $lastBeat = $started
        while (-not $p.HasExited) {
            Start-Sleep -Milliseconds 700
            foreach ($line in (Read-LogDelta $outLog ([ref]$outPos))) {
                if ($keepRe.IsMatch($line)) { Write-Host $line }
            }
            foreach ($line in (Read-LogDelta $errLog ([ref]$errPos))) {
                if ($keepRe.IsMatch($line)) { Write-Host $line }
            }
            if (((Get-Date) - $lastBeat).TotalSeconds -ge 15) {
                $sec = [int]((Get-Date) - $started).TotalSeconds
                Write-Host ("      … {0} running ({1}s)" -f $procName, $sec)
                try { [Console]::Out.Flush() } catch { }
                $lastBeat = Get-Date
            }
        }

        # Final drain — important lines only (never full log)
        foreach ($line in (Read-LogDelta $outLog ([ref]$outPos))) {
            if ($keepRe.IsMatch($line)) { Write-Host $line }
        }
        foreach ($line in (Read-LogDelta $errLog ([ref]$errPos))) {
            if ($keepRe.IsMatch($line)) { Write-Host $line }
        }

        $code = 1
        try { $code = [int]$p.ExitCode } catch { $code = 1 }
        # Panel watches for these markers even if the rest of the log is quiet
        Write-Host ("      OK  {0} exited {1}" -f $procName, $code)
        Write-Host ("NATIVE_EXIT={0}" -f $code)
        try { [Console]::Out.Flush() } catch { }
        try { [Console]::Error.Flush() } catch { }
        return $code
    } finally {
        Remove-Item -LiteralPath $outLog, $errLog -Force -ErrorAction SilentlyContinue
    }
}

function Write-Banner {
    Write-Host ""
    Write-Host "  ==========================================" -ForegroundColor Cyan
    Write-Host "       jbootstrap  -  client builder" -ForegroundColor Cyan
    Write-Host "  ==========================================" -ForegroundColor Cyan
    Write-Host ""
}

function Step([string]$n, [string]$msg) {
    Write-Host ("  [{0}] {1}" -f $n, $msg) -ForegroundColor Cyan
}

function Ok([string]$msg) {
    Write-Host ("      OK  {0}" -f $msg) -ForegroundColor Green
}

function Fail([string]$msg) {
    Write-Host ("      FAIL  {0}" -f $msg) -ForegroundColor Red
    exit 1
}

function Info([string]$k, [string]$v) {
    Write-Host ("      {0,-12} {1}" -f $k, $v)
}

function Pad-Fixed([string]$value, [int]$len, [string]$padChar = " ") {
    if ($value.Length -gt $len) {
        throw "value longer than $len chars: $($value.Substring(0, [Math]::Min(40, $value.Length)))..."
    }
    return $value + ($padChar * ($len - $value.Length))
}

function Normalize-ServerUrl([string]$raw) {
    $u = $raw.Trim().TrimEnd('/')
    if ([string]::IsNullOrWhiteSpace($u)) {
        throw "Empty server address."
    }
    if ($u -notmatch '^[a-zA-Z][a-zA-Z0-9+.-]*://') {
        $u = "http://$u"
    }
    if ($u -notmatch '^https?://') {
        throw "Need http:// or https:// URL, got: $u"
    }
    $uri = [Uri]$u
    if ([string]::IsNullOrWhiteSpace($uri.Host)) {
        throw "Invalid URL (no host): $raw"
    }
    return $u.TrimEnd('/')
}

function Normalize-Proxy([string]$raw) {
    if ([string]::IsNullOrWhiteSpace($raw)) {
        return ""
    }
    $p = $raw.Trim()
    if ($p -match '^[a-zA-Z][a-zA-Z0-9+.-]*://') {
        if ($p -notmatch '^https?://') {
            throw "Proxy must be http://... or user:pass@host:port, got: $raw"
        }
        $p = $p -replace '^https?://', ''
    }
    if ($p -notmatch '^([^@]+@)?[^:]+:\d{1,5}$') {
        throw "Proxy format: user:pass@host:port  (got: $raw)"
    }
    $hostPort = if ($p.Contains('@')) { $p.Substring($p.LastIndexOf('@') + 1) } else { $p }
    $port = [int]($hostPort.Split(':')[-1])
    if ($port -lt 1 -or $port -gt 65535) {
        throw "Invalid proxy port: $port"
    }
    return $p
}

function Redact-Proxy([string]$proxy) {
    if ([string]::IsNullOrWhiteSpace($proxy)) { return "(none)" }
    $at = $proxy.LastIndexOf('@')
    if ($at -lt 0) { return $proxy }
    $userInfo = $proxy.Substring(0, $at)
    $hostPort = $proxy.Substring($at + 1)
    $user = if ($userInfo.Contains(':')) { $userInfo.Split(':', 2)[0] } else { $userInfo }
    return ("{0}:***@{1}" -f $user, $hostPort)
}

function Set-ApiConfig([string]$url, [int]$heartbeatSec, [string]$proxy, [string]$ownerId, [string]$buildTag) {
    $path = Join-Path $Root "payload\open-roaming\src\dev\jbootstrap\payload\api\ApiConfig.java"
    if (-not (Test-Path $path)) {
        throw "ApiConfig.java not found: $path"
    }

    $src = Get-Content -Raw -Encoding UTF8 $path
    $escapedUrl = $url.Replace('\', '\\').Replace('"', '\"')
    $escapedProxy = $proxy.Replace('\', '\\').Replace('"', '\"')
    $escapedOwner = $ownerId.Replace('\', '\\').Replace('"', '\"')
    $escapedTag = $buildTag.Replace('\', '\\').Replace('"', '\"')

    if ($src -notmatch 'BASE_URL\s*=') { throw "BASE_URL field not found in ApiConfig.java" }
    if ($src -notmatch 'HTTP_PROXY\s*=') { throw "HTTP_PROXY field not found in ApiConfig.java" }
    if ($src -notmatch 'OWNER_ID\s*=') { throw "OWNER_ID field not found in ApiConfig.java" }
    if ($src -notmatch 'BUILD_TAG\s*=') { throw "BUILD_TAG field not found in ApiConfig.java" }

    $src = [regex]::Replace($src, 'BASE_URL\s*=\s*"[^"]*"', "BASE_URL = `"$escapedUrl`"")
    $src = [regex]::Replace($src, 'HTTP_PROXY\s*=\s*"[^"]*"', "HTTP_PROXY = `"$escapedProxy`"")
    $src = [regex]::Replace($src, 'OWNER_ID\s*=\s*"[^"]*"', "OWNER_ID = `"$escapedOwner`"")
    $src = [regex]::Replace($src, 'BUILD_TAG\s*=\s*"[^"]*"', "BUILD_TAG = `"$escapedTag`"")
    $src = [regex]::Replace($src, 'HEARTBEAT_INTERVAL_SEC\s*=\s*\d+', "HEARTBEAT_INTERVAL_SEC = $heartbeatSec")

    [System.IO.File]::WriteAllText($path, $src, [System.Text.UTF8Encoding]::new($false))
}

function Set-AgentBuildRs([string]$url, [string]$ownerId, [string]$buildTag) {
    $path = Join-Path $Root "src\agent_build.rs"
    if (-not (Test-Path $path)) {
        throw "agent_build.rs not found: $path"
    }
    $src = Get-Content -Raw -Encoding UTF8 $path
    $escapedUrl = $url.Replace('\', '\\').Replace('"', '\"')
    $escapedOwner = $ownerId.Replace('\', '\\').Replace('"', '\"')
    $escapedTag = $buildTag.Replace('\', '\\').Replace('"', '\"')

    $src = [regex]::Replace($src, '(?m)^pub static OWNER_ID: &str = "[^"]*";', "pub static OWNER_ID: &str = `"$escapedOwner`";")
    $src = [regex]::Replace($src, '(?ms)^pub static BASE_URL: &str =\s*"[^"]*";', "pub static BASE_URL: &str = `"$escapedUrl`";")
    $src = [regex]::Replace($src, '(?m)^pub static BUILD_TAG: &str = "[^"]*";', "pub static BUILD_TAG: &str = `"$escapedTag`";")

    [System.IO.File]::WriteAllText($path, $src, [System.Text.UTF8Encoding]::new($false))

    $verify = Get-Content -Raw -Encoding UTF8 $path
    if ($verify -notmatch [regex]::Escape($ownerId)) {
        throw "Failed to bake OWNER_ID into agent_build.rs"
    }
    if ($verify -notmatch [regex]::Escape(($url.Trim()))) {
        # URL may be padded with spaces - match prefix
        $prefix = $url.Trim().Substring(0, [Math]::Min(24, $url.Trim().Length))
        if ($verify -notmatch [regex]::Escape($prefix)) {
            throw "Failed to bake BASE_URL into agent_build.rs"
        }
    }
}

function Set-TomlProxy([string]$proxy) {
    $path = Join-Path $Root "jbootstrap.toml"
    if (-not (Test-Path $path)) {
        throw "jbootstrap.toml not found: $path"
    }
    $src = Get-Content -Raw -Encoding UTF8 $path
    $escaped = $proxy.Replace('\', '\\').Replace('"', '\"')

    if ($src -match '(?ms)^\[proxy\]\s*\r?\nurl\s*=\s*"[^"]*"') {
        $src = [regex]::Replace(
            $src,
            '(?ms)^(\[proxy\]\s*\r?\nurl\s*=\s*)"[^"]*"',
            ('$1"' + $escaped + '"')
        )
    } elseif ($src -match '(?m)^\[proxy\]') {
        $src = [regex]::Replace(
            $src,
            '(?m)^(\[proxy\]\s*\r?\n)',
            ('$1url = "' + $escaped + '"' + "`r`n")
        )
    } else {
        $src = $src.TrimEnd() + "`r`n`r`n[proxy]`r`nurl = `"$escaped`"`r`n"
    }

    [System.IO.File]::WriteAllText($path, $src, [System.Text.UTF8Encoding]::new($false))
}

function Resolve-OutputPath([string]$out, [string]$name) {
    $exeName = if ($name.ToLower().EndsWith(".exe")) { $name } else { "$name.exe" }
    if ($out.ToLower().EndsWith(".exe")) {
        $full = if ([System.IO.Path]::IsPathRooted($out)) { $out } else { Join-Path $Root $out }
        $parent = Split-Path $full -Parent
        if ($parent) {
            New-Item -ItemType Directory -Force -Path $parent | Out-Null
        }
        return $full
    }
    $dir = if ([System.IO.Path]::IsPathRooted($out)) { $out } else { Join-Path $Root $out }
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    return (Join-Path $dir $exeName)
}

Write-Banner

if (-not $Template -and [string]::IsNullOrWhiteSpace($Server)) {
    Fail "Pass -Server <url> or -Template"
}

if ($Template) {
    if ([string]::IsNullOrWhiteSpace($Name) -or $Name -eq "jbootstrap") {
        $Name = "agent-template"
    }
    $apiUrl = $script:MARKER_BASE
    $ownerBake = $script:MARKER_OWNER
    $tagBake = $script:MARKER_TAG
    $proxyBake = $script:MARKER_PROXY
    $proxyUrl = ""
    Info "Mode" "TEMPLATE (for panel My Build upload)"
} else {
    $apiUrlRaw = Normalize-ServerUrl $Server
    $proxyUrl = Normalize-Proxy $Proxy
    # Keep fixed lengths in Rust PE so a normal build can also be re-patched if needed
    $apiUrl = Pad-Fixed $apiUrlRaw 128 " "
    if ([string]::IsNullOrWhiteSpace($OwnerId)) {
        $ownerBake = $script:MARKER_OWNER
    } else {
        $ownerBake = Pad-Fixed $OwnerId 32 "0"
    }
    $tagBake = -join ((1..16) | ForEach-Object { "{0:x}" -f (Get-Random -Max 16) })
    $proxyBake = Pad-Fixed $proxyUrl 128 " "
    Info "Mode" "personal / local"
    Info "Server" $apiUrlRaw
}

$outPath = Resolve-OutputPath $Out $Name

Info "Proxy" (Redact-Proxy $proxyUrl)
Info "OwnerId" $(if ($Template) { "(placeholder)" } elseif ([string]::IsNullOrWhiteSpace($OwnerId)) { "(none - super-only)" } else { $OwnerId })
Info "Heartbeat" ("{0} sec" -f $Heartbeat)
Info "Output" $outPath
if (-not $Template -and [string]::IsNullOrWhiteSpace($proxyUrl)) {
    Write-Host "      WARNING  no proxy - JRE download and panel API go DIRECT" -ForegroundColor Yellow
}
if (-not $Template -and [string]::IsNullOrWhiteSpace($OwnerId)) {
    Write-Host "      WARNING  no OwnerId - client won't bind to a TC user (only tc_root/admin sees it)" -ForegroundColor Yellow
}
Write-Host ""

Step "1/5" "Writing markers into ApiConfig.java + agent_build.rs"
try {
    Set-ApiConfig $apiUrl $Heartbeat $proxyBake $ownerBake $tagBake
    Set-AgentBuildRs $apiUrl $ownerBake $tagBake
    Ok ("BASE_URL / OWNER / TAG baked (template={0})" -f $Template.IsPresent)
} catch {
    Fail $_.Exception.Message
}

Step "2/5" "Writing proxy into jbootstrap.toml"
try {
    Set-TomlProxy $proxyUrl
    Ok ("[proxy] url = {0}" -f (Redact-Proxy $proxyUrl))
} catch {
    Fail $_.Exception.Message
}

Step "3/5" "Building Java payload (open-roaming.jar)"
$code = Invoke-Native "powershell.exe" @(
    "-NoProfile", "-ExecutionPolicy", "Bypass",
    "-File", (Join-Path $Root "payload\open-roaming\build.ps1")
)
if ($code -ne 0) { Fail "payload build failed (exit $code)" }
Ok "open-roaming.jar ready"

$syncRdk = Join-Path $Root "scripts\sync-rdk-agent.ps1"
if (Test-Path $syncRdk) {
    Write-Host "      Syncing RDK agent runner to install home + dist\rdk..." -ForegroundColor DarkGray
  try {
    & $syncRdk
    $distRdk = Join-Path $Root $Out "rdk"
    & $syncRdk -Dest $distRdk
  } catch {
    Write-Host ("      ! RDK sync: {0}" -f $_.Exception.Message) -ForegroundColor Yellow
  }
}

# Bust cargo include_bytes! cache so the new jar is actually embedded in the exe
try {
    $jarPath = Join-Path $Root "payload\open-roaming\open-roaming.jar"
    $sha = (Get-FileHash -LiteralPath $jarPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $rev = Join-Path $Root "src\embedded_jar_rev.txt"
    @(
        $sha
        (Get-Item -LiteralPath $jarPath).Length
        [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    ) | Set-Content -LiteralPath $rev -Encoding ascii
    $payloadRs = Join-Path $Root "src\payload.rs"
    if (Test-Path $payloadRs) { (Get-Item $payloadRs).LastWriteTime = Get-Date }
    Ok ("jar embed stamp {0}…" -f $sha.Substring(0, 12))
} catch {
    Write-Host ("      ! embed stamp: {0}" -f $_.Exception.Message) -ForegroundColor Yellow
}

if ($SkipApiServer) {
    Step "4/5" "Skipping api-server.jar (-SkipApiServer)"
    if (-not (Test-Path (Join-Path $Root "payload\api-server\api-server.jar"))) {
        Fail "api-server.jar missing - remove -SkipApiServer"
    }
    Ok "using existing jar"
} else {
    Step "4/5" "Building api-server.jar (for 'serve' command)"
    $code = Invoke-Native "powershell.exe" @(
        "-NoProfile", "-ExecutionPolicy", "Bypass",
        "-File", (Join-Path $Root "payload\api-server\build.ps1")
    )
    if ($code -ne 0) { Fail "api-server build failed (exit $code)" }
    Ok "api-server.jar ready"
}

Step "5/5" "cargo build --release"
$locked = @(Get-Process -Name "jbootstrap","agent-template" -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and ($_.Path -like "*RustNative*") })
if ($locked.Count -gt 0) {
    Write-Host "      ! Stopping running jbootstrap so exe can be overwritten..." -ForegroundColor Yellow
    $locked | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
}

if ([string]::IsNullOrWhiteSpace($Target) -and -not [string]::IsNullOrWhiteSpace($env:JB_BUILD_TARGET)) {
    $Target = $env:JB_BUILD_TARGET.Trim()
}

$cargoArgs = @("build", "--release")
if (-not [string]::IsNullOrWhiteSpace($Target)) {
    $cargoArgs += @("--target", $Target)
    Info "Target" $Target
}
$cargoCmd = $null
$cargoCmdInfo = Get-Command cargo -ErrorAction SilentlyContinue
if ($cargoCmdInfo) { $cargoCmd = $cargoCmdInfo.Source }
if (-not $cargoCmd) { Fail "cargo not found in PATH" }
$code = Invoke-Native $cargoCmd $cargoArgs
if ($code -ne 0) { Fail "cargo build failed (exit $code)" }
Ok "cargo finished"
try { [Console]::Out.Flush() } catch { }

$built = if (-not [string]::IsNullOrWhiteSpace($Target)) {
    Join-Path $Root ("target\{0}\release\jbootstrap.exe" -f $Target)
} else {
    Join-Path $Root "target\release\jbootstrap.exe"
}
# Linux path separators when running under pwsh on Linux
if (-not (Test-Path $built)) {
    $alt = $built.Replace('\', '/')
    if (Test-Path $alt) { $built = $alt }
}
if (-not (Test-Path $built)) { Fail ("missing {0}" -f $built) }

Write-Host ("      Copying exe -> {0}" -f $outPath) -ForegroundColor DarkGray
try { [Console]::Out.Flush() } catch { }

# Atomic deliver: copy to .part → MZ+size check → size-stable → rename → .ready marker
# (panel watches for .ready so it never serves a half-written PE)
$minBytes = 1000000
$partPath = "$outPath.part"
$readyPath = "$outPath.ready"
$copied = $false
for ($i = 1; $i -le 16; $i++) {
    try {
        if (Test-Path $partPath) { Remove-Item -Force $partPath -ErrorAction SilentlyContinue }
        if (Test-Path $readyPath) { Remove-Item -Force $readyPath -ErrorAction SilentlyContinue }
        [System.IO.File]::Copy($built, $partPath, $true)
        if (-not (Test-Path $partPath)) { throw "part missing after copy" }
        $len = (Get-Item $partPath).Length
        if ($len -lt $minBytes) { throw ("too small: {0} bytes" -f $len) }
        $fs = [System.IO.File]::OpenRead($partPath)
        try {
            $mz = New-Object byte[] 2
            if ($fs.Read($mz, 0, 2) -ne 2 -or $mz[0] -ne 0x4D -or $mz[1] -ne 0x5A) {
                throw "not a PE (MZ missing)"
            }
        } finally { $fs.Dispose() }
        Start-Sleep -Milliseconds 900
        $len2 = (Get-Item $partPath).Length
        if ($len2 -ne $len) { throw ("size still changing {0}->{1}" -f $len, $len2) }
        if (Test-Path $outPath) { Remove-Item -Force $outPath -ErrorAction SilentlyContinue }
        Move-Item -Force $partPath $outPath
        Set-Content -Path $readyPath -Value ("ok {0}" -f $len2) -Encoding ascii
        if ((Test-Path $outPath) -and (Test-Path $readyPath) -and ((Get-Item $outPath).Length -ge $minBytes)) {
            $copied = $true
            break
        }
        throw "rename/ready failed"
    } catch {
        Write-Host ("      ! copy attempt {0}/16: {1}" -f $i, $_.Exception.Message) -ForegroundColor Yellow
        try { if (Test-Path $partPath) { Remove-Item -Force $partPath -ErrorAction SilentlyContinue } } catch { }
    }
    Start-Sleep -Seconds 2
}
if (-not $copied) { Fail ("failed to copy exe to {0} (file locked?)" -f $outPath) }
Ok ("exe copied ({0} KB)" -f [math]::Round((Get-Item $outPath).Length / 1KB))
Write-Host ("ARTIFACT_READY={0}" -f $outPath)
# Help operators verify the embedded payload version after My Build
try {
    $jar = Join-Path $Root "payload\open-roaming\open-roaming.jar"
    if (Test-Path $jar) {
        Write-Host ("JAR_MTIME={0}" -f (Get-Item $jar).LastWriteTime.ToString("o"))
    }
} catch { }
try { [Console]::Out.Flush() } catch { }

# Verify template markers survive in PE
if ($Template) {
    $bytes = [IO.File]::ReadAllBytes($outPath)
    $latin = [Text.Encoding]::GetEncoding("latin1").GetString($bytes)
    if (-not $latin.Contains($script:MARKER_OWNER)) {
        Fail "OWNER marker missing from exe - cannot use as panel template"
    }
    if (-not $latin.Contains("JB_BASE_URL_PLACEHOLDER")) {
        Fail "BASE_URL marker missing from exe - cannot use as panel template"
    }
    Ok "PE contains patch markers"
}

$stamp = [System.IO.Path]::ChangeExtension($outPath, ".url.txt")
@(
    "jbootstrap client"
    ("mode = {0}" -f $(if ($Template) { "template" } else { "personal" }))
    ("api = {0}" -f $(if ($Template) { "(placeholder)" } else { $apiUrl.Trim() }))
    ("proxy = {0}" -f $(if ($proxyUrl) { $proxyUrl } else { "(none)" }))
    ("owner = {0}" -f $(if ($Template) { "(placeholder)" } elseif ($OwnerId) { $OwnerId } else { "(none)" }))
    ("heartbeat = {0}" -f $Heartbeat)
    ("built = {0}" -f (Get-Date).ToString("yyyy-MM-dd HH:mm:ss"))
) | Set-Content -Encoding UTF8 $stamp

$sizeMb = [math]::Round((Get-Item $outPath).Length / 1MB, 2)

Write-Host ""
Write-Host "  ------------------------------------------" -ForegroundColor DarkGray
Write-Host "  DONE" -ForegroundColor Green
Write-Host "  ------------------------------------------" -ForegroundColor DarkGray
Info "EXE" $outPath
Info "Size" ("{0} MB" -f $sizeMb)
if ($Template) {
    Write-Host ""
    Write-Host "  Upload this file in Super-Admin -> Agent template" -ForegroundColor Yellow
    Write-Host "  Operators then download a personal build via TotalControl -> My Build" -ForegroundColor Yellow
}
Write-Host ""
try { [Console]::Out.Flush() } catch { }
try { [Console]::Error.Flush() } catch { }

if ($OpenFolder) {
    Start-Process explorer.exe -ArgumentList '/select,', $outPath
}

# Explicit success exit so the panel close-handler always sees code 0
exit 0
