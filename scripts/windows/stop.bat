@echo off
chcp 65001 >nul
setlocal EnableExtensions
title BOTC 本地测试包 - 停止

rem ===========================================================================
rem  Blood on the Clocktower / Windows 本地测试包（v1）
rem  停止流程：释放 3000 / 5173 -> 清理本仓库的 node 进程 -> pnpm dev:db stop
rem ===========================================================================

pushd "%~dp0..\.." >nul 2>nul
if errorlevel 1 (
  echo [错误] 无法进入仓库根目录：%~dp0..\..
  goto :fatal
)
set "ROOT=%CD%"
set "BOTC_ROOT=%ROOT%"

echo ============================================================
echo  停止 BOTC 本地测试包
echo  仓库目录：%ROOT%
echo ============================================================
echo.

echo [1/3] 释放 api / web 端口（3000 / 5173）
call :kill_port 3000 "api"
call :kill_port 5173 "web / Vite"

echo [2/3] 清理从本仓库启动的 node 进程
where powershell >nul 2>nul
if errorlevel 1 goto :skip_node
powershell -NoProfile -ExecutionPolicy Bypass -Command "$root=$env:BOTC_ROOT; $hit=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -and $_.CommandLine.Contains($root) }); if ($hit.Count -eq 0) { Write-Host '  没有需要清理的 node 进程' } else { $hit | ForEach-Object { Write-Host ('  结束 node PID ' + $_.ProcessId); Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } }"
goto :stop_db

:skip_node
echo [跳过] 未找到 powershell，跳过 node 进程清理。

:stop_db
echo [3/3] 停止便携 PostgreSQL
set "PG_CTL="
if exist ".dev\pg\bin\pg_ctl.exe" set "PG_CTL=.dev\pg\bin\pg_ctl.exe"
if exist ".dev\pg\pgsql\bin\pg_ctl.exe" set "PG_CTL=.dev\pg\pgsql\bin\pg_ctl.exe"
if not defined PG_CTL goto :no_pg
where node >nul 2>nul
if errorlevel 1 goto :no_node
where pnpm >nul 2>nul
if errorlevel 1 goto :no_pnpm
call pnpm dev:db stop
if errorlevel 1 goto :db_failed
goto :done

:no_pg
echo [跳过] .dev\pg 下没有 pg_ctl.exe，数据库尚未下载，无需停止。
goto :done

:no_node
echo [跳过] 未找到 Node.js，无法执行 pnpm dev:db stop。
goto :done

:no_pnpm
echo [跳过] 未找到 pnpm，无法执行 pnpm dev:db stop。
goto :done

:db_failed
echo [警告] pnpm dev:db stop 返回非 0，可用 pnpm dev:db status 确认状态。

:done
echo.
echo [完成] 端口状态：
call :port_state 3000 "api"
call :port_state 5173 "web / Vite"
call :port_state 55432 "便携 PostgreSQL"
echo.
pause
popd >nul 2>nul
endlocal & exit /b 0

rem ===========================================================================
rem  子过程与错误分支
rem ===========================================================================
:kill_port
set "PORT_FOUND="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /c:":%~1 " ^| findstr /i "LISTENING"') do (
  echo   结束端口 %~1（%~2）的 PID %%p
  taskkill /F /T /PID %%p >nul 2>nul
  set "PORT_FOUND=1"
)
if not defined PORT_FOUND echo   端口 %~1（%~2）没有监听进程
exit /b 0

:port_state
set "PORT_PID="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /c:":%~1 " ^| findstr /i "LISTENING"') do set "PORT_PID=%%p"
if defined PORT_PID echo   端口 %~1（%~2）：仍被 PID=%PORT_PID% 占用
if not defined PORT_PID echo   端口 %~1（%~2）：空闲
exit /b 0

:fatal
echo.
pause
popd >nul 2>nul
endlocal & exit /b 1
