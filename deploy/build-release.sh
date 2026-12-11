#!/bin/sh
set -eu

project=$(cd "$(dirname "$0")/.." && pwd)
release=$(mktemp -d "${TMPDIR:-/tmp}/maestro-release.XXXXXX")
cd "$project"

npm run build >&2
npm run test:library >&2

cp package.json package-lock.json "$release/"
cp -R dist server deploy/maestro.service deploy/Caddyfile deploy/env.example "$release/"
rm "$release/server/library.test.js"
(
  cd "$release"
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund --os linux --cpu x64 >&2
)
printf '%s\n' "$release"
