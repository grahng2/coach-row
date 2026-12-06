#!/bin/bash
# Double-click to update Coach Row (macOS). Stop the app first.
cd "$(dirname "$0")" || exit 1

fail() {
  echo
  echo "ERROR: $1"
  read -r -p "Press Enter to close this window..." _
  exit 1
}

command -v git >/dev/null 2>&1 || fail "git is not installed. Run 'xcode-select --install' in Terminal, or install git from https://git-scm.com."
command -v node >/dev/null 2>&1 || fail "Node.js is not installed. Install Node 24 (LTS) from https://nodejs.org."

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

git pull --ff-only || fail "git pull failed (local changes or no connection?)."
$PNPM install --frozen-lockfile || fail "Installing dependencies failed (see above)."

echo
echo "Updated. The next start rebuilds the app automatically (takes a few minutes)."
read -r -p "Press Enter to close this window..." _
