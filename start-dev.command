#!/bin/bash
# Double-click to start Coach Row in development mode (nuxt dev, hot reload; macOS). Ctrl-C or closing the window stops it.
cd "$(dirname "$0")" || exit 1

fail() {
  echo
  echo "ERROR: $1"
  read -r -p "Press Enter to close this window..." _
  exit 1
}

command -v node >/dev/null 2>&1 || fail "Node.js is not installed. Install Node 24 (LTS) from https://nodejs.org and double-click start-dev.command again."
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" = "24" ] || echo "WARNING: Coach Row needs Node 24, you have $(node -v). Install Node 24 from https://nodejs.org if something fails."

export COREPACK_ENABLE_DOWNLOAD_PROMPT=0 # the version check below hides output, so a y/n prompt would hang
PNPM=pnpm
if ! command -v pnpm >/dev/null 2>&1; then
  corepack enable >/dev/null 2>&1
  if ! command -v pnpm >/dev/null 2>&1; then
    # Node 25+ no longer ships corepack.
    corepack pnpm --version >/dev/null 2>&1 || fail "pnpm is not installed. Run 'npm install -g pnpm' in Terminal, then try again."
    PNPM="corepack pnpm"
  fi
fi

# Asks before pulling updates from GitHub; never stops the start (COACH_NO_UPDATE_CHECK=1 skips it).
[ -f node_modules/.modules.yaml ] && node scripts/local/coach.mjs update-check

if [ ! -f node_modules/.modules.yaml ] || [ pnpm-lock.yaml -nt node_modules/.modules.yaml ]; then
  echo "Installing dependencies (first time takes a few minutes)..."
  $PNPM install --frozen-lockfile || fail "Installing dependencies failed (see above)."
fi

node scripts/local/coach.mjs dev --open || fail "Coach Row stopped with an error (see above)."
