@echo off
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo Python was not found on PATH. Install Python 3.10+ from https://www.python.org/downloads/ and try again.
  pause
  exit /b 1
)

python -m pip install -r requirements.txt --quiet --disable-pip-version-check

start "" http://127.0.0.1:5151/
python app.py
