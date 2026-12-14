# Copy integrations/rdk into the agent install home as a SELF-CONTAINED bundle.
#
# The runner declares @rdk/* deps via "file:../../codec/...", which only works
# while a codec checkout sits next to integrations/rdk. On agent machines there
# is no codec repo, so npm install would fail and run.mjs would crash --
# Java then silently falls back to the legacy HTTP transport.
#
# This script therefore:
#   1. copies run.mjs + package.json without @rdk/* file-deps,
#   2. installs only registry deps (sharp, ws),
#   3. copies @rdk/packages from codec/packages as REAL directories into
#      node_modules/@rdk (no symlinks/junctions, nothing external required).
param(
    [string]$Dest = "",
    [switch]$SkipNpm
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Src = Join-Path $Root "integrations\rdk"
$CodecPackages = Join-Path $Root "codec\packages"
if (-not (Test-Path (Join-Path $Src "run.mjs"))) {
    Write-Error "Missing $Src\run.mjs"
}
if (-not (Test-Path $CodecPackages)) {
    Write-Error "Missing $CodecPackages - vendor codec packages first"
}

if ([string]::IsNullOrWhiteSpace($Dest)) {
    # Detect the actual InstallHome of the deployed payload instead of
    # assuming one layout: existing installs may live in
    # %APPDATA%\jbootstrap\jbootstrap\data, fresh ones in %LOCALAPPDATA%\OpenRoaming
    $candidates = @(
        (Join-Path $env:APPDATA "jbootstrap\jbootstrap\data"),
        (Join-Path $env:LOCALAPPDATA "OpenRoaming")
    )
    foreach ($c in $candidates) {
        if (Test-Path (Join-Path $c "agent.json")) {
            $Dest = Join-Path $c "rdk"
            break
        }
    }
    if ([string]::IsNullOrWhiteSpace($Dest)) {
        $Dest = Join-Path $env:LOCALAPPDATA "OpenRoaming\rdk"
    }
}

Write-Host "RDK agent -> $Dest"
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
# clean the target first: removes stale bundles (e.g. legacy java-bridge.mjs)
# so only the current runner + self-contained node_modules remain
Get-ChildItem -LiteralPath $Dest -Force | Remove-Item -Recurse -Force
$exclude = @("node_modules")
Get-ChildItem -LiteralPath $Src -Force | Where-Object { $exclude -notcontains $_.Name } | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $Dest $_.Name) -Force
}

# 1. strip @rdk/* file: deps from the copied package.json
$pkgPath = Join-Path $Dest "package.json"
$pkg = Get-Content $pkgPath -Raw | ConvertFrom-Json
$deps = $pkg.dependencies
$deps.PSObject.Properties.Remove("@rdk/agent")
$deps.PSObject.Properties.Remove("@rdk/agent-bridge")
$deps.PSObject.Properties.Remove("@rdk/codec-core")
$deps.PSObject.Properties.Remove("@rdk/protocol")
$pkg | ConvertTo-Json -Depth 20 | Set-Content $pkgPath -Encoding utf8

if (-not $SkipNpm) {
    $npmCmd = Get-Command npm -ErrorAction SilentlyContinue
    if ($npmCmd) {
        Push-Location $Dest
        try {
            npm install --omit=dev --no-audit --no-fund 2>&1 | Write-Host
        } finally {
            Pop-Location
        }
    } else {
        Write-Warning "npm not in PATH - run 'npm install' in $Dest, then copy @rdk packages"
    }
}

# 2. copy @rdk packages as real dirs (src + package.json + index.d.ts only)
$rdkTarget = Join-Path $Dest "node_modules\@rdk"
New-Item -ItemType Directory -Force -Path $rdkTarget | Out-Null
foreach ($name in @("agent", "agent-bridge", "codec-core", "protocol")) {
    $srcPkg = Join-Path $CodecPackages $name
    $dstPkg = Join-Path $rdkTarget $name
    New-Item -ItemType Directory -Force -Path $dstPkg | Out-Null
    Copy-Item -LiteralPath (Join-Path $srcPkg "package.json") -Destination $dstPkg -Force
    if (Test-Path (Join-Path $srcPkg "index.d.ts")) {
        Copy-Item -LiteralPath (Join-Path $srcPkg "index.d.ts") -Destination $dstPkg -Force
    }
    Copy-Item -LiteralPath (Join-Path $srcPkg "src") -Destination (Join-Path $dstPkg "src") -Recurse -Force
    Write-Host "  @rdk/$name vendored"
}

Write-Host "Done. Bundle is self-contained (no external codec checkout needed)."
