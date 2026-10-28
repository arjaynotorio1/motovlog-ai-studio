@echo off
title Motovlog AI Platform - start
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-platform.ps1" %*
pause
