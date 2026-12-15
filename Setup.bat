@echo off
setlocal
cd /d "%~dp0"
set "PIP_DISABLE_PIP_VERSION_CHECK=1"
if exist ".venv\Scripts\python.exe" goto deps
echo Creating a project-local environment with Python 3.11...
python -c "import sys;sys.exit(sys.version_info[:2] != (3,11))" >nul 2>&1
if errorlevel 1 goto usepy
python -m venv .venv
if errorlevel 1 goto fail
goto deps
:usepy
py -3.11 -m venv .venv
if errorlevel 1 goto fail
:deps
".venv\Scripts\python.exe" -m pip install --no-cache-dir --requirement requirements.txt
if errorlevel 1 goto fail
".venv\Scripts\python.exe" -m pip check
if errorlevel 1 goto fail
if not exist "frontend\dist\index.html" goto missing
echo Ready. Double-click Start.bat.
exit /b 0
:missing
echo Missing frontend build. See README.md.
exit /b 1
:fail
echo Setup failed. Check Python 3.11 and the network connection.
if /i not "%~1"=="--batch" pause
exit /b 1
