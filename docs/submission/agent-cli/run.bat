@echo off
cd /d %~dp0
if not exist node_modules call npm install
if not exist .env echo (no .env: offline rules; copy .env.example to .env and add keys for the real model)
call npx tsx cli/shanhai.ts %*
