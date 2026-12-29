# Bashboard development

See [README.md](README.md) for user instructions, data locations and migration. The Python tree is preserved in Git at `bde3a06`. Desktop and the extension share the React UI, Monaco, xterm.js and a local Agent.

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
```

- `npm test` rebuilds both hosts and runs tests against temporary configurations. For real WSL execution tests on a Windows machine with a configured distribution, set `BASHBOARD_TEST_WSL=1`.
- The Electron check starts a script from the real renderer, sends stdin from a second client using the extension bundle and checks the output in History. It also exercises inline console input, sidebar navigation, scrolling, search, language, theme, the Monaco editor, favorites and drag and drop.
- The VS Code check installs the generated VSIX into a disposable profile, opens the dashboard and waits for an authenticated connection to the test Agent. Set `VSCODE_EXECUTABLE_PATH` to an existing VS Code executable or let the test download a stable build. On headless Linux prefix the two smoke commands with `xvfb-run -a`.
- Run desktop from source with `npm run desktop`. Use a temporary `BASHBOARD_CONFIG` when testing. The fixtures in `tests/scripts.json` require the adjacent `tests/scripts/` folder. Copy both to a scratch directory before changing the library.
- Install a local extension build with `code --install-extension apps/vscode/bashboard-0.8.0.vsix`. Its Agent uses the host runtime with a Node.js fallback. The runtime must support `node:sqlite`. Install Node.js 24 on PATH if the editor's runtime is too old.
- Windows packages are NSIS and portable executables. Linux targets AppImage and deb. macOS targets DMG. Desktop packages go into `release/`. The build script disables automatic publishing. The CI matrix builds and tests both clients on each OS.
- Use `npm run format` before committing source changes.

## Test builds

| Command | Result |
| --- | --- |
| `npm run desktop:test` | Run Electron from the test bundle |
| `npm run package:desktop:test` | Build Windows portable, Linux AppImage or macOS DMG under `release/test/` |
| `npm run package:vscode:test` | Package `dist/test/vscode/bashboard-test-0.8.0.vsix` |
| `npm run smoke:editions` | Rebuild both editions, check release isolation and ensure deleted samples stay deleted |
| `npm run smoke:vscode:test` | Test the packaged test extension with a disposable VS Code profile |

Use `BASHBOARD_TEST_CONFIG` to override only the test library. The test build ignores production overrides, including `--config`. Only the test Agent bundles the example pack from `scripts/examples.mjs`, including the six originals in `tests/scripts.json`. It seeds a new library once. The Settings action can add missing examples to an existing test library. Project examples share a new private folder, with other sources stored inline in SQLite. The test VSIX has independent command, extension and view IDs.

The shared Agent samples root CPU time and peak resident memory every 500 ms when processes are active. It reads Linux procfs, macOS ps or a shared hidden Windows PowerShell process. Samples are best effort and unavailable values remain null. Windows and Linux omit child processes from resource totals. The Linux stdin check also inspects descendants. The SQLite schema migration adds nullable columns and leaves earlier logs intact.

## Run parameters

- Script metadata includes optional typed parameter definitions. The form requests the static invocation once, renders an argument preview locally and sends the current definition with the launch request so another client cannot silently change the bindings.
- The Agent validates configuration, edits, and each set of values. Parameter values are per invocation. Fixed arguments precede typed positional values. Project tools and batch files only accept parameter values via the environment. Secret parameters have no defaults and use the same stream redaction as referenced environment variables.
- The test pack contains 29 editable examples and eight workflows. A sample workflow exposes the one-based attempt number through `BASHBOARD_ATTEMPT`. Use `npm run smoke:editions` to check sample isolation, project files and branch outcomes.

## CLI and operations

- Run `npm run cli -- --help` after building. The two files `dist/desktop/bashboard.cjs` and `dist/desktop/agent.cjs` form the standalone Node 24 CLI. The corresponding test pair is in `dist/test/desktop`. Keep each pair together.
- The process monitor requests descendant PIDs and ports while open. Resource sampling remains independent of the monitor. Health is a liveness check. An authenticated desktop or extension host receives notifications by default, with no background notification service.
- A live output stream keeps a rolling tail. Each run rotates redacted text in memory and stores up to three segments as one SQLite log on completion. Logs are fetched by run ID for comparison.
- Workflow definitions are revisioned in SQLite. The Agent keeps active jobs and 20 recent runs in memory. Persisted summaries and individual graphs load on demand from workflow_runs. Only job state holds submitted parameter values. Each step is validated before launch. Definitions are snapshotted at launch and participating script IDs are reserved until every process exits. Each attempt follows the normal script history and redaction path. A node records the run ID for each attempt. The graph reads live output only when the script and run IDs match. Completed nodes use the corresponding run log.
- Edges use one-based indices of earlier steps. A repeated script must depend on its prior occurrence. At most six steps run concurrently per job. Stop all also cancels approvals and retry timers. During shutdown the Agent waits for running children.
- In the mixed library, SQLite workflow definitions carry optional positions, category and favorite flags. The shared ordered view merges these positions with scripts.json. Reordering rewrites positions and deleting a positioned workflow shifts later positions.
- Native pickers use version 1 `.bashboard.json` bundles. Validate each item, dependencies and size before import. Remap script and workflow IDs and keep links local to each import. Linked paths stay unchanged. Test with `tests/typescript/folder.test.ts` and the renderer round trip.
- Category commands validate the selected members and run IDs together. Scripts reserved by workflows are excluded. Test these behaviors with `tests/typescript/workflow.test.ts`, the shared Agent tests and the renderer smoke test.

## Agent ownership and IPC

- `packages/agent` owns the lifecycle and transport. Only the server constructs an Engine. Dialogs, clipboard and opening a file stay in the native hosts. The desktop build places `agent.cjs` outside ASAR, and the VSIX carries its own copy in `dist/`.
- Discovery uses the canonical configuration path, case-folded on Windows. A private endpoint file stores the loopback port and a random key. It lives under `%LOCALAPPDATA%/Bashboard/agents`, `~/Library/Application Support/Bashboard/agents`, or `~/.local/state/bashboard/agents`. Use a local filesystem with hard-link support. POSIX directory and file permissions are restricted to the owner. Windows uses the user profile's inherited ACLs.
- On first start, candidates bind to `127.0.0.1` and atomically publish a complete endpoint using a hard link. Only the winner opens the configuration. After a crash, a candidate must rebind the recorded port and verify ownership before opening the Engine. An occupied port or a failed identity check prevents takeover. Never delete an endpoint while its owner is active.
- The protocol v7 handshake checks both parties with fresh nonces and HMAC-SHA256. The key stays in the hosts and Agent. Requests use correlation IDs, a 4 MiB limit and a 10-second reply deadline. Updates carry status, history summaries and coalesced output deltas. Historical logs load when selected.
- From 0.6.1 a higher protocol version can negotiate an upgrade. Separate proofs bind the current and target versions. The Agent checks `engine.busy` and stops accepting work in the same event-loop turn. An active workflow, including an approval or retry timer, blocks the upgrade. The client never kills a PID or removes an endpoint.
- Desktop and VS Code can review active runs from authenticated peers speaking v4–v6. Only a scoped list and recent output reach the renderer. The host binds a single-use confirmation to the displayed run identities and sends guarded stop requests. It never uses `stopAll` for an upgrade. For releases through 0.6.0 the review connection closes on idle so the old timer can run. Clients watch the endpoint and retry after release. See `tests/typescript/agent.test.ts` and the Electron reconnect check.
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
- Input uses pipes. Linux provides a best-effort waiting indicator. Full PTY support is optional future work.
- Discovery is static and bounded to 500 results and 15,000 directory entries. It skips symbolic links, generated directories, dynamic tasks and task-specific environments. Imported VS Code tasks use explicit arguments.
- Store secrets outside the library. Redaction covers exact referenced values in new process output. There is no system keychain integration. History limits are configurable. Keep statistics scoped to a single script.
- Test signed installers and notarization separately before distributing a release.
