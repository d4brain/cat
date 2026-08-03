@echo off
title RevierTatzen
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js ist nicht installiert.
  echo Bitte zuerst https://nodejs.org/ installieren.
  pause
  exit /b 1
)
if not exist "node_modules\express" (
  echo Abhaengigkeiten werden einmalig installiert...
  call npm install
  if errorlevel 1 (
    echo Installation fehlgeschlagen.
    pause
    exit /b 1
  )
)
echo.
echo RevierTatzen startet auf http://localhost:3000
start "" "http://localhost:3000"
node server.js
pause
