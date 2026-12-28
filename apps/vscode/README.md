# Bashboard for VS Code

Run local scripts from the Bashboard sidebar or use **Bashboard: Open Dashboard** for the full editor panel. The extension includes the local Agent and works independently of the desktop app. A trusted workspace and the interpreters used by your scripts are required.

To share a running process with desktop, use the same local `scripts.json` in both apps. Set `bashboard.configPath` to an absolute path and reload the VS Code window. Otherwise the extension uses `BASHBOARD_CONFIG` or the platform default. A remote extension host has its own files and processes.

You can start a script in one window, watch its output, send input or stop it in another. Closing the editor leaves running scripts active. **Stop all** asks for confirmation and affects the current configuration across windows.

The History and Statistics tabs apply to the selected script. Completed runs and logs are written beside the configuration in `scripts.json.runs.json`. Environment fields and output can contain sensitive data. Use a separate config when migrating from the Python app because saving converts arguments to arrays.
