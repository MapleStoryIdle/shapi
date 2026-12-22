#!/bin/sh
set -eu
# A parent Bun process can export this even when the caller wants SHAPI.
unset BUN_BE_BUN
self=$(readlink -f -- "$0")
binary=${self%/*}/bin/shapi
if [ ! -f "$binary" ] || [ ! -r "$binary" ] || [ ! -x "$binary" ]; then
    echo 'SHAPI: missing or inaccessible bin/shapi. Extract the complete Linux archive, not just the launcher.' >&2
    exit 1
fi
exec "$binary" "$@"
