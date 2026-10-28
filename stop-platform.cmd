@echo off
title Motovlog AI Platform - stop
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\stop-platform.ps1" %*
pause
