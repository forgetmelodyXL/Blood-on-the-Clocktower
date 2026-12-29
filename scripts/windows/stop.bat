@echo off
setlocal EnableExtensions
pushd "%~dp0..\.." >nul 2>nul
if errorlevel 1 goto :err_root
set "ROOT=%CD%"
set "BOTC_ROOT=%ROOT%"

rem ===========================================================================
rem  BOTC Windows local test package - stop
rem  ASCII only. Frees ports 3000 and 5173, stops node processes that were
rem  started from this folder, then stops the portable PostgreSQL instance.
rem ===========================================================================

title BOTC local test package - stop
echo ============================================================
echo  BOTC - stop local test package
echo  Root: %ROOT%
echo ============================================================
echo.

echo [1/3] Freeing ports 3000 and 5173
call :kill_port 3000 api
call :kill_port 5173 web

echo [2/3] Stopping node processes started from this folder
where powershell >nul 2>nul
if errorlevel 1 goto :skip_node
powershell -NoProfile -ExecutionPolicy Bypass -Command "$root=$env:BOTC_ROOT; $hit=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -and $_.CommandLine.Contains($root) }); if ($hit.Count -eq 0) { Write-Host '  no node process left' } else { $hit | ForEach-Object { Write-Host ('  kill node PID ' + $_.ProcessId); Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } }"
goto :stop_db

:skip_node
echo [SKIP] powershell not found, node cleanup skipped.

:stop_db
echo [3/3] Stopping portable PostgreSQL
set "PG_CTL="
if exist "%ROOT%\.dev\pg\bin\pg_ctl.exe" set "PG_CTL=1"
if exist "%ROOT%\.dev\pg\pgsql\bin\pg_ctl.exe" set "PG_CTL=1"
if not defined PG_CTL goto :no_pg
where node >nul 2>nul
if errorlevel 1 goto :no_node
where pnpm >nul 2>nul
if not errorlevel 1 goto :db_with_pnpm
where corepack >nul 2>nul
if errorlevel 1 goto :no_pnpm
call corepack pnpm dev:db stop
if errorlevel 1 goto :db_failed
goto :done

:db_with_pnpm
call pnpm dev:db stop
if errorlevel 1 goto :db_failed
goto :done

:no_pg
echo [SKIP] No portable PostgreSQL under .dev, nothing to stop.
goto :done

:no_node
echo [SKIP] Node.js not found, cannot run dev:db stop.
goto :done

:no_pnpm
echo [SKIP] pnpm and corepack not found, cannot run dev:db stop.
goto :done

:db_failed
echo [WARN] dev:db stop returned a non-zero exit code.
echo        Check with pnpm dev:db status

:done
echo.
echo [DONE] Port status:
call :port_state 3000 api
call :port_state 5173 web
call :port_state 55432 postgres
echo.
pause
popd >nul 2>nul
endlocal & exit /b 0

rem ===========================================================================
rem  Subroutines and error branches
rem ===========================================================================
:kill_port
set "PORT_FOUND="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /c:":%~1 " ^| findstr /i "LISTENING"') do call :kill_pid %%p %~1
if not defined PORT_FOUND echo   port %~1 [%~2]: nothing listening
exit /b 0

:kill_pid
echo   kill PID %~1 on port %~2
taskkill /F /T /PID %~1 >nul 2>nul
set "PORT_FOUND=1"
exit /b 0

:port_state
set "PORT_PID="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /c:":%~1 " ^| findstr /i "LISTENING"') do set "PORT_PID=%%p"
if defined PORT_PID echo   port %~1 [%~2]: still in use by PID %PORT_PID%
if not defined PORT_PID echo   port %~1 [%~2]: free
exit /b 0

:err_root
echo [ERROR] Cannot enter the package root: %~dp0..\..
echo         Unzip the package again and keep the folder structure intact.
goto :fatal

:fatal
echo.
pause
popd >nul 2>nul
endlocal & exit /b 1
