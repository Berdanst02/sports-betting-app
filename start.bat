@echo off
cd /d "%~dp0"
if not exist server\.env (
  copy server\.env.example server\.env >nul
  echo Created server\.env - open it and paste your ANTHROPIC_API_KEY, then run start.bat again.
  notepad server\.env
  exit /b
)
if not exist node_modules call npm run setup
start "" http://localhost:5173
npm run dev
