@echo off
rem One-click start for SupplySphere (needs Docker Desktop running). Builds one image at a time and retries on network errors.
cd /d "%~dp0"
set COMPOSE_PARALLEL_LIMIT=1
set tries=0
:retry
set /a tries+=1
docker compose up -d --build
if errorlevel 1 (
  if %tries% LSS 4 (
    echo Build failed ^(attempt %tries% of 4^), retrying in 10 seconds...
    timeout /t 10 /nobreak >nul
    goto retry
  )
  echo Build still failing. Check your internet connection / Docker Desktop DNS and run start.cmd again.
  pause
  exit /b 1
)
echo.
echo SupplySphere is starting. Open http://localhost:3800  (login: proc1@supplysphere.test or planner1@supplysphere.test / Password123!)
echo First start takes a minute after this message while the database is prepared.
echo Stop with:  docker compose down
pause
