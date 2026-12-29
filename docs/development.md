# Developing Bashboard

For everyday use see the [English](../README.md) or [Russian](../README.ru.md) guide. Run the commands below from the repository root with Node.js 24 and npm. The standalone CLI archive includes this guide, but development commands require a source checkout.

## Local development

```sh
npm ci
npm run typecheck
npm test
npm run smoke:desktop
```

`npm test` rebuilds both hosts. Start Electron with `npm run desktop` or run `npm run cli -- --help` after building. For manual tests point `BASHBOARD_CONFIG` at a disposable configuration. If using the legacy fixtures, copy both `tests/scripts.json` and the adjacent `tests/scripts/` directory.

Use `npm run desktop:test` for the edition with examples. Only its Agent seeds a new library. Settings can restore missing examples. Override its library with `BASHBOARD_TEST_CONFIG`. It ignores production overrides, including `--config`. Run `npm run smoke:editions` to check isolation, project files and example workflows.

Write code and commits in English. Keep both user guides in sync. Run `npm run format` before committing source changes. The CI matrix in `.github/workflows/ci.yml` covers Windows, Linux and macOS.

## Shared runtime

- Electron and the VS Code webview share the React UI. Keep native dialogs, clipboard access and opening files in each host. Only the Agent constructs the Engine, runs scripts and writes the library. Clients using the same canonical configuration path share one Agent. Closing a client detaches it.
- Discovery uses a private loopback endpoint and a hard link on a local filesystem. The hosts authenticate before forwarding updates to the UI. Never remove an active endpoint. After reconnecting, refresh state without replaying interrupted mutations. After an Agent crash check for orphan processes before rerunning work.
- Protocol 13 supports live input across compatible clients. For older protocols 4–12, show active runs and recent output. Bind confirmation to the reviewed run IDs. An approval or retry timer still counts as work. Replace the Agent only once idle.
- Preserve both configuration JSON and SQLite when migrating a library. Inline scripts live in SQLite and use temporary files for interpreters and external editors. Keep statistics scoped to the selected script or workflow. Fetch historical logs on demand.
- Use the lowest compatible transfer format. Version 5 adds optional settings and automation rules. Remap references and import rules paused. Keep credentials, webhook secrets and execution state out of exports. Only the Agent resolves keychain references.
- Retain manual input on every platform. The Linux waiting indicator uses a `/proc` heuristic for pipes. PTYs combine stdout and stderr. An SSH or Docker disconnect can leave work running on the target.

## Packaging and integration tests

| Target | Build | Check |
| --- | --- | --- |
| Desktop | `npm run package:desktop` and `npm run package:desktop:test` | `npm run smoke:packaged -- RELEASE_EXE TEST_EXE` with the unpacked executables |
| VS Code | `npm run package:vscode` and `npm run package:vscode:test` | `npm run smoke:vscode` and `npm run smoke:vscode:test` with disposable profiles |
| CLI | `npm run package:cli` | The packager extracts the archive, checks the guides, binaries, help and versions, then writes a SHA-256 file. |

Desktop and CLI packages go to `release/`, test desktop builds to `release/test/`. Find the VSIX files in `apps/vscode/` and `dist/test/vscode/`. Set `VSCODE_EXECUTABLE_PATH` to reuse an installed editor. For Remote, install on the remote extension host and check that its dashboard and CLI share the same remote configuration. The Agent runtime needs `node:sqlite`. A Node.js 24 installation on PATH provides a fallback.

On headless Linux prefix GUI checks with `xvfb-run -a`. Set `BASHBOARD_TEST_WSL=1` on Windows with a configured WSL distribution. Use `BASHBOARD_STRICT_MONITOR=1` to require full process visibility.

Keep `agent.cjs`, `bashboard.cjs`, `pty/` and `keyring/` together outside ASAR. Allow npm lifecycle scripts for native Linux builds. Both editions package only the build host's native PTY and keyring by default. Electron includes English and Russian locales. esbuild bundles React and xterm into the UI, so keep them in devDependencies to avoid shipping duplicate copies.

For a different extension host use `npm run package:vscode -- --target linux-x64` with the matching native modules. Set `BASHBOARD_KEYRING_DIR` to a node_modules directory containing the pinned native packages and `BASHBOARD_PTY_DIR` to a directory containing e.g. `linux-x64/pty.node` built from the pinned node-pty version. To combine all available pairs in one VSIX, use `npm run package:vscode -- --universal` and `npm run smoke:vscode -- --universal`. The same flags work with the test edition.

For native checks, build first or set `BASHBOARD_TEST_AGENT` to an absolute bundled Agent path.

- `npm run smoke:native -- --keychain` checks secret storage, restart and redaction. On Linux use `bash tests/smoke/secret-service.sh` for an isolated keyring.
- `npm run smoke:native -- --pty` checks a POSIX terminal. Substitute `--ssh ALIAS` or `--docker CONTAINER` for a disposable trusted target. Linux also supports a loopback fixture via `bash tests/smoke/ssh.sh`.
- On macOS use `bash tests/smoke/dmg.sh` with one release and one test DMG. Check signing and notarization separately.

## Upgrade tests

Keep trusted previous builds in the ignored `release/upgrade/` directory. They are optional local fixtures. For 1.0.0, use Agent 0.15.0 to exercise live review and replacement, and 0.16.0 to test compatible input. The number after the old Agent path is its protocol version.

```sh
node --experimental-strip-types tests/smoke/upgrade.ts release/upgrade/0.15.0/agent.cjs 12 dist/desktop/agent.cjs
node --experimental-strip-types tests/smoke/upgrade.ts release/upgrade/0.16.0/agent.cjs 13 dist/desktop/agent.cjs
```

Installer tests install, upgrade and uninstall the application and verify that the library survives. Use a disposable environment without an existing installation or running instance. On Windows run in PowerShell.

```powershell
.\tests\smoke\installer-windows.ps1 -Previous 'release\upgrade\Bashboard Setup 0.16.0.exe' -Current 'release\Bashboard Setup 1.0.0.exe'
```

On Debian or Ubuntu run as root with dependencies installed.

```sh
bash tests/smoke/installer-linux.sh release/upgrade/bashboard-next_0.16.0_amd64.deb release/bashboard-next_1.0.0_amd64.deb
```

## GitHub Releases

Pushes to branches, pull requests and manual runs build and test both editions on Windows, Linux and macOS. These runs check the release file set locally on each runner and upload no artifacts.

Only a pushed `v*` tag that matches the version in the manifests can publish. For example, `v1.0.0` requires version `1.0.0`. After all three jobs pass, the release job attaches the production desktop packages, CLI archives, platform-specific VSIX files and a combined SHA-256 manifest to the existing tag with generated notes. Each VSIX targets the runner's OS and architecture because the Agent uses native modules. The intermediate Actions artifacts for tag builds expire after one day.

This workflow never creates a tag or publishes to the VS Code Marketplace. Test packages stay on the runners.

## Verify a local Windows and Linux x64 release

Stage the NSIS installer, two portable executables, two AppImages, DEB, four VSIX files (release and test for Windows x64 and Linux x64) and both CLI archives in a fresh directory. Keep the matching build directories for byte comparisons.

```sh
npm run release:verify -- STAGING_DIRECTORY --write
npm run release:verify -- STAGING_DIRECTORY
```

The first command creates a new SHA-256 manifest. The second checks the exact file set and digests. For the eight release packages omit the four test builds and add `--public` to both commands. On Windows add `--require-signed` to enforce Authenticode for that set. Verification runs locally.
