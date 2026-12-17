#!/usr/bin/env bash
# Run on an exported snapshot BEFORE creating a public tag. No network or git writes.
set -euo pipefail
snapshot=${1:?Expected a standalone source directory}
[[ -f "$snapshot/cli/runner-version.json" && -f "$snapshot/bun.lock" ]]
python3 "$(dirname "$0")/privacy.py" "$snapshot"
gitleaks dir --no-banner --redact "$snapshot"
