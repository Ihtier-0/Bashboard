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
  const click = async (selector) => {
    await contents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await delay(80);
  };
  const capture = async (name) => {
    if (process.env.BASHBOARD_SCREENSHOTS) {
      const image = await contents.capturePage();
      require('node:fs').writeFileSync(
        join(process.env.BASHBOARD_SCREENSHOTS, name + '.png'),
        image.toPNG(),
      );
    }
  };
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
  await contents.executeJavaScript(
    "window.dispatchEvent(new KeyboardEvent('keydown',{key:'f',ctrlKey:true}))",
  );
  await waitFor("document.activeElement?.getAttribute('aria-label')==='Search log'");
  await click('.settings-button');
  await contents.executeJavaScript(
    `const choose=(n,v)=>{const select=document.querySelectorAll('.settings select')[n];select.value=v;select.dispatchEvent(new Event('change',{bubbles:true}));};choose(0,'ru');choose(1,'light');`,
  );
  await waitFor("document.documentElement.lang==='ru'&&document.body.dataset.theme==='light'");
  await click('.add');
  await waitFor("!!document.querySelector('dialog .monaco-editor')");
  await contents.executeJavaScript(
    `const nameInput=document.querySelector('input[name=name]');nameInput.focus();document.execCommand('insertText',false,'Inline test');`,
  );
  await contents.executeJavaScript(
    "document.querySelector('.monaco-editor textarea').focus();document.execCommand('insertText',false,'echo hello')",
  );
  await delay(350);
  await capture('form');
  await waitFor("document.querySelector('.view-lines')?.textContent.includes('hello')");
  await click('dialog button[type=submit]');
  await waitFor(
    "document.querySelector('h1')?.textContent==='Inline test'&&document.querySelector('.path').textContent.includes('SQLite')",
  );
  await click('.script.selected .favorite');
  await waitFor("!!document.querySelector('.favorite.pinned')");
  await contents.executeJavaScript(`const rows=document.querySelectorAll('.script'),transfer=new DataTransfer(),box=rows[0].getBoundingClientRect();
   rows[1].dispatchEvent(new DragEvent('dragstart',{dataTransfer:transfer,bubbles:true}));
   rows[0].dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,clientY:box.top+box.height/2}));`);
  await waitFor("document.querySelector('.group')?.textContent.includes('Новая категория')");
  await click('nav button:last-child');
  await waitFor("document.querySelector('.source .view-lines')?.textContent.includes('hello')");
  await capture('source');
  console.log('Search, Russian, light theme, Monaco, inline save, favorite and drag-and-drop OK');
}
run().then(
  () => app.exit(0),
  (e) => {
    console.error(e);
    app.exit(1);
  },
);
