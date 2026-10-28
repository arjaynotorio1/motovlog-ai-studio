@echo off
title Motovlog AI Studio - stop
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\stop-studio.ps1" %*
pause
