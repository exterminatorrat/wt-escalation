@echo off
rem Starts the map viewer and opens it in your browser.
rem It installs nothing and changes no firewall or system settings.
setlocal
title WT-Escalation
cd /d "%~dp0"

if not exist "lite\server.mjs" (
  echo The viewer's files are missing. If you opened this inside a ZIP,
  echo right-click the ZIP, choose "Extract All", and start it from the new folder.
  goto stop
)

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed yet. It is free and needed once.
  echo.
  echo Get the LTS version from https://nodejs.org
  echo or run this in PowerShell:  winget install OpenJS.NodeJS.LTS
  echo.
  echo Then open this file again.
  goto stop
)

node "lite\server.mjs" --lan --open %*

:stop
echo.
pause
