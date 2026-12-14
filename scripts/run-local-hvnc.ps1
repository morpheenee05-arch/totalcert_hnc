# Локальный smoke-test: панель + Java payload (HVNC).
# Запуск:  .\scripts\run-local-hvnc.ps1 -PanelOnly | -AgentOnly | без флагов — оба в отдельных окнах

param(
    [switch]$PanelOnly,
    [switch]$AgentOnly,
    [string]$BaseUrl = "http://127.0.0.1:9090",
    [string]$OwnerId = "JB_OWNER_ID_PLACEHOLDER_00000001",
    [string]$StateDir = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path $PSScriptRoot -Parent

$Jar = Join-Path $Root "payload\open-roaming\open-roaming.jar"
if (-not $AgentOnly -and -not (Test-Path $Jar)) {
    Write-Host "Собираем jar..." -ForegroundColor Yellow
    & (Join-Path $Root "payload\open-roaming\build.ps1")
}

$Cf = Join-Path $Root "cloudflare"
if (-not $AgentOnly) {
    if (-not (Test-Path (Join-Path $Cf "node_modules"))) {
        Push-Location $Cf
        npm install
        Pop-Location
    }
}

function Start-Panel {
    $cmd = "Set-Location '$Cf'; npm run dev"
    Start-Process powershell -ArgumentList "-NoExit", "-Command", $cmd
    Write-Host "Панель стартует: $BaseUrl" -ForegroundColor Green
    Write-Host "TotalControl: ${BaseUrl}/total-control/login  (admin + ADMIN_PASSWORD из cloudflare/.env или config)"
}

function Start-Agent {
    Write-Host "Пересборка jar (HVNC fixes)..." -ForegroundColor Yellow
    & (Join-Path $Root "payload\open-roaming\build.ps1")
    if (-not (Test-Path $Jar)) { throw "Нет jar: $Jar" }
    Get-Process java,javaw -ErrorAction SilentlyContinue | Where-Object {
        try { $_.Path -and (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.Id)" -ErrorAction SilentlyContinue).CommandLine -match 'open-roaming' } catch { $false }
    } | ForEach-Object {
        Write-Host "Останавливаем старый агент pid=$($_.Id)" -ForegroundColor DarkYellow
        Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
    }
    if (-not $StateDir) {
        $StateDir = Join-Path $env:TEMP "jbootstrap-local-test"
    }
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    $jdk = $env:JAVA_HOME
    if (-not $jdk) { $jdk = "C:\Program Files\Eclipse Adoptium\jdk-17.0.18.8-hotspot" }
    $java = Join-Path $jdk "bin\java.exe"
    if (-not (Test-Path $java)) { $java = "java" }

    $args = @(
        "-Djbootstrap.baseUrl=$BaseUrl",
        "-Djbootstrap.ownerId=$OwnerId",
        "-Djbootstrap.stateDir=$StateDir",
        "-jar", $Jar
    )
    $argLine = ($args | ForEach-Object { if ($_ -match '\s') { "`"$_`"" } else { $_ } }) -join ' '
    $cmd = "& '$java' $argLine"
    Start-Process powershell -ArgumentList "-NoExit", "-Command", $cmd
    Write-Host "Агент запущен (state: $StateDir)" -ForegroundColor Green
}

if ($PanelOnly) { Start-Panel; exit 0 }
if ($AgentOnly) { Start-Agent; exit 0 }

Start-Panel
Start-Sleep -Seconds 4
Start-Agent
Write-Host ""
Write-Host "1) Открой TotalControl → выбери машину → вкладка HVNC → Start" -ForegroundColor Cyan
Write-Host "2) Если клиента нет — подожди heartbeat (~2с) или смотри окно java на ошибки register" -ForegroundColor Cyan