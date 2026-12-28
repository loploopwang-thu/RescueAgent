@echo off
setlocal
chcp 65001 >nul
title Rescue Agent - A
set "NODE_BIN=%~dp0runtime\node.exe"
if not exist "%NODE_BIN%" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
if not exist "%NODE_BIN%" (
  echo Please extract the full release or install Node.js 24 for Windows.
  pause
  exit /b 1
)
"%NODE_BIN%" "%~dp0app\work.cjs"
if errorlevel 1 (
  echo Startup failed. Check the app and runtime folders.
  pause
)
endlocal
