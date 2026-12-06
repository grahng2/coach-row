@echo off
rem Double-click to start Coach Row in development mode (nuxt dev, hot reload; Windows). Ctrl-C or closing the window stops it.
setlocal
cd /d "%~dp0"

where node >nul 2>nul || (
  echo Node.js is not installed. Install Node 24 ^(LTS^) from https://nodejs.org and double-click start-dev.bat again.
  goto fail
)
for /f %%v in ('node -p "process.versions.node.split('.')[0]"') do set NODE_MAJOR=%%v
if not "%NODE_MAJOR%"=="24" echo WARNING: Coach Row needs Node 24. Install Node 24 from https://nodejs.org if something fails.

set "COREPACK_ENABLE_DOWNLOAD_PROMPT=0"
set "PNPM=pnpm"
where pnpm >nul 2>nul && goto have_pnpm
call corepack enable >nul 2>nul
where pnpm >nul 2>nul && goto have_pnpm
rem Node 25+ no longer ships corepack.
call corepack pnpm --version >nul 2>nul || (
  echo pnpm is not installed. Run "npm install -g pnpm" in a terminal, then try again.
  goto fail
)
set "PNPM=corepack pnpm"
:have_pnpm

rem Asks before pulling updates from GitHub; never stops the start (COACH_NO_UPDATE_CHECK=1 skips it).
rem Kept on one line: cmd has parsed it before the pull can change this file.
if exist node_modules\.modules.yaml (node scripts\local\coach.mjs update-check & if errorlevel 3 (call "%~f0" & exit /b))

set NEED_INSTALL=0
if not exist node_modules\.modules.yaml set NEED_INSTALL=1
if "%NEED_INSTALL%"=="0" (
  powershell -NoProfile -Command "if ((Get-Item pnpm-lock.yaml).LastWriteTime -gt (Get-Item node_modules\.modules.yaml).LastWriteTime) { exit 1 }" || set NEED_INSTALL=1
)
if "%NEED_INSTALL%"=="1" (
  echo Installing dependencies ^(first time takes a few minutes^)...
  call %PNPM% install --frozen-lockfile || (
    echo Installing dependencies failed ^(see above^).
    goto fail
  )
)

node scripts\local\coach.mjs dev --open || (
  echo Coach Row stopped with an error ^(see above^).
  goto fail
)
exit /b 0

:fail
echo.
pause
exit /b 1
