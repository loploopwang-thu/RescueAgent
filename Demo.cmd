@echo off
setlocal
chcp 65001 >nul
title Rescue Agent - B - Practice
set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
if not exist "%NODE_BIN%" set "NODE_BIN=node.exe"
"%NODE_BIN%" "%~dp0demo\demo.cjs"
if errorlevel 1 echo This practice session needs Node.js 22 or 24.
pause
endlocal
