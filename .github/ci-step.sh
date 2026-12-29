#!/usr/bin/env bash
# Keep the failed command's context in the Actions summary even without artifacts.
set -euo pipefail
log=$(mktemp)
trap 'rm -f -- "$log"' EXIT
# A detached Electron helper may inherit stdout after the step exits. A file
# keeps the command's exit status independent of when that helper closes a pipe.
if bash --noprofile --norc -eo pipefail "$1" >"$log" 2>&1; then
  cat "$log"
  exit 0
else
  status=$?
fi
cat "$log"
# Escape workflow command data, including newlines in assertion diffs.
# GitHub truncates long annotations. Keep the error and stack instead of the
# last passing tests. Print a useful failure even for a silent shell assertion.
message=$(sed '/^✔ /d; /^﹣ /d' "$log" | tail -n 80 | tail -c 3700)
if [[ -z "$message" ]]; then message="Step exited with status $status"; fi
message=${message//'%'/'%25'}
message=${message//$'\r'/'%0D'}
message=${message//$'\n'/'%0A'}
printf '::error::%s\n' "$message"
exit "$status"
