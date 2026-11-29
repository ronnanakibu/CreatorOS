#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${ROOT_DIR}"

if command -v bun >/dev/null 2>&1; then
  exec bun run scripts/restore.ts "$@"
elif command -v npx >/dev/null 2>&1; then
  exec npx tsx scripts/restore.ts "$@"
else
  echo "ERROR: Neither bun nor npx/tsx is available to run scripts/restore.ts" >&2
  exit 1
fi
