#!/bin/sh
set -eu

project=$(cd "$(dirname "$0")/.." && pwd)
release=$(mktemp -d "${TMPDIR:-/tmp}/maestro-release.XXXXXX")
cd "$project"

npm run build >&2
npm test >&2

cp package.json package-lock.json "$release/"
cp -R dist server deploy/maestro.service deploy/maestro-analyzer.service deploy/Caddyfile deploy/env.example deploy/backup.sh deploy/maestro-backup.service deploy/maestro-backup.timer "$release/"
rm "$release"/server/*.test.js
(
  cd "$release"
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund --os linux --cpu x64 >&2
)
printf '%s\n' "$release"
