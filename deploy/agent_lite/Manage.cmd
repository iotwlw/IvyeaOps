@echo off
cd /d "%~dp0"
python.exe -I -X utf8 manage.py
pause
