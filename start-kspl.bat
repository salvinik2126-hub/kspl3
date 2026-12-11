@echo off
title KSPL Season 3 Live Scoreboard Server
echo Starting Koshti Salvi Premier League Scoreboard...
where node >nul 2>nul
if %errorlevel%==0 (
  node "%~dp0server.js"
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
)
pause
