# Bashboard for VS Code

Version 1.0.0 uses Agent protocol 13. Sessions on 0.16.0 or 0.17.0 can finish while you work in the new client. On a shared machine, use the same release of Desktop and the extension. Keep a backup of the library files together before updating. For rollback, close the clients, wait for the Agent to exit and restore both files with the previous version.

Open **Bashboard** in the activity bar or run **Bashboard: Open Dashboard**. Select a script or workflow in the sidebar to open it in a reusable tab. The tab includes the library only while the sidebar is hidden. The extension includes the local Agent and works without the desktop app. Use a trusted workspace with the interpreters you need installed on the extension host. Older VS Code builds may need Node.js 24 on PATH.

- Add a name and code with **+ → Add script**. Leave **File** empty to store the source in SQLite. Choose an existing file to edit it in place.
- Use the folder search button to review scripts, npm scripts, Make targets and simple VS Code tasks before importing. Importing never runs them.
- Use **Run** and **Stop** in the list. Open **…** to copy, edit or remove a script. Type in live output and press Enter to send a line. Search output with Ctrl+F. History and statistics refer to the selected script.
- In **Settings → Theme**, choose **VS Code** to follow the current window’s colors, including custom editor, sidebar and terminal backgrounds. This choice is independent of the desktop theme. The embedded editor uses Monaco syntax highlighting.
- New libraries start in English and follow the current VS Code theme. Open Settings to change language, appearance or how many runs to keep per script or workflow. Older records above the limit are removed after the next run.
- Open **Processes** to search active runs by name, PID or port. Expand **Process tree** for CPU time, RAM and ports per PID. To check a local server, set **Port check** in its editor. The Agent reports whether the run or a child owns the expected TCP or UDP port on the extension host without sending network requests. Restart a run or stop its tree here.
- Select a workflow run and open **Timeline** to see parallel nodes, approval waits and retries. Click an attempt to inspect its output. Change the chart metric in **Statistics** to recalculate the summary for the current filter.
- Open **Log tools** from a script or workflow step. Combine streams, filter by severity, inspect JSON, open local files or compare runs. Use **Ctrl+F** for text or regex search across pages, **Matching lines** to export the results and **Refresh results** to include new output.
- Completion, failure, slowdown and Linux input alerts are enabled by default. Change them in Settings. Desktop has priority when both clients are connected.
- Filter History by status, date range and exit code. Statistics includes a chart of recent runs, comparison and a duration trend. CPU and memory measurements cover the launched process. A dash means no sample.
- Use **Open file** for the native VS Code editor. For inline scripts, save the temporary file while the Agent is running.

Use **Project and environment → Use workspace folder** in the script editor to assign a script to a folder. **Settings → Environment profiles** manages reusable variables. Mark confidential values as **Secret** to store them in the extension host’s keychain. Linux requires Secret Service. Ordinary variables are included in exports. Re-enter secrets after importing. Use **+ → Add script** to start with a template or **⋯ → Use as template** to reuse existing code.

In VS Code Remote, install the extension on the workspace host. Check the execution location in the library footer. For scripts on other hosts, choose **Run on** with Bash or sh. Use an SSH host with an already verified key and batch authentication or a running container. The target needs POSIX sh, stty, head -c and base64 -d. Forwarding configured variables requires explicit permission. Stop disconnects the local client and remote jobs may continue.

Enable **Edit → Interactive terminal (PTY)** to use arrow keys, Tab and Ctrl+C directly in **Output**, including on workflow nodes. The focused panel sets the shared terminal size. Ctrl+Shift+F opens search. Selecting SSH or Docker enables PTY. Enable it manually on older entries. An interactive program can echo input into history. Leave PTY off for line input, separate process streams and Linux waiting detection. Remote **Copy command** uses pipes.

Choose **⋯ → Automatic run** for a script or workflow. Set a time and days of the week, a repeating interval, or watch a trusted file or folder on the Agent host. Enter file names or patterns such as `*.ts, *.tsx` and enable subfolders if needed. Avoid watching files the task writes. Open **Settings → Automatic runs** to pause, resume or remove rules and review the last ten triggers. Active rules keep the Agent alive after you close VS Code. Use non-interactive scripts with defaults. Webhooks accept empty authenticated POSTs from the same host until the Agent exits. Save the token when shown and keep the port private. Rules stay local.

Drag scripts and workflows into the same folders. Terminal and graph icons show status. Use **⋯ → Export** on a row or folder, **+ → Export library** for all items and **+ → Import from file** to preview a `.bashboard.json` file. Workflows include their scripts. Imports add copies without running them. Check for secrets in code and arguments before sharing. External files are referenced by path. History stays local.

Select **+ → New workflow** to create a graph. Use **Next node** or **Parallel node** to add scripts and **After** to join branches. Click a node to inspect live output or select a previous attempt below the graph.

Use **Edit → Run parameters** to add text, numeric, checkbox, choice, path or secret fields. Click **Run** to review the command. Secrets are sent once through the environment and exact matches are masked in output.

This release contains no samples. The separate **Bashboard Test** extension includes 62 example scripts and 19 editable workflows and connects to the test desktop library. Choose **Settings → Add examples** in an existing test profile. Automatic runs start paused. Set a trusted SSH host or container name before running remote samples. Run workflow 09, select the second node, choose a color with the arrows and press Enter.

Use **+ → Export library** to include settings. Select **Include automatic runs** to transfer schedules and file or folder watchers. Review and select each option again on import. Imported rules are paused until enabled. Webhooks, profile secret values and logs stay on the original host.

To share processes with desktop, set `bashboard.configPath` to the same absolute local path and reload VS Code. Otherwise the extension uses `BASHBOARD_CONFIG` or the platform default. The first client supplies the process environment. A remote extension host has its own files and processes.

Select a workflow to open the graph. Use Undo and Redo when editing the graph. Select a node for the full script pane and type directly into its running console. The Statistics and History tabs above the graph cover the workflow. Completed runs and graphs survive Agent restarts. Use **Workflows** to save sequences or parallel branches, choose retries, pass redacted stdout to dependent steps, and approve or stop a run started from any client. Start a new graph from a built-in template or use **⋯ → Use as template** on a saved workflow to reuse its scripts. The folder menu lets you select scripts and workflows together. Checking a workflow deselects overlapping items. Review all parameter forms before the first task starts. Use **Processes → Restart** to enter fresh values for a running script.

Closing a window leaves scripts and workflows running. **Stop all** asks for confirmation and affects all clients of this configuration. A disconnected Agent exits after five minutes without active scripts or enabled automatic rules.

Back up `scripts.json` and `scripts.json.sqlite` together after the Agent exits. The database holds workflow definitions, inline scripts, settings and per-script run logs in plain text. The first library change backs up an existing config to `.bak` and converts legacy argument strings to arrays. Reference sensitive environment values with `${env:NAME}`. Avoid secrets in code, arguments and logs.
