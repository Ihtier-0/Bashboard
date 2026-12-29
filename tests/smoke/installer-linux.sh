#!/usr/bin/env bash
# Run only in a clean disposable Debian/Ubuntu root with the dependencies installed.
# Input packages must be trusted, local release builds.
set -euo pipefail
[[ $# == 2 && "$(id -u)" == 0 ]] || { echo "Run inside a disposable root with OLD.deb NEW.deb" >&2; exit 1; }
package=bashboard-next
app=/opt/Bashboard
agent="$app/resources/agent.cjs"
launcher=/usr/bin/bashboard-next
[[ ! -e "$app" && ! -e "$launcher" && ! -L "$launcher" ]] || exit 1
if dpkg-query -W "$package" >/dev/null 2>&1; then echo "Already installed" >&2; exit 1; fi
for file in "$@"; do
  [[ "$(dpkg-deb -f "$file" Package)" == "$package" ]]
  [[ "$(dpkg-deb -f "$file" Architecture)" == "$(dpkg --print-architecture)" ]]
done
old=$(dpkg-deb -f "$1" Version)
new=$(dpkg-deb -f "$2" Version)
dpkg --compare-versions "$old" lt "$new"
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
check() {
  [[ "$(dpkg-query -W -f='${Status} ${Version}' "$package")" == "install ok installed $1" ]]
  [[ -x "$launcher" && "$(readlink -f "$launcher")" == "$app/$package" ]]
  [[ -s "$app/resources/app.asar" && -s /usr/share/applications/bashboard-next.desktop ]]
}
dpkg -i "$1"
check "$old"
node --experimental-strip-types tests/smoke/package-state.ts seed "$agent" "$dir"
dpkg -i "$2"
check "$new"
[[ "$(node "$agent" --version)" == "$new" ]]
node --experimental-strip-types tests/smoke/package-state.ts verify "$agent" "$dir"
sha256sum "$dir/fixture.json" "$dir/fixture.json.sqlite" > "$dir/checksums"
dpkg --purge "$package"
[[ ! -e "$app" && ! -L "$launcher" && ! -e "$launcher" && ! -e /usr/share/applications/bashboard-next.desktop ]]
if dpkg-query -W "$package" >/dev/null 2>&1; then exit 1; fi
sha256sum --check "$dir/checksums"
echo "DEB $old -> $new install, upgrade, purge and library preservation OK"
