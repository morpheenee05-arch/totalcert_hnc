# run.ps1 [port]

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$Jar = Join-Path $Root "api-server.jar"
$Port = if ($args.Count -gt 0) { $args[0] } else { 8080 }

if (-not (Test-Path $Jar)) {
    & (Join-Path $Root "build.ps1")
}

java -jar $Jar $Port
