@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0run-m4-regression.ps1"
exit /b %errorlevel%
