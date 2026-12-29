# Bashboard development

See [HANDOFF.md](HANDOFF.md) for milestones and outstanding release checks. See [README.md](README.md) for user instructions, data locations and migration. The Python tree is preserved in Git at `bde3a06`. Desktop and the extension share the React UI, Monaco, xterm.js and a local Agent.

## Build and test

Use Node.js 24 and npm. From the repository root run

```sh
npm ci
npm run typecheck
npm test
npm run smoke:desktop
npm run package:vscode
npm run smoke:vscode
npm run package:desktop
npm run package:cli
```

- `npm test` rebuilds both hosts and runs tests against temporary configurations. For real WSL execution tests on a Windows machine with a configured distribution, set `BASHBOARD_TEST_WSL=1`.
- The Electron check starts a script from the real renderer, sends stdin from a second client using the extension bundle and checks the output in History. It also exercises inline console input, sidebar navigation, scrolling, search, language, theme, the Monaco editor, favorites and drag and drop.
- The VS Code check installs the generated VSIX into a disposable profile, opens the dashboard and waits for an authenticated connection to the test Agent. Set `VSCODE_EXECUTABLE_PATH` to an existing VS Code executable or let the test download a stable build. On headless Linux prefix the two smoke commands with `xvfb-run -a`.
- Run desktop from source with `npm run desktop`. Use a temporary `BASHBOARD_CONFIG` when testing. The fixtures in `tests/scripts.json` require the adjacent `tests/scripts/` folder. Copy both to a scratch directory before changing the library.
- Install a local extension build with `code --install-extension apps/vscode/bashboard-1.0.0.vsix`. Its Agent uses the host runtime with a Node.js fallback. The runtime must support `node:sqlite`. Install Node.js 24 on PATH if the editor's runtime is too old.
- Windows packages are NSIS and portable executables. Linux targets AppImage and deb. macOS targets DMG. Desktop packages go into `release/`. The build script disables automatic publishing. The CI matrix builds and tests both clients on each OS.
- Use `npm run format` before committing source changes.

## Native integration checks

Build first. These checks use a temporary library. Set `BASHBOARD_TEST_AGENT` to an absolute bundled `agent.cjs` to check a package instead of `dist/desktop`.

To check an upgrade between trusted release bundles, run `node --experimental-strip-types tests/smoke/upgrade.ts /path/to/0.15.0/agent.cjs 12 /path/to/1.0.0/agent.cjs`. The middle argument is the old protocol number. Use 13 for a compatible 0.16.0 Agent to check input from the new client during the live workflow. The test inspects a live workflow, lets it finish, waits for automatic replacement and checks a restored copy of the JSON and SQLite files.

- `npm run smoke:native -- --keychain` creates one random profile secret, restarts the Agent, verifies the value in a child, checks redaction and deletes the profile. On Linux, `bash tests/smoke/secret-service.sh` runs this with a disposable D-Bus session and GNOME Keyring.
- `npm run smoke:native -- --pty` requires a POSIX host. For a trusted disposable target, use `--ssh ALIAS` or `--docker CONTAINER` in place of `--pty`. The test runs a short interactive shell script and checks quoted arguments and Unicode input. `bash tests/smoke/ssh.sh` starts a loopback-only OpenSSH fixture on Linux under a regular user with ephemeral keys. It requires sshd, ssh, ssh-keygen and a private runtime directory.
- `bash tests/smoke/dmg.sh` on macOS expects exactly one release DMG and one test DMG under `release/` and `release/test/`. It verifies each image, mounts it read-only, checks the app version and PTY helper permissions and runs the packaged Agent's PTY and keychain tests. Signing, Gatekeeper and notarization still require release credentials and separate checks.
- For VS Code Remote use a disposable trusted project. Install the VSIX on the remote extension host. Set the configuration on that host to a test library, open the sidebar and run Open Dashboard twice. Expect a single tab connected to the same Agent as a CLI using the same remote configuration. A remote extension host may translate the workspace URI to a local `file:` URI. Check the actual host, path and Agent connection.
- `npm run package:cli` includes the CLI, Agent, PTY, keyring, license and both READMEs. It checks a fresh extraction and writes a per-platform archive and SHA-256 file in `release/`. Windows uses tar.exe to create ZIP files. Unix uses tar and gzip to preserve executable permissions.

## Installer and release checks

The build fails on a version mismatch between the root manifest, npm lockfile and VS Code manifest. `node dist/desktop/bashboard.cjs --version` and `node dist/desktop/agent.cjs --version` print the product version offline. Protocol 13 also works with clients from 0.16.0 and 0.17.0.

Run from the repository root with Node.js 24. Use only trusted, locally built packages. Check OS installers in disposable environments. They install software, create launchers and invoke the platform uninstaller. Both checks use a synthetic library, run a workflow in the installed version, inspect the upgraded Agent and compare library checksums after uninstall.

- Windows PowerShell with a clean installation slot and no running Bashboard instance, using the current user's registry and a unique temporary install directory
  ```powershell
  .\tests\smoke\installer-windows.ps1 -Previous 'release\Bashboard Setup 0.16.0.exe' -Current 'release\Bashboard Setup 1.0.0.exe'
  ```
- Disposable Debian or Ubuntu root with dependencies installed, no existing Bashboard package and both trusted DEBs in the example paths
  ```sh
  bash tests/smoke/installer-linux.sh /fixture/old.deb /fixture/new.deb
  ```
- Run `npm run smoke:packaged -- "PATH_TO_RELEASE_EXECUTABLE" "PATH_TO_TEST_EXECUTABLE"` against the unpacked programs. Use a graphical session or Xvfb on Linux. Each executable must connect to its own disposable profile.

### Check the Windows x64 and Linux x64 package set

Stage the current set in a **new directory** outside the builder's output tree. Keep the matching build directories in the checkout for byte comparisons. The full QA set contains the NSIS installer, two Windows portable executables, two AppImages, deb, both VSIX files and both CLI archives. For a release-only set omit all three test packages and add `--public` to both commands. This flag checks local filenames and content only.

```sh
npm run release:verify -- STAGING_DIRECTORY --write
npm run release:verify -- STAGING_DIRECTORY
```

The first command refuses to overwrite a checksum manifest. The second requires the same file set and SHA-256 digests. Both check extension identity, version, bundled code and native modules. They require Windows tar.exe or Unix tar and unzip. On Windows they also check EXE product metadata and report Authenticode status. To require signatures on the release-only set run `npm run release:verify -- STAGING_DIRECTORY --public --require-signed` on Windows. Local unsigned packages fail this last check.

When a signing identity is available, supply it through the release environment. Build again with signing enabled, confirm Authenticode, rerun the installer check and calculate fresh checksums. Keep signing keys and passwords out of the repository. No verification command uploads packages.

## Test builds

| Command | Result |
| --- | --- |
| `npm run desktop:test` | Run Electron from the test bundle |
| `npm run package:desktop:test` | Build Windows portable, Linux AppImage or macOS DMG under `release/test/` |
| `npm run package:vscode:test` | Package `dist/test/vscode/bashboard-test-1.0.0.vsix` |
| `npm run smoke:editions` | Rebuild both editions, check release isolation and ensure deleted samples stay deleted |
| `npm run smoke:vscode:test` | Test the packaged test extension with a disposable VS Code profile |

Use `BASHBOARD_TEST_CONFIG` to override only the test library. The test build ignores production overrides, including `--config`. Only the test Agent bundles the example pack from `scripts/examples.mjs`, including the six originals in `tests/scripts.json`. It seeds a new library once. The Settings action can add missing examples to an existing test library. Project examples share a new private folder, with other sources stored inline in SQLite. The test VSIX has independent command, extension and view IDs.

The shared Agent samples root CPU time and peak resident memory every 500 ms when processes are active. It reads Linux procfs, macOS ps or a shared hidden Windows PowerShell process. Samples are best effort and unavailable values remain null. Windows and Linux omit child processes from resource totals. The Linux stdin check also inspects descendants. The SQLite schema migration adds nullable columns and leaves earlier logs intact.

## Run parameters

- Script metadata includes optional typed parameter definitions. The form requests the static invocation once, renders an argument preview locally and sends the current definition with the launch request so another client cannot silently change the bindings.
- The Agent validates configuration, edits, and each set of values. Parameter values are per invocation. Fixed arguments precede typed positional values. Project tools and batch files only accept parameter values via the environment. Secret parameters have no defaults and use the same stream redaction as referenced environment variables.
- The test pack contains 33 editable examples and eleven workflows. A sample workflow exposes the one-based attempt number through `BASHBOARD_ATTEMPT`. Use `npm run smoke:editions` to check sample isolation, project files and branch outcomes.

## Profiles, automation and execution hosts

- Protocol v13 carries project paths, environment profiles, slowdown notifications and automatic rules. Profiles and persistent rules live in SQLite. Profile secrets have random references scoped to the canonical configuration in the system keychain. Only the Agent resolves them. Linux uses Secret Service. Bundle v2 transfers projects, destinations and profile definitions, omitting credentials, transfer consent and rules. Simple bundles retain v1.
- The build copies installed native packages for `@napi-rs/keyring` next to the Agent, outside ASAR. For a multi-platform VSIX or CLI set `BASHBOARD_KEYRING_DIR` to an extra node_modules directory containing the pinned packages for each target. Supported Linux packages use glibc. A missing binary blocks keychain operations. Test credential writes with an isolated disposable configuration.
- The Agent owns schedules and file watches. Daily and weekly times are local to the Agent. Skip missing wall times, repeated times after the first occurrence and timers at least a minute late. Each rule retains ten trigger outcomes. Commands use a revision check, including a second check after async setup. Tests cover clock changes, pause across clients and restarts, and a real folder edit via the renderer.
- Store weekly, folder and paused rules in `automation_v2` so older Agents cannot arm them. A legacy write to `automation` replaces any v2 record for that target. The two tables share the 64-rule budget. Pausing disarms the rule, leaving any current run alone. On resume, take a fresh baseline.
- Folder watches compare metadata after a 450 ms debounce and apply a two-second cooldown. Use non-recursive native listeners for up to 128 directories and 5,000 entries per rule. The root identity check catches moves that leave a handle attached to the old path. An unavailable or oversized tree pauses the rule. Directory notifications require a local filesystem with working native events.
- Active rules suppress idle exit. Webhooks are session-only loopback listeners. Each accepts an empty authenticated POST for one target. No arguments, task identifiers or code are accepted from the caller. Never log the bearer value. See `automation.test.ts` for revocation and connection checks.
- VS Code workspace selection and file operations use the extension host. For SSH and Docker, stdin carries the source and optionally an explicitly approved environment. The client gets the normal host environment. Process termination and measurements cover the client. Verify destination behavior separately. See `remote.test.ts`.
- Check packaged startup on each target, including an unlocked OS keychain, tray restore and a trusted Remote workspace. Use a disposable SSH host with an existing known-hosts entry and a running test container for end-to-end remote checks.

## Terminal sessions

- The Agent owns each node-pty instance. Protocol v13 requires a matching run ID for raw input and resize, with a maximum of 65,536 UTF-16 code units per input frame. Only live PTY panes enable xterm input. Session logs contain merged output, including any echo. The rolling buffer tracks its offset so large streams do not reset xterm on every update. PTY scripts use bundle v3.
- Use Node.js 24 and run `npm ci` with lifecycle scripts enabled for a native Linux build. The pinned node-pty package ships Windows and macOS binaries. To cross-package Linux targets, set `BASHBOARD_PTY_DIR` to a directory with `linux-x64/pty.node` or `linux-arm64/pty.node` built for that architecture from the same package. Keep the worker scripts alongside the native files outside ASAR. Ensure the macOS spawn-helper is executable on the target.
- SSH and Docker run with a terminal and a fixed setup command. The target disables echo and requests the exact amount of encoded input, restores terminal settings, then executes the script. Only the script and explicitly approved environment are transferred. SSH host key verification and batch login stay enabled. The Agent times out setup after one minute.
- Run `tests/typescript/terminal.test.ts` on Linux for shell transfer and interactive workflow checks with local transport fixtures. The two-client PTY test also checks OS process exit after idle shutdown on Windows. The desktop smoke test exercises xterm input in both renderers. Run workflow 09 to check arrow keys and resize manually.

## Workflow timing and statistics

- New workflow graphs store optional timing intervals for each attempt, approval and retry delay. Logs still belong to script history. Older graphs can show retained attempts by ID. Leave absent timing measurements out of aggregate statistics.
- Workflow timing fields were introduced in 0.15.0. Older saved runs may have no samples. Coverage uses the union of intervals per phase. Count overlapping attempts once for active time and use half-open intervals for peak parallelism.
- Run test example 11 and inspect the first failure and successful retry in Timeline. Check both in `workflow --history NAME --run ID` and inspect the series with `workflow --stats NAME`.

## CLI and operations

- Protocol v13 supports parameterized restarts, inline CLI sequences and mixed category requests. Keep restart values private until the old child exits. Stop, Stop all and shutdown clear pending restarts. CLI parameter JSON arrives via stdin only. Treat parser errors as sensitive and avoid including raw input in diagnostics. Exercise the real compiled client with tests/typescript/cli.test.ts.

- Run `npm run cli -- --help` after building. Keep `bashboard.cjs`, `agent.cjs`, `pty/` and `keyring/` together. Use `dist/desktop` for release and `dist/test/desktop` for test.
- The monitor and CLI status share one in-flight inspection. Match responses by run ID. Requests expose only the run's process tree, numeric usage and sockets. On Linux read children from each thread. Keep root resource sampling independent of monitor queries.
- Health reports lifecycle. Optional local port checks match protocol, port and ownership in the current tree. An incomplete sample without a match is unknown. A missing socket after the startup grace period is informational. Do not send probes or restart processes based on this check. Set `BASHBOARD_STRICT_MONITOR=1` for full visibility assertions.
- Desktop tray navigation opens the monitor or current output. Protect open dialogs and check the run ID before following a menu item. An authenticated desktop or extension host receives notifications by default, with no background notification service.
- A live output stream keeps a rolling tail. Each run rotates redacted text in memory and stores up to three segments as one SQLite log on completion. Logs are fetched by run ID for comparison.
- Log tools search all pages of a snapshot. Keep user regex evaluation in the disposable worker and preserve the Blob worker policy in both hosts. The worker limits results to 150,000 hits. Export uses the underlying plain records. Keep per-script fragments separate when merging streams.
- CLI `logs SCRIPT --history` lists summaries. Combine multiple scripts with `--level`, `--contains`, `--tail` and `--follow`. Follow only the original run IDs and flush unfinished lines on completion. No Agent protocol change is required.
- Workflow definitions are revisioned in SQLite. The Agent keeps active jobs and 20 recent runs in memory. Persisted summaries and individual graphs load on demand from workflow_runs. Only job state holds submitted parameter values. Each step is validated before launch. Definitions are snapshotted at launch and participating script IDs are reserved until every process exits. Each attempt follows the normal script history and redaction path. A node records the run ID for each attempt. The graph reads live output only when the script and run IDs match. Completed nodes use the corresponding run log.
- Edges use one-based indices of earlier steps. A repeated script must depend on its prior occurrence. At most six steps run concurrently per job. Stop all also cancels approvals and retry timers. During shutdown the Agent waits for running children.
- In the mixed library, SQLite workflow definitions carry optional positions, category and favorite flags. The shared ordered view merges these positions with scripts.json. Reordering rewrites positions and deleting a positioned workflow shifts later positions.
- Agent protocol v13 adds separate opt-ins for preferences and rules. Format v5 stores library settings and schedules or file watches. Keep v1–v4 for transfers without those fields. Remap targets, drop webhook and execution state, and persist new rules paused in the same SQLite transaction as the import. Recheck the preview on export and reject concurrent settings edits on import.
- Scripts with port checks require bundle v4. Share the supported version list across protocol and file validation. Native pickers use versioned `.bashboard.json` bundles. Validate each item, dependencies and size before import. Remap script and workflow IDs and keep links local to each import. Linked paths stay unchanged. Test with `tests/typescript/folder.test.ts` and the renderer round trip.
- Category commands validate the selected members and run IDs together. Mixed selections check revisions, reservations, overlaps and all supplied fields before any side effects. A workflow owns all of its nodes including those outside the folder. Stop uses the reviewed run IDs. Runtime failures after successful validation are reported per selected item. Test these behaviors with `tests/typescript/workflow.test.ts`, the shared Agent tests and the renderer smoke test.

## Agent ownership and IPC

- `packages/agent` owns the lifecycle and transport. Only the server constructs an Engine. Dialogs, clipboard and opening a file stay in the native hosts. The desktop build places `agent.cjs` outside ASAR, and the VSIX carries its own copy in `dist/`.
- Discovery uses the canonical configuration path, case-folded on Windows. A private endpoint file stores the loopback port and a random key. It lives under `%LOCALAPPDATA%/Bashboard/agents`, `~/Library/Application Support/Bashboard/agents`, or `~/.local/state/bashboard/agents`. Use a local filesystem with hard-link support. POSIX directory and file permissions are restricted to the owner. Windows uses the user profile's inherited ACLs.
- On first start, candidates bind to `127.0.0.1` and atomically publish a complete endpoint using a hard link. Only the winner opens the configuration. After a crash, a candidate must rebind the recorded port and verify ownership before opening the Engine. An occupied port or a failed identity check prevents takeover. Never delete an endpoint while its owner is active.
- The protocol v13 handshake checks both parties with fresh nonces and HMAC-SHA256. The key stays in the hosts and Agent. Requests use correlation IDs, a 4 MiB limit and a 10-second reply deadline. Updates carry status, history summaries and coalesced output deltas. Historical logs load when selected.
- From 0.6.1 a higher protocol version can negotiate an upgrade. Separate proofs bind the current and target versions. The Agent checks `engine.busy` and stops accepting work in the same event-loop turn. An active workflow, including an approval or retry timer, blocks the upgrade. The client never kills a PID or removes an endpoint.
- Desktop and VS Code can review active runs from authenticated peers speaking v4–v12. Only a scoped list and recent output reach the renderer. The host binds a single-use confirmation to the displayed run identities and sends guarded stop requests. It never uses `stopAll` for an upgrade. For releases through 0.6.0 the review connection closes on idle so the old timer can run. Clients watch the endpoint and retry after release. See `tests/typescript/agent.test.ts` and the Electron reconnect check.
- Clients reconnect and resync after losing a connection. Interrupted mutations are never replayed automatically. After an Agent crash, check for orphan processes before rerunning a script. There is no recovery of live subprocess handles.

## Migration from the Python app

| Missing or incomplete in the initial port | Current behavior in desktop and VS Code |
| --- | --- |
| Creation without a file path | A name and non-empty code are enough. SQLite stores the code by ID. Existing file links remain external. |
| Editing inside the form, highlighting and file selection | Monaco in both editors, name suggestion on browse, working directory picker and confirmation before discarding changes |
| External editing and protection during a run | Native editors, temporary files for inline scripts and Agent-side edit checks |
| Grouping and reordering | Drop on a root script, reorder by edges, rename by double-click and drag out of groups |
| Language and appearance | English and Russian, system, light and dark themes and a resizable library |
| Output navigation and input | Search shortcuts and highlights, optional local echo, per-run timing and output size |
| Launch options | Desktop `-c` and `--config`, VS Code machine setting, legacy string arguments and relative paths |

Run, stop, copy, delete, ANSI output, independent concurrent scripts, duplicate prevention and Linux waiting detection are shared. Deleting a running script requires confirmation and stops the selected run before removal. Closing the old desktop app stopped scripts after confirmation. Closing either current client detaches it. Use **Stop all** for a confirmed stop across clients.

## Current limits

- A private runtime file provides a path to the interpreter and external editor for inline scripts. Save editor changes before the Agent exits. A copied command for such a script uses this temporary path.
- The Linux waiting indicator applies only to pipes. PTY combines stdout and stderr. A remote disconnect may leave the target running.
- Discovery is static and bounded to 500 results and 15,000 directory entries. It skips symbolic links, generated directories, dynamic tasks and task-specific environments. Imported VS Code tasks use explicit arguments.
- Use profile secrets or environment references. Redaction covers exact referenced values in new process output. History limits are configurable. Keep statistics scoped to a single script.
- Test signed installers and notarization separately before distributing a release.
