@echo off
setlocal enabledelayedexpansion

echo ============================================================================
echo  SlideFlow Studio - Smart Board Diagnostics Launcher (Local Capture Only)
echo ============================================================================
echo.
echo  1. Keep this window open during your lecture.
echo  2. SlideFlow Studio will start with low-overhead Flight Recorder enabled.
echo  3. If a freeze happens, DO NOT force-close SlideFlow -- wait for recovery
echo     and note the clock time.
echo  4. When the lecture finishes and you close SlideFlow Studio, this script
echo     collects Windows Event Log diagnostics and builds one ZIP on your Desktop.
echo.

set "STAMP=%DATE:~-4%%DATE:~4,2%%DATE:~7,2%_%TIME:~0,2%%TIME:~3,2%%TIME:~6,2%"
set "STAMP=%STAMP: =0%"
set "DIAG_DIR=%LOCALAPPDATA%\SlideFlow-Diagnostics\session-%STAMP%"
mkdir "%DIAG_DIR%" 2>nul

set "SCRIPT_DIR=%~dp0"
set "SLIDEFLOW_EXE="

if exist "%LOCALAPPDATA%\Programs\SlideFlow Studio\SlideFlow Studio.exe" (
  set "SLIDEFLOW_EXE=%LOCALAPPDATA%\Programs\SlideFlow Studio\SlideFlow Studio.exe"
) else if exist "%ProgramFiles%\SlideFlow Studio\SlideFlow Studio.exe" (
  set "SLIDEFLOW_EXE=%ProgramFiles%\SlideFlow Studio\SlideFlow Studio.exe"
) else if exist "%ProgramFiles(x86)%\SlideFlow Studio\SlideFlow Studio.exe" (
  set "SLIDEFLOW_EXE=%ProgramFiles(x86)%\SlideFlow Studio\SlideFlow Studio.exe"
)

if "%SLIDEFLOW_EXE%"=="" (
  echo [ERROR] Could not find installed "SlideFlow Studio.exe".
  echo Please install SlideFlow Studio first, or place this script alongside the installed app.
  pause
  exit /b 1
)

echo [INFO] Session folder: "%DIAG_DIR%"
echo [INFO] Starting Windows resource watcher...
start "SlideFlow Diagnostics Watcher" /MIN powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%capture_smartboard_session.ps1" -OutDir "%DIAG_DIR%" -IntervalSeconds 3 -StopWhenSlideFlowExits

echo [INFO] Launching SlideFlow Studio with SLIDEFLOW_DIAGNOSTICS=1 ...
set "SLIDEFLOW_DIAGNOSTICS=1"
start "" /WAIT "%SLIDEFLOW_EXE%"

echo.
echo [INFO] SlideFlow Studio closed. Waiting 5 seconds for watcher cleanup...
timeout /t 5 /nobreak >nul

echo [INFO] Collecting local app diagnostic bundles...
if exist "%APPDATA%\SlideFlow Studio\diagnostics" (
  mkdir "%DIAG_DIR%\app-flight-recorder" 2>nul
  xcopy /E /Y /Q "%APPDATA%\SlideFlow Studio\diagnostics\*" "%DIAG_DIR%\app-flight-recorder\" >nul
)

echo [INFO] Inspecting Windows Event Logs (last 4 hours)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%inspect_smartboard_windows_events.ps1" -HoursBack 4 -OutFile "%DIAG_DIR%\windows_events.json"

set "OUT_ZIP=%USERPROFILE%\Desktop\SlideFlow-SmartBoard-Diagnostics-%STAMP%.zip"
echo [INFO] Creating local diagnostic ZIP on Desktop...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Compress-Archive -Path '%DIAG_DIR%\*' -DestinationPath '%OUT_ZIP%' -Force"

echo.
echo ============================================================================
echo  DONE! Please send this ZIP file for root-cause review:
echo    %OUT_ZIP%
echo  (No files were uploaded automatically. All data stayed local on this PC.)
echo ============================================================================
pause
