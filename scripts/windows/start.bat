@echo off
setlocal EnableExtensions
pushd "%~dp0..\.." >nul 2>nul
if errorlevel 1 goto :err_root
set "ROOT=%CD%"

rem ===========================================================================
rem  BOTC Windows local test package - start
rem  ASCII only: no non-ASCII text, no code page switching, no special symbols.
rem  Flow: node check - pnpm via corepack - first run install - port check - dev
rem  Stop with stop.bat in the same folder.
rem ===========================================================================

title BOTC local test package - start
echo ============================================================
echo  BOTC - Windows local test package
echo  Root: %ROOT%
echo ============================================================
echo.

rem ---- 1. Node.js 20 or newer ----
where node >nul 2>nul
if errorlevel 1 goto :err_no_node
set "NODE_MAJOR="
for /f "delims=v." %%v in ('node -v') do set "NODE_MAJOR=%%v"
if not defined NODE_MAJOR goto :err_node_parse
set "NODE_NUM="
set /a NODE_NUM=NODE_MAJOR 2>nul
if not defined NODE_NUM goto :err_node_parse
if %NODE_NUM% LSS 20 goto :err_old_node
echo [OK] Node.js 20 or newer detected.
echo.

rem ---- 2. pnpm through corepack ----
set "PINNED="
for /f "tokens=2 delims=:" %%v in ('findstr /c:packageManager "%ROOT%\package.json"') do set "PINNED=%%v"
if defined PINNED set "PINNED=%PINNED: =%"
if defined PINNED set "PINNED=%PINNED:"=%"
if defined PINNED set "PINNED=%PINNED:,=%"
if defined PINNED echo [INFO] package.json pins %PINNED%

where corepack >nul 2>nul
if errorlevel 1 goto :err_no_corepack
echo [INFO] Activating pnpm through corepack. The first run needs network.
call corepack enable >nul 2>nul

set "PNPM_NOW="
set "VER_FILE=%TEMP%\botc-pnpm-version.txt"
if not defined TEMP goto :warn_pnpm_unknown
call corepack pnpm --version > "%VER_FILE%" 2>nul
if exist "%VER_FILE%" set /p PNPM_NOW=<"%VER_FILE%"
if exist "%VER_FILE%" del "%VER_FILE%" >nul 2>nul
if not defined PNPM_NOW goto :warn_pnpm_unknown
echo [INFO] pnpm reports version %PNPM_NOW%
if not defined PINNED goto :pnpm_done
call :compare_version
goto :pnpm_done

:warn_pnpm_unknown
echo [WARN] Could not read the pnpm version. Continuing anyway.
echo [WARN] If install fails, run corepack enable once and try again.

:pnpm_done
set "PNPM=pnpm"
where pnpm >nul 2>nul
if not errorlevel 1 goto :pnpm_bin_ready
set "PNPM=corepack pnpm"
echo [WARN] pnpm is not on PATH, falling back to corepack pnpm.
echo [WARN] If pnpm dev cannot find pnpm, run corepack enable in an admin prompt.

:pnpm_bin_ready
echo.

rem ---- 3. Port check ----
call :check_port 3000 api
if errorlevel 1 goto :fatal
call :check_port 5173 web
if errorlevel 1 goto :fatal
call :check_port 55432 postgres
if errorlevel 1 goto :fatal

rem ---- 4. Dependencies, install on first run only ----
if exist "%ROOT%\node_modules\.modules.yaml" goto :skip_install
echo [INFO] First run: pnpm install. About 300MB, network required.
call %PNPM% install
if errorlevel 1 goto :err_install
goto :start_dev

:skip_install
echo [INFO] node_modules found. Skipping pnpm install.

:start_dev
if not defined ENABLE_TEST_BOTS set "ENABLE_TEST_BOTS=true"
if not defined BOT_LATENCY set "BOT_LATENCY=300"
echo [INFO] Test bots: ENABLE_TEST_BOTS=%ENABLE_TEST_BOTS% BOT_LATENCY=%BOT_LATENCY%
echo.
echo [INFO] Starting pnpm dev. The first run downloads portable PostgreSQL 16.
echo [INFO] Wait for the api and web lines, then open http://localhost:5173
echo [INFO] Stop with scripts\windows\stop.bat
echo.
call %PNPM% dev
set "DEV_CODE=%ERRORLEVEL%"
echo.
echo [EXIT] pnpm dev finished with exit code %DEV_CODE%.
echo        If PostgreSQL is still running, run scripts\windows\stop.bat
pause
popd >nul 2>nul
endlocal & exit /b %DEV_CODE%

rem ===========================================================================
rem  Subroutines and error branches
rem ===========================================================================
:compare_version
set "PINNED_VER=%PINNED:*@=%"
if "%PINNED_VER%"=="%PNPM_NOW%" goto :same_version
echo [WARN] pnpm version differs: pinned %PINNED_VER%, running %PNPM_NOW%.
echo [WARN] corepack still resolves the pinned version on its own. Continuing.
goto :eof

:same_version
echo [OK] pnpm version matches package.json.
goto :eof

:check_port
set "PORT_PID="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /c:":%~1 " ^| findstr /i "LISTENING"') do set "PORT_PID=%%p"
if not defined PORT_PID exit /b 0
echo [ERROR] Port %~1 [%~2] is already in use by PID %PORT_PID%.
echo         Inspect: netstat -ano ^| findstr :%~1
echo         Free it: taskkill /PID %PORT_PID% /F
echo         If this is a leftover run, execute scripts\windows\stop.bat first.
exit /b 1

:err_root
echo [ERROR] Cannot enter the package root: %~dp0..\..
echo         Unzip the package again and keep the folder structure intact.
goto :fatal

:err_no_node
echo [ERROR] Node.js not found. Node.js 20 or newer is required.
echo         Download: https://nodejs.org/en/download
goto :fatal

:err_node_parse
echo [ERROR] Cannot parse the Node.js version. Run node -v and check the output.
echo         Download: https://nodejs.org/en/download
goto :fatal

:err_old_node
echo [ERROR] Node.js is too old. Node.js 20 or newer is required.
echo         Current major version: %NODE_MAJOR%
echo         Download: https://nodejs.org/en/download
goto :fatal

:err_no_corepack
echo [ERROR] corepack not found. It ships with Node.js 20 or newer.
echo         Reinstall Node.js LTS, or run: npm install -g corepack
goto :fatal

:err_install
echo [ERROR] pnpm install failed.
echo         Common causes: network or proxy down, antivirus locking files,
echo         non-ASCII or very long path, missing Visual C++ runtime.
echo         See the local test guide in the docs folder.
goto :fatal

:fatal
echo.
pause
popd >nul 2>nul
endlocal & exit /b 1
