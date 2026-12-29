#!/usr/bin/env bash
# Test each packaged Agent directly from a read-only disk image.
set -euo pipefail
[[ "$(uname -s)" == Darwin ]] || { echo "A macOS host is required" >&2; exit 1; }
shopt -s nullglob
mountpoint=$(mktemp -d)
mounted=false
cleanup() {
  if "$mounted"; then hdiutil detach "$mountpoint"; fi
  rmdir "$mountpoint"
}
trap cleanup EXIT
for folder in release release/test; do
  images=("$folder"/*.dmg)
  [[ ${#images[@]} == 1 ]] || { echo "Expected one DMG in $folder" >&2; exit 1; }
  image=${images[0]}
  hdiutil verify "$image"
  hdiutil attach "$image" -readonly -nobrowse -mountpoint "$mountpoint"
  mounted=true
  name=Bashboard
  if [[ "$folder" == release/test ]]; then name="Bashboard Test"; fi
  app="$mountpoint/$name.app/Contents"
  [[ -x "$app/MacOS/$name" && -f "$app/Resources/app.asar" ]]
  version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Info.plist")
  [[ "$version" == "$(node -p 'require("./package.json").version')" ]]
  arch=$(node -p 'process.arch')
  [[ -x "$app/Resources/pty/prebuilds/darwin-$arch/spawn-helper" ]]
  export BASHBOARD_TEST_AGENT="$app/Resources/agent.cjs"
  npm run smoke:native -- --pty
  npm run smoke:native -- --keychain
  hdiutil detach "$mountpoint"
  mounted=false
done
