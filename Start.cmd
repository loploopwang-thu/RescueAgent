@echo off
setlocal
chcp 65001 >nul
title Rescue Agent - A
set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
if not exist "%NODE_BIN%" set "NODE_BIN=node.exe"
"%NODE_BIN%" "%~dp0app\work.cjs"
if errorlevel 1 (
  echo Startup failed. Check Node.js 22 or 24 and the app folder.
  pause
)
endlocal
