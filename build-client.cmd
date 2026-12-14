@echo off
setlocal EnableExtensions
cd /d "%~dp0"

if "%~1"=="" (
  echo.
  echo  jbootstrap client builder
  echo  ------------------------
  echo  Usage:
  echo    build-client.cmd ^<server^> [options]
  echo.
  echo  Proxy ^(recommended via env — avoids cmd quoting bugs with @ and :^):
  echo    set JB_BUILD_PROXY=user:pass@host:port
  echo    build-client.cmd https://panel.example.com
  echo.
  echo  Or named switch:
  echo    build-client.cmd https://panel.example.com -Proxy user:pass@host:port
  echo.
  echo  Other examples:
  echo    build-client.cmd http://127.0.0.1:9090
  echo    build-client.cmd api.mysite.com:9090 -Out dist -Name agent
  echo    build-client.cmd https://panel.example.com -OpenFolder
  echo.
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-client.ps1" %*
exit /b %ERRORLEVEL%
