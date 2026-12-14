# Pull latest git + reinstall deps + build panel (run on Windows Server from repo root).
param(
    [string]$Branch = "main",
    [switch]$SkipPull,
    [switch]$SkipCodec,
    [switch]$SkipRdkZip
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "==> Repo: $Root"

if (-not $SkipPull) {
    if (-not (Test-Path (Join-Path $Root ".git"))) {
        Write-Error "No .git here. Clone the repo first (see docs/GIT-SERVER.md)."
    }
    Write-Host "==> git pull origin $Branch"
    git fetch origin $Branch
    git pull origin $Branch
}

if (-not $SkipCodec) {
    $codec = Join-Path $Root "codec"
    if (Test-Path (Join-Path $codec "package.json")) {
        Write-Host "==> npm install (codec)"
        Push-Location $codec
        npm install
        Pop-Location
    }
}

$cf = Join-Path $Root "cloudflare"
if (-not (Test-Path (Join-Path $cf "package.json"))) {
    Write-Error "cloudflare/package.json not found"
}

if (-not (Test-Path (Join-Path $cf ".env"))) {
    Write-Warning "Missing cloudflare\.env — copy from .env.example and configure."
}

Write-Host "==> npm install + build (cloudflare)"
Push-Location $cf
npm install
npm run build
Pop-Location

if (-not $SkipRdkZip) {
    $sync = Join-Path $Root "scripts\sync-rdk-agent.ps1"
    if (Test-Path $sync) {
        Write-Host "==> sync RDK agent + zip for panel"
        & $sync
        $rdkPublic = Join-Path $cf "public\rdk"
        New-Item -ItemType Directory -Force -Path $rdkPublic | Out-Null
        $src = Join-Path $env:LOCALAPPDATA "jbootstrap\rdk"
        $zip = Join-Path $rdkPublic "rdk-agent.zip"
        if (Test-Path $src) {
            if (Test-Path $zip) { Remove-Item $zip -Force }
            Compress-Archive -Path "$src\*" -DestinationPath $zip -Force
            Write-Host "    -> $zip"
        } else {
            Write-Warning "RDK src missing at $src"
        }
    }
}

Write-Host "==> Done. Restart the panel (npm start or your Windows service)."