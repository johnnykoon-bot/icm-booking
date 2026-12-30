@echo off
title ICM Resource & Equipment Scheduler — Local Preview
cd /d "%~dp0"
echo Starting local preview server on http://127.0.0.1:8080 ...
echo Keep this window open while testing. Press Ctrl+C to stop.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\local-server.ps1" -Port 8080 -OpenBrowser
pause
