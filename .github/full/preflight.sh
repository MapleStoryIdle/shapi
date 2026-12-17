#!/usr/bin/env bash
# Run on an exported snapshot BEFORE creating a public tag. No network or git writes.
set -euo pipefail
snapshot=${1:?Expected a standalone source directory}
if [[ ! -f "$snapshot/cli/runner-version.json" || ! -f "$snapshot/bun.lock" ]]; then
    echo 'Snapshot must contain the Runner version and dependency lockfile.' >&2
    exit 1
fi
python3 "$(dirname "$0")/privacy.py" "$snapshot"
gitleaks dir --no-banner --redact "$snapshot"
