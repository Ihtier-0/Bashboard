# Bashboard Next (development milestone)

The legacy PySide6 application remains in this repository. This new migration introduces a shared TypeScript core and one React/xterm.js UI, hosted by Electron or VS Code. Only per-script statistics are provided, no aggregate analytics dashboard.

## Develop

Install Node.js 24 and run:

```sh
npm install
npm test
npm run build
npm run desktop
```

For VS Code, run `npm run package:vscode` then install the generated VSIX with `code --install-extension apps/vscode/bashboard-0.1.0.vsix`. Alternatively open the `apps/vscode` folder in an extension development host after building. Desktop packages: `npm run package:desktop`.

## Storage and compatibility

- `BASHBOARD_CONFIG` points to an existing scripts.json (VS Code also has the `bashboard.configPath` setting).
- Linux defaults to `~/.config/bashboard/scripts.json`, Windows to `%APPDATA%/Bashboard/scripts.json`, macOS to `~/Library/Application Support/Bashboard/scripts.json`.
- Legacy categories and POSIX string arguments are supported. The first edit saves a `.bak` copy. New JSON stores args as an array; the old Python application cannot read that array, so use a separate config during migration if you also use Python.
- The adjacent `scripts.json.runs.json` holds up to 100 completed runs per script and up to 500,000 characters per run. Output may contain sensitive data; do not put secrets in environment fields or logs. SQLite, configurable retention and secret storage are subsequent milestones.
- Both hosts share source code, not a live process instance. Avoid simultaneous editing/running against the same global config until the shared-agent and locking stage.

## Current milestone

- Script CRUD, categories, search, argument and environment configuration, selection of interpreter, working directory.
- Real subprocesses with streamed stdout/stderr, ANSI display with text/regex search, input via pipe, exit codes, duplicate-run prevention within each host, stop process tree on Windows/POSIX.
- Linux `/proc` input-wait heuristic; other OSes show manual stdin without detection. Windows CMD has conservative argument restrictions; WSL path translation and full PTY support are not implemented.
- Run history and per-script count, success rate, mean, P95, min and max duration, duration chart and per-run output.
- Shared React UI, Electron host, VS Code webview sidebar and editor panel, build and CI config.

## Next milestones

1. Build smoke tests on all three platforms, validate package/VSIX, improve lifecycle (graceful exit before closing host), harden concurrency with a single local agent and authenticated IPC, add history retention and process recovery.
2. Drag and drop, language and theme settings, syntax-highlighted editor, favorites/recent, automatic script discovery and native terminal/PTY mode.
3. Optional richer process monitor, workflow dependencies, per-script alerts and regression detection. No system-wide analytic dashboard.
4. Parameter forms, scheduling, remote hosts, WSL and Docker, secret storage, CLI (only after the core is stable).

No signed installers or marketplace publishing in this milestone.
