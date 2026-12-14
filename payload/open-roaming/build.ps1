# Builds open-roaming.jar (fat jar with JNativeHook + JNA for HVNC).
$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$Src = Join-Path $Root "src"
$Out = Join-Path $Root "out"
$Lib = Join-Path $Root "lib"
$Jar = Join-Path $Root "open-roaming.jar"
$Manifest = Join-Path $Root "META-INF\MANIFEST.MF"
$JnhVersion = "2.2.2"
$JnaVersion = "5.14.0"
$JnhJar = Join-Path $Lib "jnativehook-$JnhVersion.jar"
$JnaJar = Join-Path $Lib "jna-$JnaVersion.jar"
$JnaPlatformJar = Join-Path $Lib "jna-platform-$JnaVersion.jar"
$SqliteVersion = "3.46.1.3"
$SqliteJar = Join-Path $Lib "sqlite-jdbc-$SqliteVersion.jar"
$JnhUrl = "https://repo1.maven.org/maven2/com/github/kwhat/jnativehook/$JnhVersion/jnativehook-$JnhVersion.jar"
$JnaUrl = "https://repo1.maven.org/maven2/net/java/dev/jna/jna/$JnaVersion/jna-$JnaVersion.jar"
$JnaPlatformUrl = "https://repo1.maven.org/maven2/net/java/dev/jna/jna-platform/$JnaVersion/jna-platform-$JnaVersion.jar"
$SqliteUrl = "https://repo1.maven.org/maven2/org/xerial/sqlite-jdbc/$SqliteVersion/sqlite-jdbc-$SqliteVersion.jar"

function Ensure-JdkOnPath {
    $jdk = $env:JAVA_HOME
    if (-not $jdk -or -not (Test-Path (Join-Path $jdk "bin\javac.exe"))) {
        $javac = Get-Command javac -ErrorAction SilentlyContinue
        if ($javac) {
            $jdk = (Split-Path (Split-Path $javac.Source -Parent) -Parent)
        }
    }
    if (-not $jdk -or -not (Test-Path (Join-Path $jdk "bin\javac.exe"))) {
        foreach ($g in @(
            "C:\Program Files\Eclipse Adoptium\jdk-17*",
            "C:\Program Files\Eclipse Adoptium\jdk-21*",
            "C:\Program Files\Java\jdk-17*",
            "C:\Program Files\Java\jdk-21*",
            "C:\Program Files\Microsoft\jdk-17*",
            "C:\Program Files\Microsoft\jdk-21*"
        )) {
            $hit = Get-ChildItem -Path $g -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
            if ($hit -and (Test-Path (Join-Path $hit.FullName "bin\javac.exe"))) {
                $jdk = $hit.FullName
                break
            }
        }
    }
    if ($jdk -and (Test-Path (Join-Path $jdk "bin\javac.exe"))) {
        $env:JAVA_HOME = $jdk
        $bin = Join-Path $jdk "bin"
        if ($env:PATH -notlike "*$([regex]::Escape($bin))*") {
            $env:PATH = "$bin;$env:PATH"
        }
        Write-Host "JDK: $jdk"
        return
    }
    throw "javac not found. Install JDK 17 or 21 (Eclipse Temurin / Microsoft Build of OpenJDK) and set JAVA_HOME, or add bin to PATH."
}

Ensure-JdkOnPath
if (-not (Get-Command javac -ErrorAction SilentlyContinue)) {
    throw "javac not found after JDK probe."
}
if (-not (Get-Command jar -ErrorAction SilentlyContinue)) {
    throw "jar not found. JDK must include jar.exe in bin."
}

New-Item -ItemType Directory -Path $Lib -Force | Out-Null
foreach ($pair in @(
    @{ Path = $JnhJar; Url = $JnhUrl; Label = "JNativeHook" },
    @{ Path = $JnaJar; Url = $JnaUrl; Label = "JNA" },
    @{ Path = $JnaPlatformJar; Url = $JnaPlatformUrl; Label = "JNA Platform" },
    @{ Path = $SqliteJar; Url = $SqliteUrl; Label = "SQLite JDBC" }
)) {
    if (-not (Test-Path $pair.Path)) {
        Write-Host "Downloading $($pair.Label) ..."
        try {
            Invoke-WebRequest -Uri $pair.Url -OutFile $pair.Path
        } catch {
            Write-Host "Invoke-WebRequest failed, trying curl ..."
            & curl.exe -L -o $pair.Path $pair.Url
            if ($LASTEXITCODE -ne 0 -or -not (Test-Path $pair.Path)) {
                throw "Failed to download $($pair.Label) from $($pair.Url)"
            }
        }
    }
}

if (Test-Path $Out) { Remove-Item -Recurse -Force $Out }
New-Item -ItemType Directory -Path $Out | Out-Null

$Cp = "$JnhJar;$JnaJar;$JnaPlatformJar;$SqliteJar"
$JavaFiles = @(Get-ChildItem -Recurse -Filter *.java -Path $Src | ForEach-Object { $_.FullName })
if ($JavaFiles.Count -eq 0) { throw "No .java files under $Src" }

# Native memexec.dll (C + JNI) - optional if compiler present.
$NativeBuild = Join-Path $Root "native\memexec\build.ps1"
$NativeRes = Join-Path $Src "native\windows-x64\memexec.dll"
if (Test-Path $NativeBuild) {
    Write-Host "Building native memexec.dll ..."
    $ErrorActionPreference = "Continue"
    & powershell -NoProfile -ExecutionPolicy Bypass -File $NativeBuild
    $nativeExit = $LASTEXITCODE
    $ErrorActionPreference = "Stop"
    if ($nativeExit -ne 0) {
        Write-Host "WARNING: native memexec build skipped (exit $nativeExit) - JNI path disabled"
    } elseif (-not (Test-Path $NativeRes)) {
        Write-Host "WARNING: memexec.dll missing after native build - JNI path disabled"
    }
}

Write-Host "Compiling..."
$JniHeaders = Join-Path $Root "native\memexec\include"
& javac -encoding UTF-8 -cp $Cp -h $JniHeaders -d $Out @JavaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed with exit code $LASTEXITCODE" }

Write-Host "Merging dependencies into fat jar..."
Push-Location $Out
try {
    & jar xf $JnhJar
    & jar xf $JnaJar
    & jar xf $JnaPlatformJar
    & jar xf $SqliteJar
    if (Test-Path "META-INF\*.SF") { Remove-Item "META-INF\*.SF" -Force -ErrorAction SilentlyContinue }
    if (Test-Path "META-INF\*.RSA") { Remove-Item "META-INF\*.RSA" -Force -ErrorAction SilentlyContinue }
    if (Test-Path "META-INF\*.DSA") { Remove-Item "META-INF\*.DSA" -Force -ErrorAction SilentlyContinue }
} finally {
    Pop-Location
}

# Embed native DLL into jar resources
if (Test-Path $NativeRes) {
    $nativeOut = Join-Path $Out "native\windows-x64"
    New-Item -ItemType Directory -Path $nativeOut -Force | Out-Null
    Copy-Item $NativeRes (Join-Path $nativeOut "memexec.dll") -Force
    Write-Host "Embedded native/windows-x64/memexec.dll"
}

$ChromeAbeBuild = Join-Path $Root "native\chrome-abe\build.ps1"
$ChromeAbeRes = Join-Path $Src "native\windows-x64\chrome_abe.dll"
if (Test-Path $ChromeAbeBuild) {
    Write-Host "Building native chrome_abe.dll ..."
    $ErrorActionPreference = "Continue"
    & powershell -NoProfile -ExecutionPolicy Bypass -File $ChromeAbeBuild
    $abeExit = $LASTEXITCODE
    $ErrorActionPreference = "Stop"
    if ($abeExit -ne 0) {
        Write-Host "WARNING: chrome_abe build skipped (exit $abeExit) - v20 ABE decrypt disabled"
    } elseif (Test-Path $ChromeAbeRes) {
        $nativeOut = Join-Path $Out "native\windows-x64"
        New-Item -ItemType Directory -Path $nativeOut -Force | Out-Null
        Copy-Item $ChromeAbeRes (Join-Path $nativeOut "chrome_abe.dll") -Force
        Write-Host "Embedded native/windows-x64/chrome_abe.dll"
    } else {
        Write-Host "WARNING: chrome_abe.dll missing - v20 ABE decrypt disabled"
    }
}

Write-Host "Packaging $Jar ..."
if (Test-Path $Jar) { Remove-Item -Force $Jar }

Push-Location $Out
try {
    & jar cfm $Jar $Manifest .
    if ($LASTEXITCODE -ne 0) { throw "jar failed with exit code $LASTEXITCODE" }
} finally {
    Pop-Location
}

Remove-Item -Recurse -Force $Out
$SizeKb = [math]::Round((Get-Item $Jar).Length / 1KB, 1)
Write-Host ("Done: {0} ({1} KB)" -f $Jar, $SizeKb)
