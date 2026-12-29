#!/usr/bin/env bash
# Keep the failed command's context in the Actions summary even without artifacts.
set -euo pipefail
log=$(mktemp)
trap 'rm -f -- "$log"' EXIT
if bash --noprofile --norc -eo pipefail "$1" 2>&1 | tee "$log"; then
  exit 0
else
  status=$?
fi
# Escape workflow command data, including newlines in assertion diffs.
message=$(tail -n 110 "$log" | tail -c 10000)
message=${message//'%'/'%25'}
message=${message//$'\r'/'%0D'}
message=${message//$'\n'/'%0A'}
printf '::error::%s\n' "$message"
exit "$status"
