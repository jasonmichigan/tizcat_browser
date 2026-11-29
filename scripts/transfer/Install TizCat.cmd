@echo off
rem Installs TizCat from this folder into C:\Program Files\TizCat and puts a
rem TizCat shortcut on your desktop. Double-click this file.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-TizCat.ps1"
echo.
pause
