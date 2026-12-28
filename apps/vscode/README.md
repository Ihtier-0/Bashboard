# Bashboard for VS Code

Open **Bashboard** in the activity bar or run **Bashboard: Open Dashboard**. Select a script or workflow in the sidebar to open it in a reusable tab. The tab includes the library only while the sidebar is hidden. The extension includes the local Agent and works without the desktop app. Use a trusted workspace with the interpreters you need installed on the extension host. Older VS Code builds may need Node.js 24 on PATH.

- Add a name and code with **+**. Leave **File** empty to store the source in SQLite. Choose an existing file to edit it in place.
- Use the folder search button to review scripts, npm scripts, Make targets and simple VS Code tasks before importing. Importing never runs them.
- Use **Run** and **Stop** in the list. Open **…** to copy, edit or remove a script. Type in live output and press Enter to send a line. Search output with Ctrl+F. History and statistics refer to the selected script.
- In **Settings → Theme**, choose **VS Code** to follow the current window’s colors, including custom editor, sidebar and terminal backgrounds. This choice is independent of the desktop theme. The embedded editor uses Monaco syntax highlighting.
- New libraries start in English and follow the current VS Code theme. Open Settings to change language, appearance or how many runs to keep per script. Older runs above the limit are removed when that script next finishes.
- Select **Processes** to inspect live PIDs, resource use, child processes and ports. Restart a run or stop its tree here.
- Use **Log tools** to filter severity, inspect JSON, open local code locations, compare runs or export plain text. Output can combine several selected streams.
- Completion, failure and Linux input alerts are enabled by default. Change them in Settings. Desktop has priority when both clients are connected.
- Filter History by status, date range and exit code. Statistics includes a chart of recent runs, comparison and a duration trend. CPU and memory measurements cover the launched process. A dash means no sample.
- Use **Open file** for the native VS Code editor. For inline scripts, save the temporary file while the Agent is running.

Select **+** beside **Workflows** to create a graph. Use **Next node** or **Parallel node** to add scripts and **After** to join branches. Click a node to inspect live output or select a previous attempt below the graph.

Use **Edit → Run parameters** to add text, numeric, checkbox, choice, path or secret fields. Click **Run** to review the command. Secrets are sent once through the environment and exact matches are masked in output.

This release contains no samples. The separate **Bashboard Test** extension includes 28 example scripts and six editable workflows and connects to the test desktop library.

To share processes with desktop, set `bashboard.configPath` to the same absolute local path and reload VS Code. Otherwise the extension uses `BASHBOARD_CONFIG` or the platform default. The first client supplies the process environment. A remote extension host has its own files and processes.

Open **Workflows** to save sequences or parallel branches, choose retries, pass redacted stdout to dependent steps, and approve or stop a run started from any client. Use the menu beside a category to start idle scripts or stop running ones. Steps reserved by a workflow are excluded.

Closing a window leaves scripts and workflows running. **Stop all** asks for confirmation and affects all clients of this configuration. A disconnected Agent exits after five minutes without active scripts.

Back up `scripts.json` and `scripts.json.sqlite` together after the Agent exits. The database holds workflow definitions, inline scripts, settings and per-script run logs in plain text. The first library change backs up an existing config to `.bak` and converts legacy argument strings to arrays. Reference sensitive environment values with `${env:NAME}`. Avoid secrets in code, arguments and logs.
