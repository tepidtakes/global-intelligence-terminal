@echo off
rem Global Intelligence Terminal for Windows: run it from Command Prompt (cmd) in this folder, or double-click it.
rem   start.cmd            install what is needed, build, start the terminal, and start it again if it stops
rem   start.cmd --service  the same, and also start it by itself (in a minimized window) each time you log on
rem Keys and settings: set each once for your account with setx, then open a new Command Prompt, e.g.
rem   setx CENSUS_API_KEY yourkey
rem (setx applies to windows opened after it). To stop it starting by itself, delete
rem   %APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\global-intelligence-terminal.cmd
setlocal
cd /d "%~dp0"
if not defined PORT set "PORT=5180"
if defined HTTPS_PROXY if not defined NODE_USE_ENV_PROXY set "NODE_USE_ENV_PROXY=1"
where node >nul 2>nul || (echo Node.js is not installed. Install version 24 from https://nodejs.org, then run this again. & pause & exit /b 1)
if not exist node_modules\ (echo Installing dependencies, the first time takes a minute or two... & call npm install --no-audit --no-fund || (pause & exit /b 1))
if /i "%~1"=="min" goto run
echo Building the app...
call npm run build || (pause & exit /b 1)
if /i "%~1"=="--service" goto service
goto run

:service
set "ENTRY=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\global-intelligence-terminal.cmd"
> "%ENTRY%" echo @start "Global Intelligence Terminal" /min cmd /c ""%~f0" min"
echo It now starts by itself, minimized, each time you log on (%ENTRY%).
echo Starting it now at http://localhost:%PORT% in a minimized window.
start "Global Intelligence Terminal" /min cmd /c ""%~f0" min"
exit /b 0

:run
echo Global Intelligence Terminal at http://localhost:%PORT%. Keep this window open (minimized is fine); close it to stop.
:loop
call npm start
echo The terminal stopped. It starts again in 10 seconds; close this window to stop it.
timeout /t 10 /nobreak >nul
goto loop
