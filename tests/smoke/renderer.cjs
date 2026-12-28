const { app, BrowserWindow } = require('electron');
const { join, dirname } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
require('node:fs').mkdirSync(join(dirname(process.env.BASHBOARD_CONFIG), 'profile'), {
  recursive: true,
});
app.setPath('userData', join(dirname(process.env.BASHBOARD_CONFIG), 'profile'));
app.disableHardwareAcceleration();
app.on('browser-window-created', (_, win) => {
  win.webContents.setBackgroundThrottling(false);
  win.hide();
});
require('../../dist/desktop/main.cjs');

async function run() {
  await app.whenReady();
  const win = BrowserWindow.getAllWindows()[0];
  const contents = win.webContents;
  if (contents.isLoadingMainFrame())
    await new Promise((resolve) => contents.once('did-finish-load', resolve));
  async function waitFor(expression) {
    const limit = Date.now() + 10000;
    while (!(await contents.executeJavaScript(expression))) {
      if (Date.now() > limit)
        throw new Error(await contents.executeJavaScript('document.body.innerText'));
      await delay(50);
    }
  }
  await waitFor("document.querySelector('.controls .primary')?.textContent.includes('Run')");
  await contents.executeJavaScript("document.querySelector('.controls .primary').click()");
  await waitFor("!!document.querySelector('.status.success')");
  await contents.executeJavaScript("document.querySelectorAll('nav button')[2].click()");
  await waitFor("!!document.querySelector('.history-row')");
  await contents.executeJavaScript("document.querySelector('.history-row').click()");
  await waitFor(
    "document.querySelector('.past-console .xterm-rows')?.textContent.includes('received:from-extension')",
  );
}
run().then(
  () => app.exit(0),
  (e) => {
    console.error(e);
    app.exit(1);
  },
);
