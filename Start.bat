@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" goto setup
".venv\Scripts\python.exe" -c "import fastapi,uvicorn,yt_dlp" >nul 2>&1
if not errorlevel 1 goto run
:setup
call Setup.bat --batch
if errorlevel 1 goto fail
:run
if /i "%~1"=="--headless" goto headless
".venv\Scripts\python.exe" serve.py --launch
if errorlevel 1 goto fail
exit /b 0
:headless
".venv\Scripts\python.exe" serve.py
exit /b %errorlevel%
:fail
echo Could not start Outlier Library. See the message above.
if /i not "%~1"=="--headless" pause
exit /b 1
