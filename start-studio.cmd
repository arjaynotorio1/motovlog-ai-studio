@echo off
title Motovlog AI Studio
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-studio.ps1" %*
pause
