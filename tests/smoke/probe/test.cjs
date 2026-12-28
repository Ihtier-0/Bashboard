const assert = require('node:assert/strict');
const fs = require('node:fs');
const vscode = require('vscode');
const { setTimeout: pause } = require('node:timers/promises');
exports.run = async () => {
  assert(vscode.workspace.isTrusted, 'Expected a trusted empty window');
  const prefix = process.env.BASHBOARD_TEST_NAME;
  const ext = vscode.extensions.getExtension('Ihtier-0.' + prefix);
  assert(ext, 'VSIX not installed');
  assert.equal(ext.packageJSON.version, process.env.BASHBOARD_TEST_VERSION);
  await ext.activate();
  await vscode.commands.executeCommand(prefix + '.scripts.focus');
  await vscode.commands.executeCommand(prefix + '.open');
  await vscode.commands.executeCommand(prefix + '.open');
  const dashboards = () =>
    vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter(
        (tab) =>
          tab.input instanceof vscode.TabInputWebview &&
          tab.input.viewType.endsWith(prefix + '.dashboard'),
      );
  for (let i = 0; i < 100 && !dashboards().length; i++) await pause(50);
  assert.equal(dashboards().length, 1, 'Expected a single reusable dashboard tab');
  for (let i = 0; i < 150; i++) {
    if (fs.existsSync(process.env.BASHBOARD_TEST_READY)) return;
    await pause(100);
  }
  assert.fail('Webview did not connect to the shared Agent');
};
