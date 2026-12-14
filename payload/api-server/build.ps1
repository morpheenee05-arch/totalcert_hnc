# Builds and runs the Java API server (JDK only, no dependencies).

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$Src = Join-Path $Root "src"
$Out = Join-Path $Root "out"
$Jar = Join-Path $Root "api-server.jar"
$Manifest = Join-Path $Root "META-INF\MANIFEST.MF"

if (-not (Get-Command javac -ErrorAction SilentlyContinue)) {
    throw "javac not found. JDK must be on PATH."
}

if (Test-Path $Out) { Remove-Item -Recurse -Force $Out }
New-Item -ItemType Directory -Path $Out | Out-Null

$JavaFiles = @(Get-ChildItem -Recurse -Filter *.java -Path $Src | ForEach-Object { $_.FullName })
Write-Host "Compiling API server..."
& javac -encoding UTF-8 -d $Out @JavaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

if (Test-Path $Jar) { Remove-Item -Force $Jar }
Push-Location $Out
try {
    & jar cfm $Jar $Manifest .
    if ($LASTEXITCODE -ne 0) { throw "jar failed" }
} finally {
    Pop-Location
}

Remove-Item -Recurse -Force $Out
Write-Host "Done: $Jar"
