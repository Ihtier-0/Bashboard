#!/usr/bin/env bash
# Linux only. Keep the key and known_hosts outside the user's SSH configuration.
set -euo pipefail
[[ "$(id -u)" != 0 ]] || { echo "Run as an ordinary user" >&2; exit 1; }
umask 077
tmp=$(mktemp -d "${XDG_RUNTIME_DIR:-$HOME}/bashboard-ssh-XXXXXX")
pid=
cleanup() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
port=$(node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
ssh-keygen -q -t ed25519 -N '' -f "$tmp/host"
ssh-keygen -q -t ed25519 -N '' -f "$tmp/client"
cat > "$tmp/sshd.conf" <<END
Port $port
ListenAddress 127.0.0.1
HostKey "$tmp/host"
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AuthenticationMethods publickey
AllowUsers $(id -un)
UsePAM no
DisableForwarding yes
PermitUserEnvironment no
PidFile "$tmp/sshd.pid"
AuthorizedKeysFile "$tmp/client.pub"
END
if [[ -n "${BASHBOARD_TEST_SSHD_LIBEXEC:-}" ]]; then
  printf 'SshdSessionPath "%s/sshd-session"\nSshdAuthPath "%s/sshd-auth"\n' \
    "$BASHBOARD_TEST_SSHD_LIBEXEC" "$BASHBOARD_TEST_SSHD_LIBEXEC" >> "$tmp/sshd.conf"
fi
printf "[127.0.0.1]:%s %s\n" "$port" "$(cat "$tmp/host.pub")" > "$tmp/known_hosts"
cat > "$tmp/ssh.conf" <<END
Host bashboard-fixture
 Hostname 127.0.0.1
 Port $port
 User $(id -un)
 IdentitiesOnly yes
 IdentityAgent none
 IdentityFile "$tmp/client"
 StrictHostKeyChecking yes
 UserKnownHostsFile "$tmp/known_hosts"
 BatchMode yes
 ConnectTimeout 5
END
export BASHBOARD_SSH_CONFIG="$tmp/ssh.conf"
printf '%s\n' '#!/bin/sh' 'exec /usr/bin/ssh -F "$BASHBOARD_SSH_CONFIG" "$@"' > "$tmp/ssh"
chmod 700 "$tmp/ssh"
export PATH="$tmp:$PATH"
sshd -t -f "$tmp/sshd.conf"
"$(command -v sshd)" -D -e -f "$tmp/sshd.conf" >"$tmp/log" 2>&1 &
pid=$!
for i in {1..50}; do
  if grep -q 'Server listening' "$tmp/log"; then break; fi
  if ! kill -0 "$pid"; then cat "$tmp/log"; exit 1; fi
  sleep .1
done
node --experimental-strip-types tests/smoke/native.ts --ssh bashboard-fixture
