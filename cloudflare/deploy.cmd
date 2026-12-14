@echo off
setlocal EnableExtensions
cd /d "%~dp0"

REM === config (change once) ===
if "%DEPLOY_HOST%"=="" set "DEPLOY_HOST=45.153.126.146"
if "%DEPLOY_USER%"=="" set "DEPLOY_USER=root"
if "%DEPLOY_PATH%"=="" set "DEPLOY_PATH=/opt/cloudflare"
if "%DEPLOY_PM2%"==""  set "DEPLOY_PM2=panel"

set "REMOTE=%DEPLOY_USER%@%DEPLOY_HOST%"

echo.
echo  Deploy cloudflare panel
echo  ----------------------
echo  Host   %REMOTE%
echo  Path   %DEPLOY_PATH%
echo  PM2    %DEPLOY_PM2%
echo.

echo [1/4] npm run build
call npm run build
if errorlevel 1 exit /b 1

echo [2/4] ensure remote dir
ssh %REMOTE% "mkdir -p %DEPLOY_PATH%/public %DEPLOY_PATH%/src %DEPLOY_PATH%/dist %DEPLOY_PATH%/data"
if errorlevel 1 exit /b 1

echo [3/4] upload (src public dist package*.json tsconfig*)
scp -r src public dist package.json package-lock.json tsconfig.json tsconfig.client.json "%REMOTE%:%DEPLOY_PATH%/"
if errorlevel 1 exit /b 1

echo [4/4] remote npm ci + restart
ssh %REMOTE% "cd %DEPLOY_PATH% && npm ci --omit=dev && pm2 restart %DEPLOY_PM2% || (PORT=9090 HOST=127.0.0.1 pm2 start dist/server/index.js --name %DEPLOY_PM2% && pm2 save)"
if errorlevel 1 exit /b 1

echo.
echo  DONE  panel should show new version in header
echo.
exit /b 0
