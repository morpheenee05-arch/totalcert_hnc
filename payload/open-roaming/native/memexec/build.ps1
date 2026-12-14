# Builds memexec.dll (C Ghostly Hollowing + JNI) for windows-x64.
$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$Src = Join-Path $Root "src"
$Inc = Join-Path $Root "include"
$Build = Join-Path $Root "build"
$OutDll = Join-Path $Build "memexec.dll"
$ResDir = Join-Path $Root "..\..\src\native\windows-x64"
$ResDll = Join-Path $ResDir "memexec.dll"

$Jdk = $env:JAVA_HOME
if (-not $Jdk -or -not (Test-Path (Join-Path $Jdk "include\jni.h"))) {
    $javac = Get-Command javac -ErrorAction SilentlyContinue
    if ($javac) {
        $Jdk = Split-Path (Split-Path $javac.Source)
    }
}
if (-not $Jdk -or -not (Test-Path (Join-Path $Jdk "include\jni.h"))) {
    $guess = "C:\Program Files\Eclipse Adoptium\jdk-17.0.18.8-hotspot"
    if (Test-Path (Join-Path $guess "include\jni.h")) { $Jdk = $guess }
}
if (-not $Jdk -or -not (Test-Path (Join-Path $Jdk "include\jni.h"))) {
    Write-Host "WARNING: JDK with jni.h not found — skip memexec.dll (set JAVA_HOME for native build)"
    exit 0
}

$JniInc = Join-Path $Jdk "include"
$JniWin = Join-Path $JniInc "win32"

New-Item -ItemType Directory -Path $Build -Force | Out-Null
New-Item -ItemType Directory -Path $ResDir -Force | Out-Null

$Sources = @(
    (Join-Path $Src "memexec.c"),
    (Join-Path $Src "jni_bridge.c")
)

function Find-Zig {
    $tools = Join-Path $Root "..\tools\zig"
    $candidates = @(
        (Join-Path $tools "zig.exe")
    )
    if (Test-Path $tools) {
        $candidates += @(Get-ChildItem -Path $tools -Recurse -Filter "zig.exe" -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
    }
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { return (Resolve-Path $c).Path }
    }
    $cmd = Get-Command zig -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

function Find-Gcc {
    $cmd = Get-Command gcc -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

$Zig = Find-Zig
$Gcc = Find-Gcc

Write-Host "JDK: $Jdk"
if ($Zig) {
    Write-Host "Compiler: zig cc ($Zig)"
    & $Zig cc -O2 -shared `
        "-I$Inc" "-I$JniInc" "-I$JniWin" `
        -DMEMEXEC_EXPORTS `
        -target x86_64-windows-gnu `
        $Sources `
        -o $OutDll `
        -lkernel32 -lntdll `
        "-Wl,--export-all-symbols"
    if ($LASTEXITCODE -ne 0) { throw "zig cc failed: $LASTEXITCODE" }
} elseif ($Gcc) {
    Write-Host "Compiler: gcc ($Gcc)"
    & $Gcc -O2 -shared `
        "-I$Inc" "-I$JniInc" "-I$JniWin" `
        -DMEMEXEC_EXPORTS `
        $Sources `
        -o $OutDll `
        -lkernel32 -lntdll "-Wl,--kill-at"
    if ($LASTEXITCODE -ne 0) { throw "gcc failed: $LASTEXITCODE" }
} else {
    # Try MSVC via vswhere
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    if (Test-Path $vswhere) {
        $vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($vs) {
            $vcvars = Join-Path $vs "VC\Auxiliary\Build\vcvars64.bat"
            if (Test-Path $vcvars) {
                Write-Host "Compiler: MSVC via $vcvars"
                $srcList = ($Sources | ForEach-Object { "`"$_`"" }) -join " "
                $cmd = "call `"$vcvars`" && cl /nologo /O2 /LD /DMEMEXEC_EXPORTS /I`"$Inc`" /I`"$JniInc`" /I`"$JniWin`" /Fe:`"$OutDll`" $srcList kernel32.lib ntdll.lib"
                cmd /c $cmd
                if ($LASTEXITCODE -ne 0) { throw "cl failed: $LASTEXITCODE" }
            } else { Write-Host "WARNING: No C compiler (zig/gcc/MSVC)."; exit 0 }
        } else { Write-Host "WARNING: No C compiler (zig/gcc/MSVC)."; exit 0 }
    } else {
        Write-Host "WARNING: No C compiler found (need zig, gcc, or MSVC)."
        exit 0
    }
}

if (-not (Test-Path $OutDll)) {
    Write-Host "WARNING: DLL not produced: $OutDll"
    exit 0
}
Copy-Item $OutDll $ResDll -Force
$kb = [math]::Round((Get-Item $OutDll).Length / 1KB, 1)
Write-Host ("Done: {0} ({1} KB) -> {2}" -f $OutDll, $kb, $ResDll)
