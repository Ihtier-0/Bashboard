#!/usr/bin/env bash
# Build the public file set on each runner. Fail on missing or stale packages.
set -euo pipefail
version=$(node -p 'require("./package.json").version')
target=$(node -p 'process.platform + "-" + process.arch')
out=dist/release-assets
mkdir "$out"
cp "apps/vscode/bashboard-$target-$version.vsix" "$out/"
cli="release/Bashboard-CLI-$version-$target"
case "$RUNNER_OS" in
  Windows)
    cp "$cli.zip" "$out/"
    # Use the same names in the checksum manifest and in GitHub's download URLs.
    cp "release/Bashboard $version.exe" "$out/Bashboard-$version.exe"
    cp "release/Bashboard Setup $version.exe" "$out/Bashboard-Setup-$version.exe"
    ;;
  Linux)
    cp "$cli.tar.gz" "release/Bashboard-$version.AppImage" \
      "release/bashboard-next_${version}_amd64.deb" "$out/"
    ;;
  macOS)
    cp "$cli.tar.gz" "$out/"
    images=(release/Bashboard-"$version"*.dmg)
    [[ ${#images[@]} == 1 ]]
    cp "${images[0]}" "$out/Bashboard-$version-$target.dmg"
    ;;
  *) exit 1 ;;
esac
for asset in "$out"/*; do
  [[ -f "$asset" && -s "$asset" ]]
  echo "$asset"
done
