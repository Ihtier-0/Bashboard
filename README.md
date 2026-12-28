# Bashboard

[Русская версия](README.ru.md)

## Desktop and VS Code

The Electron app and the VS Code extension share a local Agent. Start a script in one window and send input, read its live log or stop it in the other. Both clients must use the same local `scripts.json`. The extension also works on its own. Run history and statistics are available per script.

With Node.js 24, run `npm ci`, then `npm run desktop` or `npm run package:vscode`. See [development, testing and storage](NEXT.md) for VSIX installation and configuration. Use a separate config during migration. The Python app expects string arguments, and the preview saves arrays.

The previous Linux application is available in Git at `bde3a06`. The sample Bash scripts in `tests/scripts.json` exercise ANSI output, interactive input and process termination.
