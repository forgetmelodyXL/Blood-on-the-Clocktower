@echo off
chcp 65001 >nul
setlocal EnableExtensions
title BOTC 本地测试包 - 启动

rem ===========================================================================
rem  Blood on the Clocktower / Windows 本地测试包（v1）
rem  只做环境检查与启动编排，不改动任何业务代码。
rem  流程：Node >= 20 -> corepack 启用 package.json 里的 pnpm -> 首次 pnpm install
rem        -> 端口检查 -> pnpm dev（由 dev-db.mjs 下载便携 PostgreSQL 16 到 .dev\）
rem  停止：同目录 stop.bat
rem ===========================================================================

pushd "%~dp0..\.." >nul 2>nul
if errorlevel 1 (
  echo [错误] 无法进入仓库根目录：%~dp0..\..
  goto :fatal
)
set "ROOT=%CD%"

echo ============================================================
echo  Blood on the Clocktower - Windows 本地测试包
echo  仓库目录：%ROOT%
echo ============================================================
echo.

rem ---------- 1. Node.js >= 20 ----------
where node >nul 2>nul
if errorlevel 1 goto :err_no_node
set "NODE_MAJOR="
for /f "delims=v." %%v in ('node -v') do set "NODE_MAJOR=%%v"
if not defined NODE_MAJOR goto :err_no_node
if %NODE_MAJOR% LSS 20 goto :err_old_node
for /f "delims=" %%v in ('node -v') do echo [检查] Node.js %%v 满足要求（需要 20 及以上）

rem ---------- 2. pnpm：版本取自 package.json 的 packageManager ----------
set "PM="
for /f "tokens=2 delims=:" %%v in ('findstr /c:packageManager package.json') do set "PM=%%v"
if not defined PM goto :err_no_pm
set "PM=%PM: =%"
set "PM=%PM:"=%"
set "PM=%PM:,=%"
set "PM_VERSION="
for /f "tokens=2 delims=@" %%v in ("%PM%") do set "PM_VERSION=%%v"
if not defined PM_VERSION goto :err_no_pm
echo [检查] package.json 锁定 %PM%

set "PNPM_NOW="
where pnpm >nul 2>nul
if errorlevel 1 goto :pnpm_enable
for /f "delims=" %%v in ('pnpm -v 2^>nul') do set "PNPM_NOW=%%v"
if "%PNPM_NOW%"=="%PM_VERSION%" goto :pnpm_ready

:pnpm_enable
echo [准备] 用 corepack 启用 %PM%（首次需联网下载 pnpm）…
where corepack >nul 2>nul
if errorlevel 1 goto :err_no_corepack
call corepack enable >nul 2>nul
call corepack prepare %PM% --activate
if errorlevel 1 goto :err_corepack
set "PNPM_NOW="
for /f "delims=" %%v in ('pnpm -v 2^>nul') do set "PNPM_NOW=%%v"
if "%PNPM_NOW%"=="%PM_VERSION%" goto :pnpm_ready
echo [错误] pnpm 版本与 package.json 不一致：需要 %PM_VERSION%，当前 %PNPM_NOW%。
echo        处理：删除 PATH 里其他 pnpm（例如 npm install -g pnpm 装的），
echo              或把 corepack 的 shim 目录放到 PATH 最前面，然后重试。
goto :fatal

:pnpm_ready
echo [检查] pnpm %PM_VERSION% 已就绪

rem ---------- 3. 端口检查：占用时给可读提示，而不是 EADDRINUSE 堆栈 ----------
call :check_port 3000 "api"
if errorlevel 1 goto :fatal
call :check_port 5173 "web / Vite"
if errorlevel 1 goto :fatal
call :check_port 55432 "便携 PostgreSQL"
if errorlevel 1 goto :fatal

rem ---------- 4. 依赖：只在首次运行安装 ----------
if not exist "node_modules\.modules.yaml" goto :install
echo [检查] node_modules 已存在，跳过 pnpm install
goto :start_dev

:install
echo [准备] 首次运行：安装依赖（约 300MB，需联网，可能较久）…
call pnpm install
if errorlevel 1 goto :err_install

:start_dev
if not defined ENABLE_TEST_BOTS set "ENABLE_TEST_BOTS=true"
if not defined BOT_LATENCY set "BOT_LATENCY=300"
echo [检查] 测试机器人：ENABLE_TEST_BOTS=%ENABLE_TEST_BOTS%  BOT_LATENCY=%BOT_LATENCY%
echo.
echo [启动] pnpm dev：首次会下载便携 PostgreSQL 16（约 300MB），
echo        随后启动 api :3000 与 web :5173。
echo        浏览器打开 http://localhost:5173
echo        停止：scripts\windows\stop.bat
echo.
call pnpm dev
set "DEV_CODE=%ERRORLEVEL%"
echo.
echo [退出] pnpm dev 已结束（exit=%DEV_CODE%）。
echo        若 PostgreSQL 仍在运行，执行 scripts\windows\stop.bat 清理。
pause
popd >nul 2>nul
endlocal & exit /b %DEV_CODE%

rem ===========================================================================
rem  子过程与错误分支
rem ===========================================================================
:check_port
set "PORT_PID="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /c:":%~1 " ^| findstr /i "LISTENING"') do set "PORT_PID=%%p"
if not defined PORT_PID exit /b 0
echo [错误] 端口 %~1（%~2）已被 PID=%PORT_PID% 占用。
echo        查看：netstat -ano ^| findstr :%~1
echo        结束：taskkill /PID %PORT_PID% /F
echo        若是上次的测试包没退干净，先运行 scripts\windows\stop.bat 再重试。
exit /b 1

:err_no_node
echo [错误] 未找到 Node.js。本测试包需要 Node.js 20 或更高版本。
echo        下载地址：https://nodejs.org/zh-cn/download
echo        安装 LTS 版后重新打开命令行，再双击 start.bat。
goto :fatal

:err_old_node
echo [错误] Node.js 版本过低（当前 %NODE_MAJOR%.x），需要 20 或更高版本。
echo        下载地址：https://nodejs.org/zh-cn/download
goto :fatal

:err_no_pm
echo [错误] 无法从 package.json 读取 packageManager。
echo        请确认 start.bat 位于仓库的 scripts\windows\ 目录下。
goto :fatal

:err_no_corepack
echo [错误] 未找到 corepack（Node.js 20+ 自带）。
echo        处理：重新安装 Node.js LTS，或执行 npm install -g corepack
goto :fatal

:err_corepack
echo [错误] corepack 启用 %PM% 失败。
echo        常见原因：Node 装在 C:\Program Files 下，当前用户无权写入 corepack 目录。
echo        处理：以管理员身份打开终端执行一次 corepack enable，再重试。
goto :fatal

:err_install
echo [错误] pnpm install 失败。
echo        常见原因：网络/代理不可用、杀软锁文件、仓库路径含中文或过长、缺少 VC++ 运行库。
echo        详见 docs\本地测试-Windows.md 的「常见问题」。
goto :fatal

:fatal
echo.
pause
popd >nul 2>nul
endlocal & exit /b 1
