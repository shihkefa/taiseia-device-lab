@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is required. & pause & exit /b 1)
where py >nul 2>nul
if errorlevel 1 (
  python ch340-bench.py --port COM5
) else (
  py -3 ch340-bench.py --port COM5
)
pause
