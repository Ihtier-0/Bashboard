#!/usr/bin/env bash
# Keep the entire login collection and its D-Bus session local to this test.
set -euo pipefail
umask 077
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME=$tmp XDG_RUNTIME_DIR="$tmp/run" XDG_CONFIG_HOME="$tmp/config" XDG_DATA_HOME="$tmp/data"
unset DBUS_SESSION_BUS_ADDRESS SSH_AUTH_SOCK GNOME_KEYRING_CONTROL
mkdir -m 700 "$tmp/run"
timeout 60 dbus-run-session -- bash -eu <<'SESSION'
export GNOME_KEYRING_CONTROL="$XDG_RUNTIME_DIR/keyring"
mkdir -m 700 "$GNOME_KEYRING_CONTROL"
head -c 36 /dev/urandom | base64 | gnome-keyring-daemon --foreground --unlock --components=secrets --control-directory="$GNOME_KEYRING_CONTROL" &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" || true' EXIT
for i in {1..80}; do
  if [[ -S "$GNOME_KEYRING_CONTROL/control" ]]; then break; fi
  sleep .1
done
gnome-keyring-daemon --start --components=secrets --control-directory="$GNOME_KEYRING_CONTROL"
node --experimental-strip-types tests/smoke/native.ts --keychain
SESSION
