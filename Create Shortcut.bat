@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\pythonw.exe" goto setup
".venv\Scripts\python.exe" -c "import fastapi,uvicorn,yt_dlp" >nul 2>&1
if not errorlevel 1 goto shortcut
:setup
call Setup.bat --batch
if errorlevel 1 goto fail
:shortcut
set "HERE=%~dp0"
rem Shortcut runs the server with pythonw.exe: no console window. It opens the library page in your browser.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$h=$env:HERE; $q=[char]34; $w=New-Object -ComObject WScript.Shell; foreach($p in @(($h+'Outlier Library.lnk'), ([Environment]::GetFolderPath('Programs')+'\Outlier Library.lnk'))){ $s=$w.CreateShortcut($p); $s.TargetPath=$h+'.venv\Scripts\pythonw.exe'; $s.Arguments=$q+$h+'serve.py'+$q+' --launch'; $s.WorkingDirectory=$h; $s.IconLocation=$h+'outlier.ico,0'; $s.Description='Start Outlier Library'; $s.Save() }"
if errorlevel 1 goto fail
echo.
echo Created "Outlier Library" in this folder and in your Start menu.
echo.
echo To put it on the taskbar: open Start, type Outlier, right-click
echo Outlier Library and choose "Pin to taskbar".
echo.
pause
exit /b 0
:fail
echo Could not create the shortcut. See the message above.
pause
exit /b 1
