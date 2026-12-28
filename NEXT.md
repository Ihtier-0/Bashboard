# Bashboard Next

The Electron app and VS Code extension include the same local Agent and React/xterm.js interface. Each host can start the Agent independently. No account or cloud service is required. This preview coexists with the original Python/PySide6 application.

## Develop and test

Use Node.js 24 with npm. From the repository root run

```sh
npm ci
npm run typecheck
npm test
npm run smoke:desktop
```

`npm test` rebuilds both hosts and runs the core and Agent tests on temporary configurations. The Electron smoke test clicks Run in the real renderer, sends stdin from a second client using the extension bundle, and checks the output in History. On a headless Linux machine use `xvfb-run -a npm run smoke:desktop`.

- Run desktop with `npm run desktop`.
- Build the extension with `npm run package:vscode`. Install it with `code --install-extension apps/vscode/bashboard-0.1.0.vsix`. Use the Bashboard sidebar or **Bashboard: Open Dashboard**. Only trusted workspaces are supported.
- Build desktop locally with `npm run package:desktop`. Targets are Windows NSIS and portable, Linux AppImage and deb, and macOS dmg. Artifacts go to `release/`. The script disables automatic publishing.
- Run `npm run format` for the TypeScript sources and tests.

## Sharing a configuration

Point `BASHBOARD_CONFIG` at an absolute path before launching desktop. Set the VS Code setting `bashboard.configPath` to that same path and reload the window. An empty setting uses the extension host's `BASHBOARD_CONFIG`. The defaults are

| Platform | Default path |
| --- | --- |
| Windows | `%APPDATA%/Bashboard/scripts.json` |
| macOS | `~/Library/Application Support/Bashboard/scripts.json` |
| Linux | `$XDG_CONFIG_HOME/bashboard/scripts.json` or `~/.config/bashboard/scripts.json` |

For a safe first run, choose a new path and add a test script. Relative script paths and working directories resolve from the configuration directory. The first client to start the Agent supplies the process environment. Install the required interpreters on that host. Remote extension hosts have a separate environment and separate processes.

Start a script in either app. Both windows show the same process ID, status and output. A second Run for that script is rejected. Other scripts can run concurrently. Send input or stop the script from either window. Closing the windows leaves active scripts running. **Stop all** requires confirmation and applies across windows sharing the configuration. An Agent with no clients and no active processes exits after five minutes.

## Agent ownership and IPC

- `packages/agent` owns the lifecycle and transport. Only the server constructs an Engine. Dialogs, clipboard and opening a file stay in the native hosts. The desktop build places `agent.cjs` outside ASAR, and the VSIX carries its own copy in `dist/`.
- Discovery uses the canonical configuration path, case-folded on Windows. A private endpoint file stores the loopback port and a random key. It lives under `%LOCALAPPDATA%/Bashboard/agents`, `~/Library/Application Support/Bashboard/agents`, or `~/.local/state/bashboard/agents`. Use a local filesystem with hard-link support. POSIX directory and file permissions are restricted to the owner. Windows uses the user profile's inherited ACLs.
- On first start, candidates bind to `127.0.0.1` and atomically publish a complete endpoint using a hard link. Only the winner opens the configuration. After a crash, a candidate must rebind the recorded port and verify ownership before opening the Engine. An occupied port or a failed identity check prevents takeover. Never delete an endpoint while its owner is active.
- The versioned handshake checks both parties with fresh nonces and HMAC-SHA256. The key stays in the hosts and Agent. Requests use correlation IDs, a 4 MiB limit and a 10-second reply deadline. Updates carry status, history summaries and coalesced output deltas. Historical logs load when selected.
- Clients reconnect and resync after losing a connection. Interrupted mutations are never replayed automatically. After an Agent crash, check for orphan processes before rerunning a script. There is no recovery of live subprocess handles.

## Compatibility and limits

- Legacy categories and POSIX argument strings can be imported. The first edit backs up an existing configuration to `.bak`. New files store arguments as arrays. Use a separate file if you still run the Python app. Close the Agent before editing the JSON externally.
- History and statistics are per script. The adjacent `scripts.json.runs.json` retains up to 100 runs per script with up to 500,000 characters per run. Clear resets the shared live display and keeps history. A fresh Agent restores the latest completed log. Environment fields and output are stored in plain text. Keep secrets out of both.
- Input uses pipes. Linux provides a best-effort `/proc` waiting indicator. Manual input is available on every platform. Windows CMD rejects spaces and metacharacters. Copy command targets PowerShell on Windows and POSIX shells elsewhere.
- Next steps include localization, theme controls, drag and drop, syntax highlighting, script discovery, PTY support, WSL paths and configurable history retention. Cross-platform release testing and signing are still required.
