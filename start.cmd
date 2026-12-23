@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18+ is required. Please install it from https://nodejs.org/ and run this again.
  pause
  exit /b 1
)
if not exist "node_modules\@anthropic-ai\claude-agent-sdk\package.json" (
  echo First run: installing, please wait...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo Install failed. Please check your network and try again.
    pause
    exit /b 1
  )
)
powershell -NoProfile -WindowStyle Hidden -Command "Start-Process node -ArgumentList 'server.js' -WorkingDirectory '%~dp0.' -WindowStyle Hidden"
