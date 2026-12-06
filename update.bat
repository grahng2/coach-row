@echo off
rem Double-click to update Coach Row (Windows). Stop the app first.
setlocal
cd /d "%~dp0"

where git >nul 2>nul || (
  echo git is not installed. Install it from https://git-scm.com.
  goto fail
)
where node >nul 2>nul || (
  echo Node.js is not installed. Install Node 24 ^(LTS^) from https://nodejs.org.
  goto fail
)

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

git pull --ff-only || (
  echo git pull failed ^(local changes or no connection?^).
  goto fail
)
call %PNPM% install --frozen-lockfile || (
  echo Installing dependencies failed ^(see above^).
  goto fail
)

echo.
echo Updated. The next start rebuilds the app automatically ^(takes a few minutes^).
pause
exit /b 0

:fail
echo.
pause
exit /b 1
