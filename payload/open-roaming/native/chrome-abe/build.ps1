# Builds chrome_abe.dll — IElevator key extractor (must inject into chrome.exe).
$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$Build = Join-Path $Root "build"
$OutDll = Join-Path $Build "chrome_abe.dll"
$ResDir = Join-Path $Root "..\..\src\native\windows-x64"
$ResDll = Join-Path $ResDir "chrome_abe.dll"

New-Item -ItemType Directory -Path $Build -Force | Out-Null
New-Item -ItemType Directory -Path $ResDir -Force | Out-Null

function Find-Zig {
    $tools = Join-Path (Split-Path $Root) "tools\zig"
    if (Test-Path (Join-Path $tools "zig.exe")) { return (Resolve-Path (Join-Path $tools "zig.exe")).Path }
    $cmd = Get-Command zig -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

$Zig = Find-Zig
$Src = Join-Path $Root "chrome_abe.c"

if ($Zig) {
    Write-Host "Building chrome_abe.dll with zig ..."
    & $Zig cc -target x86_64-windows-gnu -shared -O2 `
        -o $OutDll $Src `
        -lole32 -loleaut32 -lcrypt32 -lkernel32
} else {
    $cl = Get-Command cl -ErrorAction SilentlyContinue
    if (-not $cl) {
        Write-Host "WARNING: Need zig or MSVC cl to build chrome_abe.dll — skipping"
        exit 0
    }
    Write-Host "Building chrome_abe.dll with MSVC ..."
    Push-Location $Build
    try {
        & cl /nologo /LD /O2 /W3 $Src /Fe:chrome_abe.dll ole32.lib oleaut32.lib crypt32.lib
    } finally { Pop-Location }
    if (-not (Test-Path $OutDll)) { $OutDll = Join-Path $Build "chrome_abe.dll" }
}

if (-not (Test-Path $OutDll)) {
    Write-Host "WARNING: chrome_abe.dll build failed"
    exit 0
}
Copy-Item $OutDll $ResDll -Force
$kb = [math]::Round((Get-Item $ResDll).Length / 1KB, 1)
Write-Host "Done chrome_abe.dll ${kb}KB at $ResDll"
