@echo off
rem Checks TizCat and Yuzal on this computer and saves a report in the
rem reports folder beside this file. Double-click this file.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Check-TizCat.ps1"
echo.
pause
