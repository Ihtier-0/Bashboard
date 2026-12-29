# Bashboard

[Русский](README.ru.md) · [Build and test](docs/development.md)

Run local scripts from a desktop app or VS Code. Either client works independently. Open the same configuration on the same host to share one Agent. Start a script in desktop, answer a prompt in VS Code and see the result in both windows.

## Release notes for 1.0.0

- Desktop, CLI and VS Code use Agent protocol 13. A new client can follow a running workflow and send input to a 0.16.0 or 0.17.0 Agent. After all clients close and the idle Agent exits, the next client starts its bundled version.
- Windows x64 has a setup program and portable EXE. Linux x64 has AppImage and deb builds. The CLI ZIP for Windows and tar.gz for Linux include native terminal and secret store modules. Run `node bashboard.cjs --version` with Node.js 24 to check the extracted version offline.
- In VS Code 1.90 or later, install the VSIX for the machine that runs your scripts. Choose `bashboard-win32-x64-1.0.0.vsix` for Windows x64 or `bashboard-linux-x64-1.0.0.vsix` for Linux x64, including a remote Linux host or WSL. For macOS, match the architecture of the extension host. Test builds start with `bashboard-test-`.

### Upgrade and rollback

1. Pause automatic runs, finish tasks and close all clients. Wait for the Agent to exit. Back up `scripts.json` and `scripts.json.sqlite` together. Keep separate copies of linked files and the previous installers.
2. Check SHA-256 against a trusted copy of the checksums. Install the matching edition, open the same configuration and check a script’s source, the last run and a workflow graph before resuming automation.
3. To roll back, first stop the Agent as above and save the current files in a separate folder. Reinstall the previous version and restore the matching pair of backup files at their original path. Restore linked files and check secrets in the system keychain. Changes made after the backup remain in the newer copy.

## Choose a build

- **Bashboard** starts with an empty library on a fresh install and keeps existing libraries intact.
- **Bashboard Test** has a separate library shared by desktop and VS Code on the same host. A fresh library includes **62 scripts and 19 editable workflows**. In an existing test profile choose **Settings → Add examples** to add missing samples while keeping edits. Deleted samples stay deleted until you use this action. In VS Code run **Bashboard Test: Open Dashboard**.

### Try the examples

Install Node.js on the Agent host for workflows and most demos. Shells and project tools require their own runtimes. Windows PowerShell, CMD and BAT target Windows. Sample project files go in a new `Bashboard-samples-` directory next to the configuration.

- **Automation** includes six paused rules. Open **Automatic run** to review and enable one. Try the daily, weekday or interval schedule, change `input.txt` or save a JSON file in the sample `inbox`. The webhook creates a local address and token only when enabled. Both expire on Agent restart.
- **Remote · Set destination first** contains SSH and Docker examples with regular and interactive PTY input. Replace the placeholder in Edit with your trusted SSH host alias or running container name. Until then the Agent blocks launch.
- **Profiles** compares Dev and Production previews. To try the keychain, set a disposable `DEMO_TOKEN` in the **Demo · Keychain** profile in Settings. **Run parameters** demonstrates required fields, numeric bounds and log masking with the dummy value `demo-123`.
- **Monitoring** shows a child TCP listener on loopback port 43127 (Enter or 90 seconds to stop), UDP on 43128, an intentionally missing TCP port 43129 and a bounded CPU and RAM load. Inspect them in **Processes**. **Log tools** demonstrates rotation, streaming JSON, a PTY progress bar and clickable file locations.
- Workflows 05, 06 and 14 fail intentionally. In 07 and 13 type into the waiting nodes. In 08 fill out the form. In 09 use the arrow keys. Workflows 12 and 18 simulate deployment. In 15 follow the parallel branches and joins. Stop 16 to cancel both workers.
- Export **Import & export** and import it under another name. Workflow 17 includes its dependencies and writes a new temporary `invoice.json`. Open the file from the final node’s output. Workflow 19 runs the same script six times. Keep at least six history entries and enable slowdown notifications to compare the last run with the previous five.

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
- **Execution.** Different scripts can run concurrently. A second run of the same script is blocked. Closing a window leaves processes running. **Stop all** asks for confirmation and affects all clients sharing the configuration. The Agent exits after five minutes without clients, active scripts or enabled automatic rules.

## Projects, templates and profiles

- In **+ → Add script**, start from a Bash, PowerShell, Python, Node.js or CMD template. **⋯ → Use as template** copies a script into an unsaved draft. Check the source, paths and arguments before saving.
- In **Project and environment**, choose a project folder or leave it blank for a global script. VS Code also offers **Use workspace folder**. The project filter includes workflows by their steps. Folder discovery can assign the scanned directory to imported scripts.
- Under **Settings → Environment profiles**, create a profile and assign it to scripts. Per-script variables override profile values. Ordinary variables go into SQLite and exports in plain text. Mark confidential values as **Secret**. The Agent stores those in the host keychain. Linux needs an unlocked Secret Service. If storage is unavailable, the operation fails. Only exact values are masked in output.
- After import, enter the profile secrets again and verify project paths. Files with project, profile or remote settings require 0.9.0 or later. A profile grants its scripts access to its variables, including secrets. Review the code first.

## Automatic runs

Choose **⋯ → Automatic run** on a script or workflow. Open **Settings → Automatic runs** to review, edit, pause or remove rules. One rule per item, up to 64 per library. Rules stay local. Run parameters need defaults for required fields. Avoid interactive scripts. Workflows with manual approvals cannot run unattended. Busy targets are skipped.

- **Schedule** runs at a local time on the Agent host. Choose every day, weekdays or specific days. The editor shows the host time zone and the next run. A missing time during the spring clock change is skipped. A repeated time runs once. **Interval** accepts 1–10,080 minutes.
- **Watch** monitors a trusted file or folder on the Agent host. For folders, enter up to 12 comma-separated file name patterns such as `*.ts, *.tsx`. Use `*` for any text and `?` for one character. Enable subfolders if needed. Creating, editing, renaming or deleting a matching file triggers a run. Existing files are the baseline. Bursts are combined, with a two-second cooldown. Avoid watching files the task writes.
- Folder scans skip symbolic links, dotfiles and common dependency and build folders. Each rule covers up to 128 folders and 5,000 entries. The Agent pauses the rule if a watched folder becomes unavailable or exceeds these limits. Select a smaller or accessible folder to resume.
- **Pause** keeps the schedule or watch settings and lets any current run finish. **Resume** uses the saved settings or your edits. The Agent restores rules at startup and skips missed runs. The rule shows up to ten recent triggers, including skipped and blocked attempts. Check **History** for the outcome of each actual run.
- **Webhook** creates a temporary address on `127.0.0.1` for one item. Save the Authorization value when it appears. From the same host, send an empty POST with `Authorization: Bearer <token>`. Never forward the port. HTTP 202 means started, 409 means busy, 422 means blocked and 429 means too many requests. Replacing the webhook, disabling it or restarting the Agent revokes access.
- Enabled rules keep the Agent running with both windows closed. After a reboot, open Bashboard to start the Agent again. **Stop all** stops active jobs and leaves rules enabled. Desktop can stay available for notifications with **Settings → Keep in system tray when closing**, off by default.

## Remote execution

- Install the extension in a trusted VS Code Remote workspace. The Agent, configuration, file pickers and keychain use the extension host. Its library is separate from the desktop library on another machine.
- For a Bash or sh script, **Run on** can send the local source to POSIX `sh` over SSH or to a running Docker container. Use an SSH alias or `user@host` with an already trusted host key and noninteractive authentication, or a container name. Install the corresponding client on the Agent host. The working directory applies to that client. Use `cd` in the script to change remote directories.
- Sending configured variables, including profile secrets and workflow outputs, requires explicit permission on the script. Import and templates reset it. With PTY off the script consumes stdin. Process metrics and Stop apply to the local client. Verify remote processes separately after disconnecting.

## Interactive terminal (PTY)

Select **Edit → Interactive terminal (PTY)** and save. Start the script and click **Output**, or select its running workflow node. Arrow keys, Tab, Ctrl+C and pasted text go straight to the program. Use Ctrl+Shift+F for log search. The Agent keeps the session alive while you switch clients. Focusing or resizing the terminal updates the program’s screen size.

- Try **Test → Interactive terminal · PTY** or workflow **09** in Bashboard Test. Select the second node, use the arrows to choose a color and press Enter. Resize the pane to see the dimensions change.
- PTY combines output and errors, including terminal control sequences. A program may echo typed text into history. Keep secret input hidden at the prompt. For machine-readable workflow results or the Linux waiting indicator, leave PTY off. Existing scripts keep their mode. Export files containing PTY settings require 0.10.0 or later.
- Selecting SSH or Docker in **Run on** enables PTY. Existing remote scripts need the checkbox enabled manually. The target needs POSIX `sh`, `stty`, `head -c` and `base64 -d`. The client sends the source with echo off, then restores the terminal for input. **Copy command** for a remote script copies the non-interactive version. Use **Run** for an interactive session.

## Run parameters

Open **Edit → Run parameters → Add parameter**. Choose a unique key, a label, a type, a default if appropriate and how to pass the value. Reorder fields with the arrows. Save the script and click **Run** to review the command. Scripts without fields start immediately.

- **Text**, **Number**, **Checkbox**, **Choice**, **Path** and **Secret** are available. Numbers support minimum and maximum values. Put each choice on its own line. A path can be entered manually or selected with the file or folder picker. A checkbox passes `true` or `false`.
- **Argument** appends one value after the fixed arguments. Spaces and quotes stay in that value. An empty optional argument preserves its position. **Environment variable** maps the key `region` to `BASHBOARD_PARAM_REGION`. CMD, batch files, npm, Make and VS Code tasks use the environment for parameters. Read these values as data in your scripts. Copied commands exclude the environment.
- **Secret** uses a one-time environment value. No default, preview value or clipboard copy is stored. The Agent masks exact matches in new stdout and stderr. Avoid printing transformed secrets. Other defaults are saved in plain text with the script.
- Desktop and VS Code collect all script and step parameters before starting a workflow or folder selection. Cancel any form to cancel the entire launch. Retries reuse their step’s values. Choose **Processes → Restart** to enter fresh values while the original process continues running. Automatic runs need defaults for all required fields.

In **Bashboard Test**, open **Run form · All field types** to try all six fields. This example reports only whether a demo token was supplied.

## Reading the statistics

The summary covers all filtered runs. Success rate counts successful runs divided by all attempts, including failures and cancellations. Duration includes time waiting for input. Choose a metric above the chart to update the median, P95, mean, minimum and maximum across all filtered runs. The sample count excludes missing values and includes real zeros. Use **Older** and **Newer** to page through 30 runs at a time. The vertical scale stays the same across pages. The trend compares the latest successful run with the median of the previous five successful runs in the filter. A slowdown is highlighted if the increase is at least 25% and at least 100 ms.

CPU time and peak resident memory are sampled for the launched process. A shell or WSL launcher can delegate work to other processes outside these measurements. Linux also estimates time spent waiting for input. A dash indicates missing data, including older runs and processes that exit before sampling.

In Settings, **Run history limit** controls how many recent runs to keep for each script and workflow. Enter a whole number from 1 to 250 or use the arrows, then press Enter or click **Done**. The default is 100. On completion Bashboard trims older records for that script or workflow. The live view keeps the latest 500,000 characters. For each completed run SQLite keeps up to three rotating segments of 500,000 characters each. Older segments are discarded.

## Processes and notifications

Open **Processes** below the library. With several runs, search by name, category, PID or port. Each card shows the main process, elapsed time, CPU use and resident memory. CPU can exceed 100% across multiple cores. Expand **Process tree** for cumulative CPU time, memory and listening TCP or bound UDP ports by PID. Detached children, access rights and WSL boundaries may limit visibility.

Select a name to open its output. **Restart** waits for the old run to close. **Stop tree** targets the process group on POSIX and uses Windows tree termination on Windows. The desktop tray menu opens **Active processes** or the output of one of up to ten active scripts. An open editor or confirmation keeps its place.

For a local server, expand **Port check** in the script editor. Choose TCP or UDP, a port and a startup grace period of 0–600 seconds. **Processes** and CLI `status` check whether the main process or a descendant owns the socket on the Agent host. A service holding the same port outside this run does not count. Bashboard sends no network traffic and leaves the script running even if the port is missing. This check covers socket ownership only. Application responses and ports inside SSH, Docker or WSL are outside its scope.

Alerts for failures, successful completion, slower runs and waiting for input (Linux) are on by default. A run at least 25% and 100 ms above the median of the previous five successes gets a slowdown alert in place of the standard success alert. Turn individual alerts off under **Settings → Notifications**. The Agent sends each event once, preferring desktop notifications and otherwise using one connected VS Code host. A client must be connected. Alerts contain the script name and status.

## Working with logs

Open **Log tools** from Output or History for a script or workflow step. Filter by INFO, WARN, ERROR or JSON. Click a file reference to reveal it on desktop or jump to its line in VS Code. Relative paths use the script working directory. Paths with spaces need quotes, for example `"C:\build output\main.ts:12"`.

Press **Ctrl+F** and type a search term. **Aa** matches case and `.*` enables regular expressions. Search covers all pages of the selected output and uses the displayed JSON formatting. **Enter** or **F3** moves to the next match. Hold **Shift** to move back. Turn on **Matching lines** to see and export just those records. Exports keep the original line layout without terminal colors. Review the .log or .txt file before sharing it.

Searching live output takes a snapshot. Click **Refresh results** to include new lines or **Esc** to clear the search. **Pause** holds the view until you click **Resume**. Scripts keep running. If a search exceeds 150,000 matches or takes over 1.8 seconds, narrow the query.

**Combine output** starts with recent text grouped by script and appends updates in Agent delivery order. **Compare logs** freezes the displayed output and compares it with an earlier run in Monaco. Select two completed runs via History for a stable comparison.

## Moving scripts and workflows

Scripts and workflows share one list, including Favorites, Recent and folders. Drag a row onto another to create a folder, onto a folder to join it, or between rows to reorder it. Hover over the terminal or graph icon to see its status. A highlighted icon identifies active work. Amber marks approval, input waits detected on Linux or a pending stop. Green marks success and red marks failure.

- Select **⋯ → Export** beside a script, workflow or folder such as **Test**. Use **+ → Export library** for everything. Expand a row to inspect its contents before sharing. A workflow includes each required script once, even if it lives outside the folder.
- Use **+ → Import from file** and choose a `.bashboard.json` file. Review the entries and choose a destination folder or clear the field for the root. A whole library keeps its folders. Imports add new copies, rename conflicts and reconnect nodes to the new script IDs. No scripts run during import.
- Files support up to 3 MiB, 500 scripts and 100 workflows. They include inline code, arguments, parameter definitions, favorites and environment references. External files and working directories are paths only. Check them on the destination machine. Review code, arguments and environment values for secrets before sharing. Logs, run history, submitted values and profile secret values stay local.
- In **Export library**, select **Include settings** to transfer language, desktop and VS Code themes, notifications, tray preferences and history limit. Inspect the settings and select **Replace current settings** on import to apply them. Reducing the history limit may remove older runs when history is trimmed.
- **Include automatic runs** saves schedules and file or folder watchers for the selected items. Rules on scripts included only as dependencies stay local. Select **Import paused rules** to attach them to new copies. Review the paths and the Agent’s time zone before enabling rules. Recreate webhooks on the destination. Both options are off by default. Files with either option require Bashboard 0.16.0 or later.

## Workflows and categories

Open a running or saved workflow run and click **Timeline**. Each row represents a node. Solid bars show attempts. Striped bars show approval waits and retry delays. Select an attempt to open its output below the chart. The attempt picker also works for short bars. Switch back to **Graph** to see the dependencies. Older Agent versions only provide timings for attempts whose results are still available.

In workflow **Statistics**, **Active time** measures how long at least one node was executing. **Peak parallelism** counts the most nodes executing at once. Approval waits and retry delays each count overlapping intervals once. Different phases can overlap, so their durations do not add up to the total. These four metrics require a run recorded by Agent 0.15.0 or later.

In Bashboard Test, run **11 · Timeline and retries**. Two branches start together, one fails and retries. Approve the join and compare the two attempts of the second node. For an existing test profile choose **Settings → Add examples** first.

Select **+ → New workflow** in the library. Name the workflow and choose the first node’s script below the graph. Use **Next node** to wait for the selected node, or **Parallel node** to share its dependencies. To join branches, select both predecessors under **After**. You can also drag from a node’s **+** to a later node, or click the **+** and then the target. Repeat to remove the link. Repeated uses of the same script must run in sequence.

Use **Undo** and **Redo** in the graph editor or press Ctrl+Z and Ctrl+Shift+Z (Ctrl+Y also works). Text fields keep their own editing shortcuts. The graph undo stack is local to the current edit.

Click a node to open the script pane below the graph. **Output** follows the selected attempt. Type into a running node’s console and press Enter to send a line. **Statistics**, **History** and **Source** refer to the script across all its runs. The tabs above the graph show statistics and history for the whole workflow. Click a history row or a duration bar to reopen the recorded graph. For completed runs, use the run selector above the graph and the attempt selector below it. A log removed by the history limit is marked unavailable. Drag the divider to resize the log. Drag the canvas to pan, use **+** and **−** to zoom, and click the percentage to reset the zoom.

- **Retries** allows up to five extra attempts one second apart. **Stop all steps on failure** cancels the other branches after the last failed attempt. With this disabled, independent branches finish and blocked steps are skipped.
- **Require approval** pauses a step when its dependencies succeed. Approve once per step in any connected client within 30 minutes. Retries reuse that approval.
- **Pass output** gives a step the redacted stdout of each direct dependency in `BASHBOARD_STEP_1`, `BASHBOARD_STEP_2`, etc. Numbers match the editor. The Agent strips one trailing line break. Limits are 4 KiB per result and 16 KiB combined. Oversized values or null bytes fail the receiving step before launch. Read values as data and keep secrets out of stdout.
- The Agent reserves all scripts in the plan until the workflow ends. Close a window or CLI without stopping it. Use **Stop workflow** to cancel all its steps. A workflow supports up to 64 steps, six running at once. SQLite keeps completed workflow runs, their graphs and individual attempt IDs across Agent restarts. Duration includes approvals and retries. Output size includes all attempts. Each attempt uses the script’s own history limit, so an older log may expire while its graph remains. Deleting a workflow removes its stored workflow history and keeps the scripts and their logs. Interrupted work does not resume automatically.
- Start a new workflow with three sequential steps, two parallel branches and a join, or a check followed by approval. Assign a script to each node. On a saved workflow, **⋯ → Use as template** creates an independent graph referencing the same scripts. History and automatic rules stay with the original.
- Use the **⋯** menu on a folder to choose scripts and workflows in the selected project. Available and independently running scripts start checked. Select a workflow explicitly to include all its steps, even those outside the folder. If two selections share a script, the latest selection wins. **Run** starts idle selections. **Stop** cancels the selected active runs, including pending approvals. **Export folder** includes the whole folder and dependencies regardless of checkboxes.
- In Bashboard Test open **Folder runs → ⋯** and check **10 · Review a preview**. **Choose a target** is deselected automatically. Leave **Runtime details** checked, run both items, choose a target and approve the second step in the graph.

## Command line

Use Node.js 24. Keep `bashboard.cjs`, `agent.cjs`, `pty/` and `keyring/` together in the extracted CLI folder or in desktop resources. From a built checkout, use `npm run cli -- list`. Commands share the same Agent and library as the graphical clients.

```sh
node bashboard.cjs list
node bashboard.cjs run "Build"
node bashboard.cjs status
node bashboard.cjs logs "Build" --follow
node bashboard.cjs logs "Build" "Test" --level WARN --tail 10 --follow
node bashboard.cjs logs "Build" --history --tail 5
node bashboard.cjs logs "Build" --run RUN_ID --contains timeout
node bashboard.cjs restart "Build"
node bashboard.cjs stop "Build"
node bashboard.cjs stats "Build" --json
node bashboard.cjs workflow "Build" "Test"
node bashboard.cjs workflow --list
node bashboard.cjs workflow --stats "Release" --json
node bashboard.cjs workflow --name "Release" --detach
node bashboard.cjs workflow --status
node bashboard.cjs workflow --approve RUN_ID 3
node bashboard.cjs workflow --stop RUN_ID
node bashboard.cjs run "Build" --describe
node bashboard.cjs workflow --name "Release" --describe
node bashboard.cjs workflow --history "Release"
node bashboard.cjs workflow --history "Release" --run RUN_ID
```

Use `stats SCRIPT` or `workflow --stats NAME_OR_ID` for one item’s retained runs. The `metrics` object gives sample counts and distributions for each measure. A missing series is `null`. Read `workflow --history NAME_OR_ID --run RUN_ID` for the node intervals of one saved run.

Use `logs SCRIPT --history` for saved run IDs and summaries, newest first. Here `--tail N` limits the number of runs. Use `logs SCRIPT --run RUN_ID` to read one saved log.

For log output, `--tail N` takes the last N lines per script after filtering. Combine `--level` with `--contains` for a case-insensitive text match. Multiple scripts get labels. Add `--follow` to stream until the selected active runs finish, or `--tail 0 --follow` for new output only. Use `--json` without `--follow` for one object or an array of script results.

Use `--describe` to see fields without starting a run. With `run`, `restart` or `workflow`, pass `--params-stdin` and pipe a UTF-8 JSON object up to 1 MiB. Use `{"name":"Ada"}` for one script and `{"2":{"name":"Ada"}}` for step 2 of a saved workflow or inline sequence. Omitted values use defaults. Pipe secrets from a protected source to keep them out of shell history and command arguments. Use `--history` to read retained workflow runs from SQLite.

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
- Desktop and VS Code automatically replace an incompatible older Agent when it is idle. With protocols v4–v12 you can inspect active scripts, workflow steps and their latest output. Wait for them to finish, or choose **Stop and update** and confirm the list. This stops the displayed runs and cancels their workflows, including pending approvals and retries. If the task list changes, review it again. With earlier protocols, finish work in the previous version and click **Reconnect**. If the Agent is newer, update your client.
- Agents shipped through 0.6.0 lack the immediate restart command. When upgrading across incompatible protocols from those releases, close old clients for that library and leave the new dashboard open. It reconnects automatically after the old Agent exits following five idle minutes. Versions 0.6.0 and 0.6.1 both use protocol v6 and can share an Agent.
- Relative file paths resolve from the configuration folder. Relative working directories resolve from the project or the configuration folder. The default working directory is the file's parent for linked files and the project or configuration folder for inline scripts. Running, copying a command or externally editing an inline script creates a temporary file. Save changes while the Agent is running. Normal shutdown removes the temporary file.
- Copy command targets PowerShell on Windows and POSIX shells on Linux and macOS. It omits per-script environment values. Select `wsl` for Bash on Windows. The System32 `bash.exe` launcher uses WSL automatically. CMD rejects arguments containing double quotes or newlines.

Use trusted configurations. Reference environment variables with `{"API_TOKEN":"${env:MY_TOKEN}"}`. The Agent resolves values on launch and masks exact matches in new output. Configuration files, backups, SQLite and external files are unencrypted. Keep secrets out of code, arguments and logs. Transformed values and older logs can still contain secrets.
