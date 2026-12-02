#!/usr/bin/env bash
# Runs `claude plugin validate` on the marketplace and every plugin.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v claude >/dev/null || { echo "claude CLI not found; install it to validate" >&2; exit 1; }
claude plugin validate .
for d in plugins/*/; do
  claude plugin validate "$d"
done
