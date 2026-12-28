# Bashboard project notes

Use Node.js 24 and npm. See [NEXT.md](NEXT.md) for build and packaging commands.

- Keep code and commit messages in English. Mirror README.md in README.ru.md.
- Use the common React UI for Electron and VS Code. Only the Agent owns the Engine, running scripts and persistence. Native dialogs and clipboard stay in each host.
- Keep analytics scoped to the selected script. Preserve the Linux stdin detection heuristic and manual input on all platforms.
- Use temporary configurations for tests. Run `npm run format`, `npm run typecheck`, `npm test` and `npm run smoke:desktop` before shipping.
