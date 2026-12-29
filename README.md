# Bashboard

[Русский](README.ru.md) · [Build and test](NEXT.md)

Run local scripts from a desktop app or VS Code. Either client works independently. Open the same configuration on the same host to share one Agent. Start a script in desktop, answer a prompt in VS Code and see the result in both windows.

## Choose a build

- **Bashboard** starts with an empty library on a fresh install and keeps existing libraries intact.
- **Bashboard Test** has a separate library in the `Bashboard Test` folder. A new profile includes 29 scripts and eight editable workflows. The scripts cover the six original Bash demos, all listed interpreters, project tasks and run parameters. Use **Settings → Add examples** in an existing test profile to add missing samples while keeping your edits. Project files go into a new Bashboard-samples directory beside the configuration. Install the matching interpreter or tool to run a sample. Windows PowerShell, CMD and BAT target Windows. Workflow examples require Node.js on PATH. Examples 05 and 06 fail intentionally. In 07 type a name into the second node’s output and press Enter. In 08 fill in the launch form and inspect the next node’s output. The desktop and VS Code test builds share this library. Use **Bashboard Test: Open Dashboard** in the editor. Deleted samples stay deleted until you add examples again.

## First run

1. Open the app or install the VSIX through **Extensions → Install from VSIX…**. In a trusted VS Code window, select Bashboard in the activity bar or run **Bashboard: Open Dashboard**. Scripts and workflows share one searchable list. Selecting either opens the dashboard tab. Hiding the Bashboard sidebar moves the list into the tab.
2. Select **+ → Add script**, enter a name, choose an installed interpreter and type some code. Try `echo "Hello"` with Bash. Leave **File** blank and save the script to store its source in SQLite. Use **Browse** to work on an existing file in place.
3. Press **▶**. Output shows stdout and stderr with ANSI colors. Click in the live output, type at the prompt and press Enter to send one line. Ctrl+U clears your draft. Linux checks for processes waiting on stdin through `/proc`, including child processes. Manual input works on every platform.

New libraries default to English. Desktop follows the operating system theme and the extension follows the current VS Code window, including custom editor, sidebar and terminal colors. Open **Settings** with the gear button to change the language, theme or run history limit. Each client remembers its theme separately. Select **System** on desktop or **VS Code** in the extension to restore the default. The embedded editor uses Monaco syntax highlighting.

## Working with scripts

- **Library.** Star a script to add it to Favorites. Recent sorts by launch time. To reorder, select All and clear the search. Drop a script on the middle of another top-level script to group them or near an edge to reorder. Double-click a category to rename it. Drop a script in the empty area at the bottom to return it to the root.
- **Discovery.** Use the folder search button to scan a directory, filter the preview and select entries. Supported sources include Bash, PowerShell, CMD, Python, Node.js, npm scripts from `package.json`, Makefile targets and simple `tasks.json` tasks. Scanning never runs commands. Dependencies, dynamic tasks and some complex definitions are skipped. Review code before running it.
- **Editing.** The **…** menu includes Copy command, Edit and Delete. Use Monaco in the form or on the Source tab. Open file uses the native VS Code editor or a desktop editor honoring `VISUAL` and `EDITOR`. Editing from Bashboard is disabled while a script is running. Deleting a running script prompts for confirmation and stops it first. Deleting a library entry keeps an external file and removes an inline script's stored source.
- **Output.** Ctrl+F opens search, Enter and Shift+Enter navigate matches and Esc closes search. Enable **Local echo** to leave sent lines visible in this window. This setting defaults to off. Scripts can print their own input to the shared log. Clear resets the shared output view and preserves history. The Agent restores the latest completed log on restart.
- **History and statistics** cover only the selected script. Filter by period, status or exit code. Choose a chart metric and click a bar to see that run's log. Compare two runs in the table below the chart.
- **Execution.** Different scripts can run concurrently. A second run of the same script is blocked. Closing a window leaves processes running. **Stop all** asks for confirmation and affects all clients sharing the configuration. The Agent exits after five minutes without clients or active scripts.

## Run parameters

Open **Edit → Run parameters → Add parameter**. Choose a unique key, a label, a type, a default if appropriate and how to pass the value. Reorder fields with the arrows. Save the script and click **Run** to review the command. Scripts without fields start immediately.

- **Text**, **Number**, **Checkbox**, **Choice**, **Path** and **Secret** are available. Numbers support minimum and maximum values. Put each choice on its own line. A path can be entered manually or selected with the file or folder picker. A checkbox passes `true` or `false`.
- **Argument** appends one value after the fixed arguments. Spaces and quotes stay in that value. An empty optional argument preserves its position. **Environment variable** maps the key `region` to `BASHBOARD_PARAM_REGION`. CMD, batch files, npm, Make and VS Code tasks use the environment for parameters. Read these values as data in your scripts. Copied commands exclude the environment.
- **Secret** uses a one-time environment value. No default, preview value or clipboard copy is stored. The Agent masks exact matches in new stdout and stderr. Avoid printing transformed secrets. Other defaults are saved in plain text with the script.
- Desktop and VS Code collect parameters for each configured step before starting any workflow process. A retry reuses that step’s values. The CLI uses defaults. A missing required value prevents an unattended launch. Category runs skip scripts that need input. Stop and run a parameterized script again to supply new values.

In **Bashboard Test**, open **Run form · All field types** to try all six fields. This example reports only whether a demo token was supplied.

## Reading the statistics

The summary covers all filtered runs. Success rate counts successful runs divided by all attempts, including failures and cancellations. Duration includes time waiting for input. The chart shows up to 30 recent results. The trend compares the latest successful run with the median of the previous five successful runs in the filter. A slowdown is highlighted if the increase is at least 25% and at least 100 ms.

CPU time and peak resident memory are sampled for the launched process. A shell or WSL launcher can delegate work to other processes outside these measurements. Linux also estimates time spent waiting for input. A dash indicates missing data, including older runs and processes that exit before sampling.

In Settings, **Run history limit** controls how many recent runs to keep for each script and workflow. Enter a whole number from 1 to 250 or use the arrows, then press Enter or click **Done**. The default is 100. On completion Bashboard trims older records for that script or workflow. The live view keeps the latest 500,000 characters. For each completed run SQLite keeps up to three rotating segments of 500,000 characters each. Older segments are discarded.

## Processes and notifications

Open **Processes** below the library to see active scripts, elapsed time, PID, CPU use and resident memory. CPU measures the root process and can exceed 100% across multiple cores. Health indicates whether the process is alive or waiting for input. Child PIDs and listening TCP and bound UDP ports are collected on demand. Permissions, detached children and WSL boundaries may limit visibility. Select a name to open its output. **Restart** waits for the old run to close. **Stop tree** targets the process group on POSIX and uses Windows tree termination on Windows.

Alerts for failures, successful completion and waiting for input (Linux) are on by default. Turn individual alerts off under **Settings → Notifications**. The Agent sends each event once, preferring desktop notifications and otherwise using one connected VS Code host. A client must be connected. Alerts contain the script name and status.

## Working with logs

Open **Log tools** in Output or in a History entry. Filter INFO, WARN, ERROR or JSON, format individual JSON lines or export the filtered plain text to a .log or .txt file. Review exports before sharing them. Select a local file reference to reveal it on desktop or jump to its line in VS Code. Relative paths use the script working directory. Ctrl+F in the terminal supports regex highlighting.

**Combine output** starts with recent text grouped by script and appends updates in Agent delivery order. **Compare logs** freezes the displayed output and compares it with an earlier run in Monaco. Select two completed runs via History for a stable comparison.

## Moving scripts and workflows

Scripts and workflows share one list, including Favorites, Recent and folders. Drag a row onto another to create a folder, onto a folder to join it, or between rows to reorder it. Hover over the terminal or graph icon to see its status. A highlighted icon identifies active work. Amber marks approval, input waits detected on Linux or a pending stop. Green marks success and red marks failure.

- Select **⋯ → Export** beside a script, workflow or folder such as **Test**. Use **+ → Export library** for everything. Expand a row to inspect its contents before sharing. A workflow includes each required script once, even if it lives outside the folder.
- Use **+ → Import from file** and choose a `.bashboard.json` file. Review the entries and choose a destination folder or clear the field for the root. A whole library keeps its folders. Imports add new copies, rename conflicts and reconnect nodes to the new script IDs. No scripts run during import.
- Files support up to 3 MiB, 500 scripts and 100 workflows. They include inline code, arguments, parameter definitions, favorites and environment references. External files and working directories are paths only. Check them on the destination machine. Review code, arguments and environment values for secrets before sharing. Logs, run history, submitted values and settings stay local.

## Workflows and categories

Select **+ → New workflow** in the library. Name the workflow and choose the first node’s script below the graph. Use **Next node** to wait for the selected node, or **Parallel node** to share its dependencies. To join branches, select both predecessors under **After**. You can also drag from a node’s **+** to a later node, or click the **+** and then the target. Repeat to remove the link. Repeated uses of the same script must run in sequence.

Use **Undo** and **Redo** in the graph editor or press Ctrl+Z and Ctrl+Shift+Z (Ctrl+Y also works). Text fields keep their own editing shortcuts. The graph undo stack is local to the current edit.

Click a node to open the script pane below the graph. **Output** follows the selected attempt. Type into a running node’s console and press Enter to send a line. **Statistics**, **History** and **Source** refer to the script across all its runs. The tabs above the graph show statistics and history for the whole workflow. Click a history row or a duration bar to reopen the recorded graph. For completed runs, use the run selector above the graph and the attempt selector below it. A log removed by the history limit is marked unavailable. Drag the divider to resize the log. Drag the canvas to pan, use **+** and **−** to zoom, and click the percentage to reset the zoom.

- **Retries** allows up to five extra attempts one second apart. **Stop all steps on failure** cancels the other branches after the last failed attempt. With this disabled, independent branches finish and blocked steps are skipped.
- **Require approval** pauses a step when its dependencies succeed. Approve once per step in any connected client within 30 minutes. Retries reuse that approval.
- **Pass output** gives a step the redacted stdout of each direct dependency in `BASHBOARD_STEP_1`, `BASHBOARD_STEP_2`, etc. Numbers match the editor. The Agent strips one trailing line break. Limits are 4 KiB per result and 16 KiB combined. Oversized values or null bytes fail the receiving step before launch. Read values as data and keep secrets out of stdout.
- The Agent reserves all scripts in the plan until the workflow ends. Close a window or CLI without stopping it. Use **Stop workflow** to cancel all its steps. A workflow supports up to 64 steps, six running at once. SQLite keeps completed workflow runs, their graphs and individual attempt IDs across Agent restarts. Duration includes approvals and retries. Output size includes all attempts. Each attempt uses the script’s own history limit, so an older log may expire while its graph remains. Deleting a workflow removes its stored workflow history and keeps the scripts and their logs. Interrupted work does not resume automatically.
- The **⋯** menu beside a category previews all its scripts, including hidden ones. **Run** starts idle scripts and **Stop** targets the listed active runs. Both skip scripts reserved by workflows.

## Command line

Use Node.js 24. Keep `bashboard.cjs` and `agent.cjs` together in the extracted CLI folder or in desktop resources. From a built checkout, use `npm run cli -- list`. Commands share the same Agent and library as the graphical clients.

```sh
node bashboard.cjs list
node bashboard.cjs run "Build"
node bashboard.cjs status
node bashboard.cjs logs "Build" --follow
node bashboard.cjs restart "Build"
node bashboard.cjs stop "Build"
node bashboard.cjs stats "Build" --json
node bashboard.cjs workflow "Build" "Test"
node bashboard.cjs workflow --list
node bashboard.cjs workflow --name "Release" --detach
node bashboard.cjs workflow --status
node bashboard.cjs workflow --approve RUN_ID 3
node bashboard.cjs workflow --stop RUN_ID
```

Identify scripts by ID or unique exact name. Use `--config FILE` for another library. Add `--wait` to run for the exit status, or `--run RUN_ID` to logs for saved output. An inline sequence checks all names and stops on the first failure. Use `--name` for the dependencies of a saved workflow. With `--detach`, the command prints a run ID and exits. Use the run ID for approval and cancellation.

## Configuration and migration

| Platform | Default path |
| --- | --- |
| Windows | `%APPDATA%/Bashboard/scripts.json` |
| Linux | `$XDG_CONFIG_HOME/bashboard/scripts.json` or `~/.config/bashboard/scripts.json` |
| macOS | `~/Library/Application Support/Bashboard/scripts.json` |

Set `BASHBOARD_CONFIG` or pass `-c PATH` or `--config PATH` to desktop to use a different library. In VS Code user settings, set `bashboard.configPath` to the same absolute path and reload the window. A remote extension host has its own files and processes. The first client to launch the Agent supplies its environment.

**Back up `scripts.json` and `scripts.json.sqlite` together.** Stop your scripts, close the clients and wait for the Agent to exit before copying them. JSON holds IDs, order, categories and launch options. SQLite holds workflow definitions, inline source, run history and preferences. Copy external files separately, including the old `scripts/` directory, preserving relative paths.

- Bashboard reads legacy categories and argument strings. The first library change backs up an existing configuration to `.bak` unless one already exists. Arguments are saved as arrays. Use the original copy to return to the Python client, available in Git at `bde3a06`.
- On database initialization the Agent imports existing sibling `scripts.json.runs.json` and `settings.json` files once. Both remain on disk.
- Desktop and VS Code automatically replace an incompatible older Agent when it is idle. With protocols v4–v6 you can inspect active scripts, workflow steps and their latest output. Wait for them to finish, or choose **Stop and update** and confirm the list. This stops the displayed runs and cancels their workflows, including pending approvals and retries. If the task list changes, review it again. With earlier protocols, finish work in the previous version and click **Reconnect**. If the Agent is newer, update your client.
- Agents shipped through 0.6.0 lack the immediate restart command. When upgrading across incompatible protocols from those releases, close old clients for that library and leave the new dashboard open. It reconnects automatically after the old Agent exits following five idle minutes. Versions 0.6.0 and 0.6.1 both use protocol v6 and can share an Agent.
- Relative paths and working directories resolve from the configuration directory. The default working directory is the file's parent or the configuration directory for inline scripts. Running, copying a command or externally editing an inline script creates a temporary file. Save changes while the Agent is running. Normal shutdown removes the temporary file.
- Copy command targets PowerShell on Windows and POSIX shells on Linux and macOS. It omits per-script environment values. Select `wsl` for Bash on Windows. The System32 `bash.exe` launcher uses WSL automatically. CMD rejects arguments containing double quotes or newlines.

Use trusted configurations. Reference environment variables with `{"API_TOKEN":"${env:MY_TOKEN}"}`. The Agent resolves values on launch and masks exact matches in new output. Configuration files, backups, SQLite and external files are unencrypted. Keep secrets out of code, arguments and logs. Transformed values and older logs can still contain secrets.
