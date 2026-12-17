@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting CenterPro (سنتر برو) on http://localhost:3080 ...
start "" "http://localhost:3080"
node --no-warnings server.js
pause
