# Builds chrome-data-reader (Java 17, JNA + SQLite JDBC).
$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$Lib = Join-Path $Root "lib"
$Out = Join-Path $Root "out"
$JnaVersion = "5.14.0"
$SqliteVersion = "3.46.1.3"
$JnaJar = Join-Path $Lib "jna-$JnaVersion.jar"
$JnaPlatformJar = Join-Path $Lib "jna-platform-$JnaVersion.jar"
$SqliteJar = Join-Path $Lib "sqlite-jdbc-$SqliteVersion.jar"

New-Item -ItemType Directory -Path $Lib -Force | Out-Null
foreach ($pair in @(
    @{ Path = $JnaJar; Url = "https://repo1.maven.org/maven2/net/java/dev/jna/jna/$JnaVersion/jna-$JnaVersion.jar" },
    @{ Path = $JnaPlatformJar; Url = "https://repo1.maven.org/maven2/net/java/dev/jna/jna-platform/$JnaVersion/jna-platform-$JnaVersion.jar" },
    @{ Path = $SqliteJar; Url = "https://repo1.maven.org/maven2/org/xerial/sqlite-jdbc/$SqliteVersion/sqlite-jdbc-$SqliteVersion.jar" }
)) {
    if (-not (Test-Path $pair.Path)) {
        Write-Host "Downloading $($pair.Path | Split-Path -Leaf) ..."
        Invoke-WebRequest -Uri $pair.Url -OutFile $pair.Path
    }
}

$AbeBuild = Join-Path $Root "..\payload\open-roaming\native\chrome-abe\build.ps1"
$NativeDir = Join-Path $Root "native\windows-x64"
$NativeDll = Join-Path $NativeDir "chrome_abe.dll"
if (Test-Path $AbeBuild) {
    & powershell -NoProfile -ExecutionPolicy Bypass -File $AbeBuild
    New-Item -ItemType Directory -Path $NativeDir -Force | Out-Null
    $srcDll = Join-Path $Root "..\payload\open-roaming\src\native\windows-x64\chrome_abe.dll"
    if (Test-Path $srcDll) { Copy-Item $srcDll $NativeDll -Force }
}

if (Test-Path $Out) { Remove-Item -Recurse -Force $Out }
New-Item -ItemType Directory -Path $Out | Out-Null

$Cp = "$JnaJar;$JnaPlatformJar;$SqliteJar"
$JavaFiles = Get-ChildItem -Recurse -Filter *.java -Path (Join-Path $Root "src") | ForEach-Object { $_.FullName }
& javac -encoding UTF-8 -cp $Cp -d $Out @JavaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }
Write-Host "Build OK -> $Out"
