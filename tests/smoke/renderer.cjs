const { app, BrowserWindow, dialog } = require('electron');
const { join, dirname } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
require('node:fs').mkdirSync(join(dirname(process.env.BASHBOARD_CONFIG), 'profile'), {
  recursive: true,
});
app.setPath('userData', join(dirname(process.env.BASHBOARD_CONFIG), 'profile'));
app.disableHardwareAcceleration();
// Only hide the desktop window. The webview fixture already starts with show:false.
// Explicitly hiding it would also suspend xterm's intersection-based rendering.
app.once('browser-window-created', (_, win) => {
  win.webContents.setBackgroundThrottling(false);
  win.hide();
});
const exportPath = join(dirname(process.env.BASHBOARD_CONFIG), 'result.log');
const folderPath = join(dirname(process.env.BASHBOARD_CONFIG), 'Test.bashboard.json');
dialog.showSaveDialog = async (options) => ({
  canceled: false,
  filePath: options.defaultPath?.endsWith('.json') ? folderPath : exportPath,
});
const watchRoot = join(dirname(process.env.BASHBOARD_CONFIG), 'watch-sample');
require('node:fs').mkdirSync(watchRoot, { recursive: true });
dialog.showOpenDialog = async (options) => ({
  canceled: false,
  filePaths: [options.properties.includes('openDirectory') ? watchRoot : folderPath],
});
require('../../dist/desktop/main.cjs');

async function run() {
  await app.whenReady();
  const win = BrowserWindow.getAllWindows()[0];
  const contents = win.webContents;
  const click = async (selector) => {
    await waitFor(
      `document.querySelector(${JSON.stringify(selector)})?.matches(':not(:disabled)')`,
    );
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
        throw new Error(
          expression + '\n' + (await contents.executeJavaScript('document.body.innerText')),
        );
      await delay(50);
    }
  }
  await waitFor("document.querySelectorAll('.upgrade-list button').length===2");
  await waitFor("document.querySelector('.upgrade-stop')?.textContent==='Остановить и обновить'");
  await waitFor(
    "document.querySelector('.upgrade-output .xterm-rows')?.textContent.includes('waiting for input')",
  );
  await capture('agent-busy');
  await click('.upgrade-actions button:first-child');
  await waitFor(
    "document.querySelector('.upgrade-output .xterm-rows')?.textContent.includes('waiting for input')",
  );
  await click('.upgrade-list button:last-child');
  await waitFor(
    "document.querySelector('.upgrade-output')?.textContent.includes('Нужно подтверждение')",
  );
  await click('.upgrade-stop');
  await click('.upgrade-actions button:first-child');
  await click('.upgrade-list button:first-child');
  await click('.upgrade-stop');
  await waitFor(
    "document.querySelector('.upgrade .danger')?.textContent==='Подтвердить остановку'",
  );
  await capture('agent-confirm');
  const folder = dirname(process.env.BASHBOARD_CONFIG);
  require('node:fs').writeFileSync(join(folder, 'upgrade-blocked'), 'ok');
  await click('.upgrade .danger');
  await waitFor("document.querySelector('.controls .primary')?.textContent.includes('Run')");
  console.log('Busy Agent → active log, approval, cancel and confirm → automatic upgrade OK');
  await waitFor(
    "document.documentElement.lang==='en' && document.body.dataset.theme===(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark')",
  );
  await click('.controls .delete-action');
  await waitFor("document.querySelector('dialog.deletion')?.textContent.includes('stay on disk')");
  await capture('deletion');
  await click('.deletion .cancel');
  await waitFor("!document.querySelector('dialog.deletion')");
  await click('.process-toggle');
  await waitFor("document.querySelector('.processes')?.textContent.includes('No active scripts')");
  await click('.processes .bare');
  await click('.add');
  await click('.wf-new');
  await waitFor(
    "document.querySelector('article .wf-node') && !document.querySelector('dialog.workflows')",
  );
  await contents.executeJavaScript(
    "const preset=document.querySelector('.wf-template');preset.value='join';preset.dispatchEvent(new Event('change',{bubbles:true}))",
  );
  await waitFor(
    "document.querySelectorAll('.wf-node').length===3 && document.querySelectorAll('.wf-edge').length===2 && !document.querySelector('.wf-script select').value && document.querySelector('.wf-save').disabled",
  );
  await capture('workflow-template');
  await click('.wf-undo');
  await waitFor(
    "document.querySelectorAll('.wf-node').length===1 && document.querySelector('.wf-script select').value==='smoke'",
  );
  await contents.executeJavaScript(
    `const wfTitle=document.querySelector('.wf-input');wfTitle.focus();document.execCommand('insertText',false,'Build & test')`,
  );
  await click('.wf-gate');
  await click('.wf-add');
  await click('.wf-pass');
  await waitFor(
    "document.querySelector('.workflows code')?.textContent.includes('BASHBOARD_STEP_1')",
  );
  await capture('workflow-editor');
  await click('.wf-port');
  await click('.wf-node[data-step="2"]');
  await waitFor("!document.querySelector('.wf-edge,.wf-pass')");
  const graphKey = async (key, shift = false) => {
    await contents.executeJavaScript("document.querySelector('.wf-node').focus()");
    const modifiers = ['control', ...(shift ? ['shift'] : [])];
    contents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers });
    contents.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers });
    await delay(55);
  };
  await graphKey('Z');
  await waitFor(
    "document.querySelector('.wf-edge') && document.querySelector('.wf-pass')?.checked",
  );
  await graphKey('Z', true);
  await waitFor("!document.querySelector('.wf-edge,.wf-pass')");
  await click('.wf-undo');
  await waitFor("!!document.querySelector('.wf-edge')");
  await graphKey('Y');
  await waitFor("!document.querySelector('.wf-edge')");
  await click('.wf-undo');
  await click('.wf-redo');
  await waitFor("!document.querySelector('.wf-edge')");
  await click('.wf-deps button');
  await waitFor("!!document.querySelector('.wf-edge')");
  await click('.wf-parallel');
  await waitFor("document.querySelectorAll('.wf-edge').length===2");
  await graphKey('Z');
  await waitFor(
    "document.querySelectorAll('.wf-node').length===2 && !document.querySelector('.wf-redo').disabled",
  );
  await click('.wf-parallel');
  await waitFor(
    "document.querySelector('.wf-redo').disabled && document.querySelectorAll('.wf-node').length===3",
  );
  console.log('Graph undo, redo, restored selection and branch invalidation OK');
  await click('.wf-remove');
  await click('.wf-node[data-step="2"]');
  await click('.wf-remove');
  await click('.wf-save');
  await waitFor("!!document.querySelector('.wf-start')");
  await click('.wf-start');
  await waitFor("!!document.querySelector('.wf-approve')");
  await capture('workflow-approval');
  await click('.wf-tabs [data-view=Timeline]');
  await waitFor("!!document.querySelector('.time-approval.time-span')");
  await click('.wf-tabs [data-view=Graph]');
  await click('.script:not(.flow-entry) .script-label');
  await waitFor("!!document.querySelector('.flow-icon.approval')");
  await waitFor(
    "!!document.querySelector('.script-icon') && !document.querySelector('.flow-section')",
  );
  await click('.flow-entry .script-label');
  await click('.wf-approve');
  await waitFor(
    "document.querySelector('.wf-inspector .xterm-rows')?.textContent.includes('waiting for input') && !!document.querySelector('.wf-node.running')",
  );
  await waitFor("!!document.querySelector('.wf-run.running')");
  await click('.process-toggle');
  await waitFor("document.querySelector('.processes')?.textContent.includes('MiB')");
  await capture('processes');
  await click('.processes .bare');
  require('node:fs').writeFileSync(
    join(dirname(process.env.BASHBOARD_CONFIG), 'monitor-open'),
    'ok',
  );
  await waitFor("!!document.querySelector('.wf-run.success')");
  await waitFor("!document.querySelector('.terminal-line,.stdin')");
  await waitFor(
    "document.querySelector('.wf-inspector .xterm-rows')?.textContent.includes('received:from-extension')",
  );
  await waitFor(
    "document.querySelectorAll('.script-pane nav button').length===4 && !!document.querySelector('.script-pane .log-tools')",
  );
  await capture('workflow-node');
  await click('.script-pane nav button:nth-child(2)');
  await waitFor("document.querySelectorAll('.script-pane .bar-slot').length===17");
  await click('.script-pane nav button:nth-child(3)');
  await waitFor("document.querySelectorAll('.script-pane .history-row').length===17");
  await click('.script-pane nav button:last-child');
  await waitFor(
    "document.querySelector('.script-pane .view-lines')?.textContent.includes('waiting')",
  );
  await click('.wf-tabs [data-view=Statistics]');
  await waitFor(
    "document.querySelectorAll('.workflows .bar-slot').length===1 && !document.querySelector('.script-pane')",
  );
  await capture('workflow-statistics');
  await contents.executeJavaScript(
    "const chartMetric=key=>{const el=document.querySelector('.chart-head select');el.value=key;el.dispatchEvent(new Event('change',{bubbles:true}))};chartMetric('Peak parallelism')",
  );
  await waitFor("document.querySelector('.metric:nth-child(3) strong')?.textContent==='1'");
  await contents.executeJavaScript("chartMetric('Approval wait')");
  await waitFor(
    "document.querySelector('.metric:nth-child(3) strong')?.textContent!=='—' && document.querySelector('.scale')?.textContent.includes('s')",
  );
  await click('.workflows .bar-slot');
  await waitFor(
    "document.querySelector('.script-pane .xterm-rows')?.textContent.includes('received:from-extension')",
  );
  await click('.wf-tabs button:last-child');
  await waitFor("document.querySelectorAll('.workflows .history-row').length===1");
  await click('.workflows .history-row');
  await waitFor(
    "document.querySelector('.script-pane .xterm-rows')?.textContent.includes('received:from-extension')",
  );
  console.log(
    'Workflow stats and history reopen the graph, script pane shows its own stats, history and source OK',
  );
  await click('.wf-delete');
  await click('.wf-confirm');
  await waitFor(
    "!document.querySelector('.wf-start') && !!document.querySelector('.wf-run.success')",
  );
  await click('.script:not(.flow-entry) .script-label');
  console.log('Workflow edit, save, approval, launch, result and deletion OK');
  await click('nav button:nth-child(2)');
  await waitFor("document.querySelectorAll('.bar-slot').length===17");
  await capture('statistics');
  await contents.executeJavaScript(`document.querySelector('.compare').scrollIntoView()`);
  await delay(80);
  await capture('comparison');
  await contents.executeJavaScript(
    `const choose=(sel,value)=>{const el=document.querySelector(sel);el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}))};choose('.compare-picks select','past-1')`,
  );
  await waitFor("document.querySelector('.compare-table')?.textContent.includes('190 ms')");
  await contents.executeJavaScript("choose('.chart-head select','Peak RAM')");
  await waitFor("document.querySelector('.scale')?.textContent.includes('MiB')");
  await waitFor(
    "document.querySelector('.metric:nth-child(3) strong')?.textContent.includes('MiB') && document.querySelector('.run-extras b')?.textContent.includes('MiB')",
  );
  await contents.executeJavaScript("document.querySelector('.insights').scrollTop=0");
  await capture('memory-statistics');
  await contents.executeJavaScript("choose('.run-filters select:nth-child(2)','failed')");
  await waitFor("document.querySelectorAll('.bar-slot').length===2");
  await click('.run-filters .reset');
  await waitFor("document.querySelectorAll('.bar-slot').length===17");
  await click('.bar-slot:last-child');
  await waitFor("!!document.querySelector('.history-row')");

  await waitFor(
    "document.querySelector('.past-console .xterm-rows')?.textContent.includes('received:from-extension')",
  );
  await click('.past-console .log-tools');
  await waitFor(
    "document.querySelector('.log-rows')?.textContent.includes('received:from-extension')",
  );
  await contents.executeJavaScript(
    "document.querySelector('.log-viewer').dispatchEvent(new KeyboardEvent('keydown',{key:'f',ctrlKey:true,bubbles:true}));document.execCommand('insertText',false,'FROM-EXTENSION')",
  );
  await waitFor(
    "document.querySelector('.log-rows mark.active-hit')?.textContent==='from-extension'",
  );
  await click('.log-case');
  await waitFor("document.querySelector('.log-count')?.textContent==='No matches'");
  await click('.log-clear');
  await click('.log-save');
  await waitFor("document.querySelector('.log-viewer')?.textContent.includes('Log saved')");
  if (!require('node:fs').readFileSync(exportPath, 'utf8').includes('received:from-extension'))
    throw Error('Missing log content');
  await contents.executeJavaScript("choose('.log-compare','past-1')");
  await waitFor("!!document.querySelector('.log-diff .monaco-diff-editor .view-line')");
  await waitFor("document.querySelector('.log-diff')?.textContent.includes('fixture')");
  await waitFor("!!document.querySelector('.log-diff .line-insert,.log-diff .char-insert')");
  await delay(120);
  await capture('log-diff');
  await click('.log-viewer .bare');
  await contents.executeJavaScript(
    "window.dispatchEvent(new KeyboardEvent('keydown',{key:'f',ctrlKey:true}))",
  );
  await waitFor("document.activeElement?.getAttribute('aria-label')==='Search log'");
  await click('.settings-button');
  await capture('settings');
  await waitFor("document.querySelectorAll('.alerts input:checked').length === 4");
  await click('[name=notifyFailure]');
  await waitFor("!document.querySelector('[name=notifyFailure]').checked");
  await waitFor(`(() => {
    const arrows = [...document.querySelectorAll('.settings .field-arrows svg')];
    const centers = arrows.map(svg => {
      const rect = svg.getBoundingClientRect();
      return rect.left + rect.width / 2;
    });
    return centers.length === 3 && Math.max(...centers) - Math.min(...centers) < 0.5;
  })()`);
  await waitFor(`document.querySelector('#retention').type === 'number' &&
    document.querySelector('#retention').value === '100' &&
    document.querySelector('label[for=retention]').textContent === 'Run history limit' &&
    document.querySelector('#retention-hint').textContent.includes('each script')`);
  await contents.executeJavaScript(`
    const enterLimit = (text) => {
      const field = document.querySelector('#retention');
      field.focus();
      field.select();
      document.execCommand('insertText',false,text);
    };`);
  const increase = '.field-arrows button:first-child',
    decrease = '.field-arrows button:last-child';
  await contents.executeJavaScript("enterLimit('249')");
  await click(increase);
  await waitFor(
    `document.querySelector('#retention').value==='250' && document.querySelector('${increase}').disabled`,
  );
  await contents.executeJavaScript("enterLimit('2')");
  await click(decrease);
  await waitFor(
    `document.querySelector('#retention').value==='1' && document.querySelector('${decrease}').disabled`,
  );
  for (const value of ['0', '251', '1.5']) {
    await contents.executeJavaScript(`enterLimit('${value}')`);
    await waitFor(
      "document.querySelector('#retention').getAttribute('aria-invalid') === 'true' && document.querySelector('.settings .primary').disabled",
    );
  }
  await contents.executeJavaScript("enterLimit('1')");
  await click('.settings .bare');
  await waitFor("!document.querySelector('.settings')");
  await click('.settings-button');
  await waitFor("document.querySelector('#retention')?.value==='100'");
  await contents.executeJavaScript("enterLimit('136')");
  await waitFor(
    "document.querySelector('#retention').value==='136' && !document.querySelector('.settings .primary').disabled",
  );
  contents.sendInputEvent({ type: 'keyDown', keyCode: 'Up' });
  contents.sendInputEvent({ type: 'keyUp', keyCode: 'Up' });
  await waitFor("document.querySelector('#retention').value==='137'");
  await click('.settings .primary');
  await waitFor("!document.querySelector('.settings')");
  await click('.settings-button');
  await waitFor("document.querySelector('#retention')?.value==='137'");
  await contents.executeJavaScript(
    `const lang=document.querySelector('#language');lang.value='ru';lang.dispatchEvent(new Event('change',{bubbles:true}));`,
  );
  await waitFor("document.documentElement.lang==='ru'");
  await waitFor(
    "document.querySelector('label[for=retention]').textContent==='Лимит истории запусков'",
  );
  await capture('settings-ru');
  await contents.executeJavaScript("enterLimit('138')");
  contents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
  contents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
  await waitFor("document.querySelector('#retention').value==='137'");
  await contents.executeJavaScript("enterLimit('38')");
  contents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  contents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  await waitFor("!document.querySelector('.settings')");
  await click('.settings-button');
  await waitFor("document.querySelector('#retention')?.value==='38'");
  await click('.theme-option.light');
  await waitFor("document.documentElement.lang==='ru'&&document.body.dataset.theme==='light'");
  await click('.settings .primary');
  await waitFor("!document.querySelector('.settings')");
  await click('.add');
  await click('.new-script');
  await waitFor("!!document.querySelector('dialog[open] .monaco-editor .view-line')");
  await contents.executeJavaScript(
    `const nameInput=document.querySelector('input[name=name]');nameInput.focus();document.execCommand('insertText',false,'Inline test');`,
  );
  await contents.executeJavaScript(
    "document.querySelector('dialog[open] .monaco-editor textarea.inputarea').focus()",
  );
  await waitFor(
    "document.activeElement?.matches('dialog[open] .monaco-editor textarea.inputarea:read-write')",
  );
  await delay(180);
  await contents.executeJavaScript(
    "document.querySelector('dialog[open] .monaco-editor textarea.inputarea').focus()",
  );
  await contents.executeJavaScript("document.execCommand('insertText',false,'echo hello')");
  await waitFor(
    "document.querySelector('dialog[open] .view-lines')?.textContent.includes('hello')",
  );
  await capture('form');
  await click('dialog button[type=submit]');
  await waitFor(
    "document.querySelector('h1')?.textContent==='Inline test'&&document.querySelector('.path').textContent.includes('SQLite')",
  );
  await click('.log-tools');
  await click('.combine summary');
  await click('.combine input:not(:disabled)');
  await waitFor("document.querySelector('.log-rows')?.textContent.includes('[Smoke]')");
  await click('.log-viewer .bare');
  await click('.script.selected .favorite');
  await waitFor("!!document.querySelector('.favorite.pinned')");
  await contents.executeJavaScript(`const rows=document.querySelectorAll('.script'),transfer=new DataTransfer(),box=rows[0].getBoundingClientRect();
   rows[1].dispatchEvent(new DragEvent('dragstart',{dataTransfer:transfer,bubbles:true}));
   rows[0].dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,clientY:box.top+box.height/2}));`);
  await waitFor("document.querySelector('.group')?.textContent.includes('Новая категория')");
  await click('.category-actions');
  await waitFor(
    "document.querySelectorAll('.category-members > div').length===2 && document.querySelector('.category-run').textContent.includes('2')",
  );
  await capture('category-actions');
  await click('.export-folder');
  await waitFor(
    "!!document.querySelector('.folder-confirm:enabled') && document.querySelectorAll('.transfer-list details').length===2",
  );
  await click('.folder-confirm');
  await waitFor("!document.querySelector('.folder-dialog')");
  await click('nav button:last-child');
  await waitFor("document.querySelector('.source .view-lines')?.textContent.includes('hello')");
  await capture('source');
  await click('.controls .delete-action');
  await waitFor("document.querySelector('.deletion')?.textContent.includes('без возможности')");
  await capture('deletion-light');
  await click('.deletion .danger');
  await waitFor(
    "document.querySelectorAll('.script').length===1 && !document.querySelector('.deletion')",
  );
  console.log('Stats, filters, comparison, log, settings, Monaco, drag-and-drop and delete OK');
  async function checkConsole() {
    await click('.controls .primary');
    await waitFor(
      "document.querySelector('.console .xterm-rows')?.textContent.includes('waiting for input') && !!document.querySelector('.terminal-line')",
    );
    await click('.console');
    await waitFor("document.activeElement?.matches('.terminal-line')");
    const enter = () => {
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    };
    await contents.insertText('Привет');
    await waitFor("document.querySelector('.terminal-line').value==='Привет'");
    enter();
    await waitFor(
      "document.querySelector('.xterm-rows')?.textContent.includes('Second reply?') && document.querySelector('.terminal-line').offsetLeft>50",
    );
    await waitFor("!document.querySelector('.xterm-rows').textContent.includes('Привет')");
    await click('.echo input');
    await contents.insertText('test reply');
    enter();
    await waitFor(
      "document.querySelector('.xterm-rows')?.textContent.includes('received:test reply') && !document.querySelector('.terminal-line')",
    );
    await waitFor(
      "document.querySelector('.xterm-rows').textContent.includes('Second reply? test reply')",
    );
    const { value } = await contents.executeJavaScript(
      "window.bashboard.request({action:'snapshot'})",
    );
    if (value.scripts.find((s) => s.id === 'smoke').log.includes('Second reply? test reply'))
      throw Error('Local echo leaked into the log');
    console.log('Inline console input, Unicode, prompt positioning and local-only echo OK');
    // The smoke fixture hides the native window. Model a visible webview
    // while injecting keyboard events into the real xterm instance.
    await contents.executeJavaScript(
      "void Object.defineProperty(document,'hidden',{value:false,configurable:true})",
    );
    const toggle = async () => {
      await click('.controls button:nth-child(2)');
      await waitFor(
        "!!document.querySelector('.script-form input[name=pty]') && !document.querySelector('.script-form button[type=submit]').disabled",
      );
      await click('.script-form input[name=pty]');
      await click('.script-form button[type=submit]');
      await waitFor("!document.querySelector('.script-form')");
    };
    await toggle();
    await waitFor("!!document.querySelector('.pty-tag')");
    await click('.controls .primary');
    await waitFor(
      "document.querySelector('.console.pty .xterm-rows')?.textContent.includes('Terminal ready')&&!document.querySelector('.terminal-line,.echo')",
    );
    await click('.console.pty');
    await waitFor("document.activeElement?.matches('.xterm-helper-textarea')");
    const key = (keyCode) => {
      contents.sendInputEvent({ type: 'keyDown', keyCode });
      contents.sendInputEvent({ type: 'keyUp', keyCode });
    };
    key('Down');
    await waitFor(
      "document.querySelector('.console.pty .xterm-rows')?.textContent.includes('Arrow received')",
    );
    await capture(
      (await contents.executeJavaScript("document.body.classList.contains('vscode')"))
        ? 'pty-webview'
        : 'pty-desktop',
    );
    key('Enter');
    await waitFor(
      "!document.querySelector('.console.pty')&&document.querySelector('.console .xterm-rows')?.textContent.includes('PTY confirmed')",
    );
    await toggle();
    await contents.executeJavaScript('delete document.hidden');
    console.log(
      'Interactive xterm controls, raw arrow before Enter, confirmation and return to pipes OK',
    );
  }
  await checkConsole();

  const params = [
    {
      key: 'name',
      type: 'string',
      target: 'arg',
      required: true,
      label: 'Name',
      defaultValue: 'Ada Lovelace',
    },
    {
      key: 'count',
      type: 'number',
      target: 'arg',
      required: true,
      label: 'Copies',
      min: 1,
      max: 10,
      defaultValue: '2',
    },
    {
      key: 'format',
      type: 'select',
      target: 'arg',
      required: true,
      label: 'Format',
      choices: ['text', 'json'],
      defaultValue: 'json',
    },
    {
      key: 'dry',
      type: 'boolean',
      target: 'arg',
      required: false,
      label: 'Dry run',
      defaultValue: 'true',
    },
    { key: 'folder', type: 'path', target: 'arg', required: false, label: 'File or folder' },
    { key: 'token', type: 'secret', target: 'env', required: false, label: 'Demo token' },
  ];
  const item = {
    id: 'form-demo',
    name: 'Run parameters',
    shell: 'node',
    path: '',
    args: [],
    env: {},
    category: '',
    cwd: '',
    parameters: params,
  };
  const code =
    "console.log('hello from form',JSON.stringify(process.argv.slice(2)),process.env.BASHBOARD_PARAM_TOKEN);";
  const created = await contents.executeJavaScript(
    'window.bashboard.request(' +
      JSON.stringify({ action: 'save', script: item, content: { original: null, value: code } }) +
      ')',
  );
  if (!created.ok) throw Error(created.error);
  await waitFor("document.querySelectorAll('.script').length===2");
  await contents.executeJavaScript(
    "[...document.querySelectorAll('.script-label')].find(el=>el.textContent.includes('Run parameters')).click()",
  );
  await waitFor("document.querySelector('h1')?.textContent==='Run parameters'");
  await click('.controls button:nth-child(2)');
  await waitFor("!!document.querySelector('.param-editor')");
  await click('.param-editor summary');
  await click('.param-add');
  await waitFor("document.querySelectorAll('.param-row').length===7");
  await click('.param-row:last-of-type .param-top button:last-child');
  await waitFor("document.querySelectorAll('.param-row').length===6");
  await capture('parameter-editor');
  await click('.script-form button[type=submit]');
  await waitFor("!document.querySelector('.script-form')");
  await click('.controls .primary');
  await waitFor(
    "document.querySelectorAll('.run-form [data-param]').length===6 && !!document.querySelector('.param-preview code')",
  );
  await contents.executeJavaScript(`
    const fillRun=(name,value)=>{
      const el=document.querySelector('[data-param='+name+']');
      const proto=el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);
      el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
    };
    fillRun('count','12');fillRun('token','test-form-once');fillRun('name','Two words & more');fillRun('format','text');
  `);
  await click('.run-form [type=submit]');
  await waitFor(
    "!!document.querySelector('.run-form .param-error') && document.querySelector('.param-preview').textContent.includes('Two words & more') && !document.querySelector('.param-preview').textContent.includes('test-form-once')",
  );
  await contents.executeJavaScript("fillRun('count','3');fillRun('folder','example folder');");
  await click('.run-form .number .field-arrows button:first-child');
  await waitFor("document.querySelector('[data-param=count]').value==='4'");
  await click('.run-form .number .field-arrows button:last-child');
  await waitFor("document.querySelector('[data-param=count]').value==='3'");
  await waitFor(
    "[...document.querySelectorAll('.run-form .param-star')].every(el=>getComputedStyle(el.parentElement).flexDirection==='row')",
  );
  await click('[data-param=dry]');
  await capture('run-parameters');
  await click('.run-form [type=submit]');
  await waitFor(
    "!document.querySelector('.run-form') && !!document.querySelector('.status.success')",
  );
  const state = await contents.executeJavaScript("window.bashboard.request({action:'snapshot'})");
  const result = state.value.scripts.find((s) => s.id === 'form-demo');
  if (
    !result.log.includes('[redacted]') ||
    result.log.includes('test-form-once') ||
    !result.log.includes('["Two words & more","3","text","false","example folder"]')
  )
    throw Error('Incorrect argument binding or masking');
  await click('.controls .primary');
  await waitFor(
    "document.querySelector('[data-param=token]')?.value==='' && document.querySelector('[data-param=count]')?.value==='2'",
  );
  await click('.run-form .cancel');
  console.log('Six field types, editor, preview, validation, redaction and reset OK');
  const flowSteps = ['form-demo', 'smoke', 'form-demo'].map((script, i) => ({
    script,
    after: i ? [i] : [],
    retries: 0,
    confirm: false,
    passOutput: false,
  }));
  const flow = await contents.executeJavaScript(
    'window.bashboard.request(' +
      JSON.stringify({
        action: 'saveWorkflow',
        plan: { name: 'Forms and stdin', failFast: true, steps: flowSteps },
      }) +
      ')',
  );
  if (!flow.ok) throw Error(flow.error);
  await waitFor("!!document.querySelector('.flow-entry .flow-play')");
  await click('.flow-entry .flow-play');
  await waitFor("!!document.querySelector('.run-form .param-preview code')");
  await contents.executeJavaScript(
    "fillRun('name','Node one');fillRun('token','never-echo-token')",
  );
  await click('.run-form button[type=submit]');
  await waitFor(
    "document.querySelector('.run-form .eyebrow')?.textContent.includes('#3') && !!document.querySelector('.param-preview code') && document.querySelector('[data-param=token]').value===''",
  );
  await contents.executeJavaScript("fillRun('name','Node three')");
  await click('.run-form button[type=submit]');
  await waitFor(
    "document.querySelector('.script-pane .xterm-rows')?.textContent.includes('waiting for input') && !!document.querySelector('.script-pane .terminal-line')",
  );
  await click('.script-pane .console');
  await waitFor(
    "!!document.querySelector('.entry-icon.flow-icon:is(.running,.waiting)') && !!document.querySelector('.entry-icon.script-icon:is(.running,.waiting)')",
  );
  await contents.insertText('Ввод в узле');
  await waitFor("document.querySelector('.terminal-line')?.value==='Ввод в узле'");
  await capture('workflow-input');
  contents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  contents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  await waitFor(
    "!!document.querySelector('.wf-run.success') && document.querySelector('.script-pane .xterm-rows')?.textContent.includes('received:Ввод в узле')",
  );
  await click('.wf-node[data-step="1"]');
  await waitFor(
    "document.querySelector('.script-pane .xterm-rows')?.textContent.includes('Node one') && !document.querySelector('.script-pane .xterm-rows').textContent.includes('never-echo-token')",
  );
  await click('.wf-node[data-step="3"]');
  await waitFor(
    "document.querySelector('.script-pane .xterm-rows')?.textContent.includes('Node three')",
  );
  console.log('Two workflow run forms, masked value, node stdin and repeated script logs OK');
  await win.loadFile(join(__dirname, 'theme.html'));
  await waitFor(
    "document.querySelector('.settings-button') && document.body.dataset.follow==='vscode' && document.body.dataset.theme==='light'",
  );
  await click('.settings-button');
  await capture('settings-vscode');
  await click('.settings .primary');
  await contents.executeJavaScript(`
    const background = (selector) => {
      const element = document.querySelector(selector);
      return element && getComputedStyle(element).backgroundColor;
    };
    const setColor = (token, color) => document.documentElement.style.setProperty('--vscode-' + token, color);
  `);
  await waitFor(
    "background('body')==='rgb(255, 228, 239)' && background('aside')==='rgb(247, 204, 223)'",
  );
  await waitFor("background('.xterm-viewport')==='rgb(255, 228, 239)'");
  await capture('vscode-pink');
  await contents.executeJavaScript(
    "[...document.querySelectorAll('.script-label')].find(el=>el.textContent.includes('Run parameters')).click()",
  );
  await waitFor("document.querySelector('h1')?.textContent==='Run parameters'");
  await click('.controls .primary');
  await waitFor(
    "!!document.querySelector('.param-preview code') && document.querySelectorAll('.run-form [data-param]').length===6",
  );
  await capture('run-form-vscode');
  await click('.run-form .cancel');
  await contents.executeJavaScript(
    "[...document.querySelectorAll('.script-label')].find(el=>el.textContent.includes('Smoke')).click()",
  );
  await contents.executeJavaScript("setColor('terminal-background', '#fdf5fa')");
  await waitFor("background('.xterm-viewport')==='rgb(253, 245, 250)'");
  await click('nav button:last-child');
  await waitFor("background('.source .monaco-editor-background')==='rgb(255, 228, 239)'");
  await contents.executeJavaScript("setColor('editor-background', 'rgb(237, 245, 255)')");
  await waitFor("background('.source .monaco-editor-background')==='rgb(237, 245, 255)'");
  await contents.executeJavaScript(
    "document.body.classList.replace('vscode-light', 'vscode-dark');setColor('editor-background','#302039')",
  );
  await waitFor(
    "document.body.dataset.theme==='dark' && background('.source .monaco-editor-background')==='rgb(48, 32, 57)'",
  );
  await click('.settings-button');
  await click('.theme-option.light');
  await waitFor(
    "document.body.dataset.follow==='false' && background('body')==='rgb(244, 246, 250)'",
  );
  await click('.theme-option.vscode');
  await waitFor("document.body.dataset.follow==='vscode'");
  await click('.settings .primary');
  await checkConsole();
  console.log(
    'VS Code custom palette, live terminal and editor changes and fixed theme overrides OK',
  );
  const { value } = await contents.executeJavaScript(
    "window.bashboard.request({action:'snapshot'})",
  );
  await checkWebviews(value);
  await click('.settings-button');
  await click('.theme-option.dark');
  await waitFor("document.body.dataset.follow==='false' && document.body.dataset.theme==='dark'");
  await click('.settings .primary');
  await click('.add');
  await click('.import-library');
  await waitFor(
    "!!document.querySelector('.folder-confirm:enabled') && document.querySelectorAll('.transfer-list details').length===2",
  );
  await capture('transfer');
  await click('.folder-confirm');
  await waitFor(
    "!document.querySelector('.folder-dialog') && document.querySelectorAll('.nested .script-icon').length>=2",
  );
  console.log('Folder export, preview and import OK');
  await click('.add');
  await click('.new-script');
  await waitFor("!!document.querySelector('.template-select')");
  await contents.executeJavaScript(`
   const typeField=(s,text)=>{const input=document.querySelector(s);input.focus();input.select();document.execCommand('insertText',false,text)};
   const pickOption=(s,v)=>{const input=document.querySelector(s);input.value=v;input.dispatchEvent(new Event('change',{bubbles:true}))};
   typeField('input[name=name]','Template test');typeField('input[name=shell]','sh');`);
  await waitFor("!!document.querySelector('select[name=transport]')");
  await contents.executeJavaScript("pickOption('select[name=transport]','ssh-sh')");
  await waitFor(
    "document.querySelector('input[name=destination]') && document.querySelector('input[name=pty]').checked && !document.querySelector('.forward-env input').checked",
  );
  await contents.executeJavaScript("typeField('input[name=destination]','my-host')");
  await click('.forward-env input');
  await contents.executeJavaScript("pickOption('select[name=transport]','docker-sh')");
  await waitFor(
    "!document.querySelector('input[name=destination]').value && !document.querySelector('.forward-env input').checked",
  );
  await contents.executeJavaScript(
    "pickOption('select[name=transport]','local');pickOption('.template-select','3')",
  );
  await waitFor(
    "document.querySelector('input[name=shell]').value==='node' && document.querySelector('.script-form .view-lines')?.textContent.includes('JSON')",
  );
  await click('.port-editor summary');
  await click('input[name=checkPort]');
  await contents.executeJavaScript("typeField('input[name=checkPortNumber]','65536')");
  await waitFor("!document.querySelector('[name=checkPortNumber]').validity.valid");
  await contents.executeJavaScript(
    "typeField('input[name=checkPortNumber]','43001');pickOption('[name=protocol]','UDP')",
  );
  await waitFor("document.querySelector('.port-editor summary').textContent.includes('UDP 43001')");
  await click('.port-editor .field-arrows button');
  await waitFor("document.querySelector('[name=checkPortNumber]').value==='43002'");
  await click('.port-editor .field-arrows button:last-child');
  await contents.executeJavaScript(
    "document.querySelector('.port-editor').scrollIntoView({block:'center'})",
  );
  await delay(120);
  await capture('port-editor');
  await click('.scope-editor:not(.port-editor) summary');
  await contents.executeJavaScript(
    "typeField('input[name=project]'," +
      JSON.stringify(dirname(process.env.BASHBOARD_CONFIG)) +
      ')',
  );
  await click('.manage-profiles');
  await click('.new-profile');
  await contents.executeJavaScript("typeField('.profile-name','Local')");
  await click('.add-var');
  await contents.executeJavaScript(
    "typeField('.variable-name','APP_ENV');typeField('.variable-value','development')",
  );
  await click('.add-secret');
  await waitFor("!!document.querySelector('.variable-value[type=password]')");
  await capture('profiles');
  await click('.profile-field:nth-child(2) .bare');
  await click('.save-profile');
  await waitFor(
    "!!document.querySelector('select[name=profile]').value && !document.querySelector('.profiles')",
  );
  await click('.script-form button[type=submit]');
  await waitFor(
    "!!document.querySelector('.project-filter') && document.querySelector('h1')?.textContent==='Template test'",
  );
  await contents.executeJavaScript("pickOption('.project-filter','global')");
  await waitFor("!document.querySelector('.tree').textContent.includes('Template test')");
  await contents.executeJavaScript(
    "pickOption('.project-filter',document.querySelector('.project-filter option:last-child').value)",
  );
  await waitFor(
    "document.querySelectorAll('.script').length===1 && document.querySelector('.tree').textContent.includes('Template test')",
  );
  await capture('project');
  await waitFor(
    "window.bashboard.request({action:'snapshot'}).then(({value})=>value.scripts.find(s=>s.name==='Template test')?.portCheck?.port===43001)",
  );
  await click('.tree .script .more');
  await click('.auto-item');
  await click('.trigger-interval');
  await waitFor("document.querySelector('.automation input[type=number]')?.value==='30'");
  await capture('automation');
  await click('.save-rule');
  await waitFor("!!document.querySelector('.script-icon[data-auto]')");
  await click('.settings-button');
  await click('.settings-rules summary');
  await click('.settings-rules button');
  await waitFor("!!document.querySelector('.trigger-status')");
  await click('.disable-rule');
  await waitFor(
    "!document.querySelector('.script-icon[data-auto]')&&!document.querySelector('.settings-rules')",
  );
  await click('.settings .primary');
  console.log('Enable and disable automatic runs OK');
  const openAutomation = async () => {
    await click('.tree .script .more');
    await click('.auto-item');
    await waitFor("!!document.querySelector('.automation[open]')");
  };
  await openAutomation();
  await click('.weekdays');
  await click('.trigger-days [data-day="3"]');
  const fourDays = "document.querySelectorAll('.trigger-days [aria-pressed=true]').length===4";
  await waitFor(fourDays);
  await capture('weekday-schedule');
  await click('.save-rule');
  const enabled =
    "!!document.querySelector('.script-icon[data-auto=active]') && !document.querySelector('.automation')";
  await waitFor(enabled);
  await openAutomation();
  await waitFor(fourDays);
  await click('.pause-rule');
  await waitFor(
    "!!document.querySelector('.script-icon[data-auto=paused]') && !document.querySelector('.automation')",
  );
  await openAutomation();
  await waitFor(fourDays);
  await click('.save-rule');
  await waitFor(enabled);
  await openAutomation();
  await click('.trigger-file');
  await click('.watch-folder');
  await click('.watch-browse');
  await contents.executeJavaScript("typeField('.watch-patterns','../x')");
  await waitFor("document.querySelector('.save-rule').disabled");
  await contents.executeJavaScript("typeField('.watch-patterns','*.ts, *.tsx')");
  await click('.watch-recursive input');
  await waitFor("!document.querySelector('.save-rule').disabled");
  await capture('folder-watch');
  await click('.save-rule');
  await waitFor(enabled);
  await openAutomation();
  await waitFor(
    "document.querySelector('.watch-recursive input')?.checked && document.querySelector('.watch-patterns').value==='*.ts, *.tsx'",
  );
  require('node:fs').writeFileSync(join(watchRoot, 'sample.ts'), 'export {}');
  await waitFor(
    "window.bashboard.request({action:'snapshot'}).then(({value})=>value.rules?.[0]?.result==='started')",
  );
  await click('.disable-rule');
  await waitFor("!document.querySelector('.script-icon[data-auto]')");
  console.log('Weekday selection, pause, resume and real folder trigger OK');
  await click('.tree .script .more');
  await click('.auto-item');
  await click('.trigger-webhook');
  await click('.save-rule');
  await waitFor("document.querySelector('.hook-secret')?.value.startsWith('Bearer ')");
  await click('.hook-done');
  await click('.tree .script .more');
  await click('.auto-item');
  await waitFor(
    "document.querySelector('.trigger-status') && !document.querySelector('.hook-secret')",
  );
  await click('.disable-rule');
  await waitFor("!document.querySelector('.script-icon[data-auto]')");
  console.log('Webhook setup and single-view token OK');
  await click('.settings-button');
  await click('.theme-option.vscode');
  await waitFor("document.body.dataset.follow==='vscode'");
  await click('.settings .primary');
  console.log('Templates, environment profile creation, masked secret field and project scope OK');
  await contents.executeJavaScript("pickOption('.project-filter','')");
  const rpc = async (request) => {
    const reply = await contents.executeJavaScript(
      'window.bashboard.request(' + JSON.stringify(request) + ')',
    );
    if (!reply.ok) throw Error(reply.error);
    return reply.value;
  };
  const category = 'Batch';
  for (const id of ['worker', 'gate']) {
    await rpc({
      action: 'save',
      script: {
        ...item,
        id,
        name: id,
        category,
        parameters: [
          { key: 'name', type: 'string', target: 'arg', required: true },
          { key: 'token', type: 'secret', target: 'env', required: true },
        ],
      },
      content: {
        original: null,
        value:
          'console.log(process.argv[2],process.env.BASHBOARD_PARAM_TOKEN);setTimeout(()=>{},30000)',
      },
    });
  }
  const workflow = await rpc({
    action: 'saveWorkflow',
    plan: {
      name: 'Review',
      failFast: true,
      steps: [{ ...flowSteps[0], script: 'gate', confirm: true }],
    },
  });
  await rpc({ action: 'move', from: { workflow }, to: { category }, position: 'on' });
  const batchFolder = '.category-actions[aria-label$="Batch"]';
  await waitFor("!!document.querySelector('.category-actions[aria-label$=Batch]')");
  await click(batchFolder);
  await click('.category-members input[aria-label=Review]');
  await waitFor(
    "!document.querySelector('.category-members input[aria-label=gate]').checked && document.querySelectorAll('.category-members input:checked').length===2",
  );
  await capture('mixed-folder');
  await waitFor(
    "document.querySelector('.category-selection .bare').scrollWidth<=document.querySelector('.category-selection .bare').clientWidth+1",
  );
  await click('.category-run');
  async function fillBatch(name) {
    await waitFor(
      "!!document.querySelector('.run-form button[type=submit]:enabled') && document.querySelector('[data-param=token]').value===''",
    );
    await contents.executeJavaScript(
      "typeField('[data-param=name]'," +
        JSON.stringify(name) +
        ");typeField('[data-param=token]','temporary-input')",
    );
    await click('.run-form button[type=submit]');
  }
  await fillBatch('draft');
  await waitFor("!!document.querySelector('.run-form button[type=submit]:enabled')");
  await click('.run-form .cancel');
  const currentWorker = async () =>
    (await rpc({ action: 'snapshot' })).scripts.find((s) => s.id === 'worker');
  if ((await currentWorker()).runId) throw Error('Partial start after cancelling');
  await click('.category-run');
  await fillBatch('initial');
  await fillBatch('initial');
  await waitFor(
    "!document.querySelector('.category-dialog') && !!document.querySelector('.entry-icon.approval')",
  );
  await click('.process-toggle');
  await click('.processes .restart:enabled');
  const originalWorker = await currentWorker();
  await fillBatch('restarted');
  await waitFor("!!document.querySelector('.processes .restart:enabled')");
  await waitFor(
    "window.bashboard.request({action:'snapshot'}).then(({value})=>value.scripts.find(s=>s.id==='worker')?.log.includes('restarted'))",
  );
  const afterRestart = await currentWorker();
  if (afterRestart.runId === originalWorker.runId || afterRestart.log.includes('temporary-input'))
    throw Error('Unsafe restart');
  await click('.processes .bare');
  await click(batchFolder);
  await click('.category-members input[aria-label=Review]');
  await waitFor("document.querySelector('.category-stop').textContent.includes('2')");
  await click('.category-stop');
  await waitFor(
    "!document.querySelector('.category-dialog') && !document.querySelector('.entry-icon:is(.approval,.running,.waiting)')",
  );
  if ((await currentWorker()).status !== 'cancelled') throw Error('Worker still running');
  console.log(
    'Folder selection, workflow overlap, cancelled forms, scoped restart and mixed stop OK',
  );
  await click('.flow-entry .more');
  await click('.flow-entry + .row-menu .as-template');
  await waitFor(
    "document.querySelector('.wf-input')?.value.includes('(копия)') && !!document.querySelector('.wf-save:enabled')",
  );
  const beforeCopy = await rpc({ action: 'snapshot' });
  const copyTitle = await contents.executeJavaScript("document.querySelector('.wf-input').value");
  await click('.wf-save');
  await waitFor("!document.querySelector('.wf-save') && !!document.querySelector('.wf-edit')");
  const afterCopy = await rpc({ action: 'snapshot' });
  const copyPlan = afterCopy.workflows.find((w) => w.name === copyTitle);
  if (
    !copyPlan ||
    afterCopy.workflows.length !== beforeCopy.workflows.length + 1 ||
    afterCopy.scripts.length !== beforeCopy.scripts.length ||
    !beforeCopy.workflows.some((w) => JSON.stringify(w.steps) === JSON.stringify(copyPlan.steps)) ||
    afterCopy.workflowRuns.some((r) => r.workflowId === copyPlan.id)
  )
    throw Error('Template copy failed');
  console.log('Workflow templates, undo and independent copy with shared scripts OK');
  await contents.executeJavaScript(
    "document.body.classList.replace('vscode-dark','vscode-light');setColor('editor-background','#ffe4ef');setColor('errorForeground','#a92034')",
  );
  await waitFor(
    "document.body.dataset.theme==='light' && background('body')==='rgb(255, 228, 239)'",
  );
  const timedSteps = [];
  for (const [name, value] of [
    ['Build assets', "setTimeout(()=>console.log('Assets ready'),380)"],
    [
      'Check service',
      "const n=Number(process.env.BASHBOARD_ATTEMPT);console.log('Try '+n);setTimeout(()=>process.exit(n===1?1:0),230)",
    ],
    ['Publish preview', "setTimeout(()=>console.log('Preview ready'),220)"],
  ]) {
    const script = await rpc({
      action: 'save',
      script: { ...item, id: '', name, parameters: [] },
      content: { original: null, value },
    });
    const index = timedSteps.length;
    timedSteps.push({
      script,
      after: index === 2 ? [1, 2] : [],
      retries: index === 1 ? 1 : 0,
      confirm: index === 2,
      passOutput: false,
    });
  }
  const timedPlan = await rpc({
    action: 'saveWorkflow',
    plan: { name: 'Preview pipeline', steps: timedSteps, failFast: true },
  });
  await rpc({ action: 'runWorkflow', id: timedPlan, revision: 1 });
  await waitFor(
    "[...document.querySelectorAll('.flow-entry .script-label')].some(el=>el.textContent.includes('Preview pipeline'))",
  );
  await contents.executeJavaScript(
    "[...document.querySelectorAll('.flow-entry .script-label')].find(el=>el.textContent.includes('Preview pipeline')).click()",
  );
  await click('.wf-tabs [data-view=Timeline]');
  await waitFor(
    "!!document.querySelector('.time-span.time-retry')&&!!document.querySelector('.wf-approve')",
  );
  await delay(350);
  await click('.wf-approve');
  await waitFor(
    "!!document.querySelector('.wf-run.success') && document.querySelector('.time-peak b')?.textContent==='2'",
  );
  await click('.time-row[data-node="2"] [data-attempt="1"]');
  await waitFor(
    "document.querySelector('.wf-attempt')?.value==='1'&&document.querySelector('.wf-inspector .xterm-rows')?.textContent.includes('Try 1')",
  );
  await waitFor("!!document.querySelector('.node-head .status.failed')");
  await capture('workflow-timeline');
  await click('.time-row[data-node="2"] [data-attempt="2"]');
  await waitFor(
    "document.querySelector('.wf-attempt')?.value==='2'&&document.querySelector('.wf-inspector .xterm-rows')?.textContent.includes('Try 2')",
  );
  await contents.executeJavaScript("pickOption('.wf-attempt','1')");
  await waitFor(
    "document.querySelector('.time-row[data-node=\"2\"] [data-attempt=\"1\"]')?.getAttribute('aria-pressed')==='true'",
  );
  await click('.wf-tabs [data-view=Graph]');
  await waitFor(
    "document.querySelector('.wf-inspector .xterm-rows')?.textContent.includes('Try 1')",
  );
  console.log('Timeline, parallel work, approval, retry, attempt picker and node logs OK');
  const searchId = await rpc({
    action: 'save',
    script: { ...item, id: '', name: 'Build events', parameters: [] },
    content: {
      original: null,
      value: [
        "console.log('INFO job-101 · Reading src/main.ts:12:8 and ./test.ts:9');",
        "for(let i=0;i<330;i++)console.log('INFO File '+i);",
        "console.log('WARN job-102 · Check configuration');",
        "for(let i=0;i<330;i++)console.log('INFO File '+i);",
        "console.log(JSON.stringify({level:'ERROR',message:'job-103 · Configuration failed'}));",
        "console.log('INFO Ready');process.stdin.once('data',()=>{console.log('INFO job-104 · Done');process.exit(0)});setTimeout(()=>process.exit(1),20000);",
      ].join('\n'),
    },
  });
  const searchRun = await rpc({ action: 'run', id: searchId });
  await waitFor(
    "window.bashboard.request({action:'snapshot'}).then(({value})=>value.scripts.some(s=>s.name==='Build events'&&s.log.includes('INFO Ready')))",
  );
  await contents.executeJavaScript(
    "[...document.querySelectorAll('.script-label')].find(el=>el.textContent.includes('Build events')).click()",
  );
  await waitFor("document.querySelector('h1')?.textContent==='Build events'");
  await click('.log-tools');
  await click('.log-regex');
  await contents.executeJavaScript("typeField('.log-pattern','[')");
  await waitFor("!!document.querySelector('.log-problem')");
  await contents.executeJavaScript("typeField('.log-pattern','job-\\\\d+')");
  await waitFor(
    "document.querySelector('.log-count')?.textContent==='1 / 3'&&document.querySelector('.active-hit')?.textContent==='job-101'",
  );
  await waitFor("document.querySelectorAll('.log-rows .log-path').length===2");
  await click('.next-hit');
  await waitFor("document.querySelector('.active-hit')?.textContent==='job-102'");
  await click('.log-only');
  await waitFor("document.querySelectorAll('.log-rows>div').length===3");
  await click('.prev-hit');
  await waitFor("document.querySelector('.active-hit')?.textContent==='job-103'");
  await capture('log-matches');
  await rpc({ action: 'input', id: searchId, runId: searchRun, value: 'finish' });
  await waitFor(
    "!!document.querySelector('.log-hold:enabled') && !document.querySelector('.log-rows').textContent.includes('job-104')",
  );
  await click('.log-hold');
  await waitFor("document.querySelector('.log-count')?.textContent==='1 / 4'");
  await click('.log-save');
  const exported = require('node:fs').readFileSync(exportPath, 'utf8');
  if (
    exported.split('\n').length !== 4 ||
    !exported.includes('job-104') ||
    exported.includes('INFO File')
  )
    throw Error('Exported unrelated lines');
  await contents.executeJavaScript("pickOption('.log-level','JSON')");
  await waitFor(
    "document.querySelector('.log-count')?.textContent==='1 / 1' && !!document.querySelector('.log-rows [data-level=ERROR]')",
  );
  await click('.log-clear');
  await click('.log-viewer .bare');
  console.log('Cross-page log search, invalid regex, frozen view, filtered export and refresh OK');
  if (process.platform === 'win32') {
    await win.loadFile(join(__dirname, '../../dist/desktop/index.html'));
    await waitFor("!!document.querySelector('.settings-button')");
    const { Menu } = require('electron');
    let actions;
    const originalMenu = Menu.buildFromTemplate;
    Menu.buildFromTemplate = function (items) {
      if (items.some((item) => item.label === 'Test service')) actions = items;
      return originalMenu.call(this, items);
    };
    await click('.settings-button');
    const show = win.show;
    win.show = () => {};
    await click('[name=closeToTray]');
    await waitFor("document.querySelector('[name=closeToTray]').checked");
    win.close();
    await delay(120);
    if (win.isDestroyed()) throw Error('Closing with a tray should keep the desktop alive');
    const probe = require('node:net').createServer();
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    const code =
      "require('node:net').createServer().listen(" +
      port +
      ",'127.0.0.1',()=>console.log('Listening'));setTimeout(()=>process.exit(),30000)";
    const service = await rpc({
      action: 'save',
      script: {
        id: '',
        name: 'Test service',
        category: '',
        cwd: '',
        path: '',
        args: [],
        env: {},
        shell: 'node',
        portCheck: { protocol: 'TCP', port, graceSeconds: 5 },
      },
      content: {
        original: null,
        value:
          "require('node:child_process').spawn(process.execPath,['-e'," +
          JSON.stringify(code) +
          "],{stdio:'inherit'})",
      },
    });
    await rpc({ action: 'run', id: service });
    await waitFor(
      "window.bashboard.request({action:'snapshot'}).then(({value})=>value.scripts.some(s=>s.name==='Test service'&&s.log.includes('Listening')))",
    );
    const monitor = actions[1];
    const output = actions.find((a) => a.label === 'Test service');
    monitor.click();
    await delay(100);
    await waitFor(
      "!!document.querySelector('.settings[open]')&&!document.querySelector('.processes')",
    );
    await click('.settings .primary');
    monitor.click();
    await waitFor("!!document.querySelector('.process-tree summary')");
    await click('.process-tree summary');
    await waitFor(
      "!!document.querySelector('.port-status[data-state=ready],.port-status[data-state=unknown]')",
    );
    if (
      await contents.executeJavaScript("!!document.querySelector('.port-status[data-state=ready]')")
    ) {
      await waitFor("document.querySelectorAll('.process-tree tbody tr').length>=2");
    }
    await capture('port-monitor');
    await click('.processes .bare');
    output.click();
    await waitFor("document.querySelector('h1')?.textContent==='Test service'");
    await rpc({ action: 'stop', id: service });
    await waitFor(
      "window.bashboard.request({action:'snapshot'}).then(({value})=>!value.scripts.find(s=>s.name==='Test service').runId)",
    );
    output.click();
    await waitFor("!!document.querySelector('.processes')");
    await click('.processes .bare');
    Menu.buildFromTemplate = originalMenu;
    console.log('Port editor, child listener, tray navigation and stale selection OK');
    await click('.settings-button');
    await click('[name=closeToTray]');
    await waitFor("!document.querySelector('[name=closeToTray]').checked");
    win.show = show;
    await click('.settings .primary');
    console.log('Close to tray and restore preferences OK');
  }
  await rpc({
    action: 'automation',
    target: { id: searchId },
    schedule: { kind: 'interval', minutes: 35 },
  });
  const beforeTransfer = await rpc({ action: 'snapshot' });
  const originalRule = beforeTransfer.rules.find((r) => r.target.id === searchId);
  const chooseTransferOptions = async () => {
    await waitFor(
      "!!document.querySelector('.transfer-settings') && !!document.querySelector('.transfer-rules')",
    );
    if (
      await contents.executeJavaScript(
        "!!document.querySelector('.transfer-options input:checked')",
      )
    )
      throw Error('Settings and automation must be opt-in');
    await click('.transfer-settings');
    await click('.transfer-rules');
    await waitFor(
      "!!document.querySelector('.transfer-settings-preview') && !!document.querySelector('.transfer-rule-preview') && !!document.querySelector('.folder-confirm:enabled')",
    );
  };
  await click('.add');
  await click('.export-library');
  await chooseTransferOptions();
  await capture('library-transfer');
  await click('.folder-confirm');
  await waitFor("!document.querySelector('.folder-dialog')");
  const bundle = JSON.parse(require('node:fs').readFileSync(folderPath, 'utf8'));
  if (
    bundle.version !== 5 ||
    !bundle.rules.some((r) => r.target.id === searchId) ||
    bundle.preferences.retention !== beforeTransfer.preferences.retention
  )
    throw Error('Incomplete library export');
  await rpc({
    action: 'automation',
    target: { id: searchId },
    previous: originalRule.revision,
    schedule: null,
  });
  const changedLimit = beforeTransfer.preferences.retention === 44 ? 45 : 44;
  await rpc({ action: 'preferences', change: { retention: changedLimit } });
  await waitFor(
    "window.bashboard.request({action:'snapshot'}).then(({value})=>value.preferences.retention===" +
      changedLimit +
      ')',
  );
  await click('.add');
  await click('.import-library');
  await chooseTransferOptions();
  await click('.folder-confirm');
  await waitFor("!document.querySelector('.folder-dialog')");
  const restored = await rpc({ action: 'snapshot' });
  const importedRule = restored.rules.find(
    (r) => r.schedule.minutes === 35 && r.target.id !== searchId,
  );
  if (
    !importedRule?.paused ||
    !restored.scripts.some(
      (s) => s.id === importedRule.target.id && s.name.startsWith('Build events'),
    ) ||
    restored.preferences.retention !== beforeTransfer.preferences.retention
  )
    throw Error('Failed to restore settings or remap a paused rule');
  console.log('Opt-in library settings and paused automation OK');
}

async function checkWebviews(snapshot) {
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    webPreferences: { backgroundThrottling: false },
  });
  const evaluate = (code) => win.webContents.executeJavaScript(code);
  const check = async (condition) => {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(condition)) return;
      await delay(30);
    }
    throw Error(
      'Webview assertion failed: ' +
        condition +
        ' ' +
        (await evaluate("document.querySelector('article')?.innerText.slice(0,320)")),
    );
  };
  snapshot.preferences.language = 'en';
  snapshot.workflows = [];
  snapshot.workflowRuns = [];
  snapshot.scripts = Array.from({ length: 50 }, (_, i) => ({
    ...snapshot.scripts[0],
    id: 'test-' + i,
    name: 'Script ' + i,
    category: 'Group',
    parameters: undefined,
  }));
  const publish = () =>
    evaluate(
      `window.postMessage({change:{kind:'snapshot',snapshot:${JSON.stringify(snapshot)}}},'*')`,
    );
  const scroll = async () => {
    await check("document.querySelectorAll('.script').length===50");
    await evaluate("document.querySelector('.tree').scrollTop=100000");
    await check(`(() => {
      const tree=document.querySelector('.tree'), footer=document.querySelector('footer');
      return tree.scrollTop>0 && tree.scrollWidth<=tree.clientWidth && document.documentElement.scrollHeight<=innerHeight+1 &&
        document.querySelectorAll('.script')[49].getBoundingClientRect().bottom<=tree.getBoundingClientRect().bottom &&
        footer.getBoundingClientRect().bottom<=innerHeight+1;
    })()`);
  };
  try {
    win.setContentSize(224, 630);
    await win.loadFile(join(__dirname, 'theme.html'), { query: { view: 'sidebar' } });
    await check("window.requested && document.body.dataset.follow==='vscode'");
    await publish();
    await scroll();
    await check(
      "!document.querySelector('article,.splitter') && !!document.querySelector('.dashboard-link')",
    );
    await evaluate("document.querySelectorAll('.script .script-label')[49].click()");
    await check("window.destination?.view==='output' && window.destination.id==='test-49'");
    const target = await evaluate('window.destination');
    await evaluate("document.querySelector('.add').click()");
    await check("!!document.querySelector('.wf-new')");
    await evaluate("document.querySelector('.wf-new').click()");
    await check(
      "window.destination?.view==='workflow' && window.destination.flow.create && !document.querySelector('dialog')",
    );
    win.setContentSize(1080, 680);
    await win.loadFile(join(__dirname, 'theme.html'), { query: { view: 'dashboard' } });
    await check("window.requested && document.body.dataset.follow==='vscode'");
    await evaluate(`window.postMessage({destination:${JSON.stringify(target)}},'*')`);
    await publish();
    await check("document.querySelector('h1')?.textContent==='Script 49'");
    await scroll();
    await evaluate("window.postMessage({libraryVisible:true},'*')");
    await check(
      "!document.querySelector('aside,.splitter') && document.querySelector('article').offsetWidth>=innerWidth-1",
    );
    await evaluate("window.postMessage({destination:{view:'workflow',flow:{create:true}}},'*')");
    await check(
      "!!document.querySelector('article .wf-node') && !document.querySelector('dialog')",
    );
    await evaluate("window.postMessage({libraryVisible:false},'*')");
    await check(
      "!!document.querySelector('aside .tree') && !!document.querySelector('article .wf-input')",
    );
    await evaluate("document.querySelector('.wf-header button').click()");
    await check("document.querySelector('.script.selected b')?.textContent==='Script 49'");
    const node = {
      script: 'test-49',
      name: 'Repeated',
      status: 'success',
      attempts: 1,
      retries: 0,
      after: [],
      confirm: false,
      passOutput: false,
    };
    const steps = [
      {
        ...node,
        attempts: 3,
        retries: 2,
        attemptIds: ['failed', null, 'recovered'],
        runId: 'recovered',
      },
      { ...node, after: [1], runId: 'later' },
    ];
    snapshot.workflows = [{ id: 'flow', name: 'Retry twice', revision: 1, failFast: true, steps }];
    snapshot.workflowRuns = [
      {
        id: 'session',
        name: 'Retry twice',
        workflowId: 'flow',
        revision: 1,
        startedAt: 1,
        finishedAt: 99,
        status: 'success',
        steps,
      },
    ];
    snapshot.scripts[49].log = 'UNRELATED';
    await evaluate("window.logs={failed:'failure log', recovered:'second log', later:'last log'}");
    await publish();
    await check("!!document.querySelector('.tree .flow-entry')");
    await evaluate("document.querySelector('.flow-entry .script-label').click()");
    const output = "document.querySelector('.wf-inspector .xterm-rows')?.textContent";
    await check(output + ".includes('last log')");
    await evaluate("document.querySelector('.wf-node').click()");
    await check(output + ".includes('second log')");
    await evaluate(
      "const attempts=document.querySelector('.wf-attempt'); attempts.value='1'; attempts.dispatchEvent(new Event('change',{bubbles:true}))",
    );
    await check(output + ".includes('failure log')");
    await check('!' + output + ".includes('UNRELATED')");
    await evaluate("document.querySelector('.script-pane nav button:nth-child(2)').click()");
    await check("!!document.querySelector('.script-pane .insights')");
    await evaluate("document.querySelector('.script-pane nav button:first-child').click()");
    await check(output + ".includes('failure log')");
    await evaluate(
      "document.querySelector('.wf-attempt').value='2'; document.querySelector('.wf-attempt').dispatchEvent(new Event('change',{bubbles:true}))",
    );
    await check("document.querySelector('.wf-empty')?.textContent.includes('could not start')");
    await evaluate("delete window.logs.later;document.querySelectorAll('.wf-node')[1].click()");
    await check("document.querySelector('.wf-empty')?.textContent.includes('no longer available')");
    await check("!document.querySelector('.wf-inspector .xterm-rows')");
    await evaluate(
      "window.historyRows=[{id:'old',startedAt:1,finishedAt:99,status:'success',exitCode:null,outputBytes:9,nodes:1,succeeded:1,retries:0}]; window.archived=" +
        JSON.stringify({
          ...snapshot.workflowRuns[0],
          id: 'old',
          name: 'Older graph',
          steps: [steps[0]],
        }),
    );
    await evaluate("document.querySelector('.wf-tabs button:last-child').click()");
    await check("!!document.querySelector('.workflows .history-row')");
    await evaluate("document.querySelector('.workflows .history-row').click()");
    await check(
      "document.querySelector('.wf-heading h1')?.textContent==='Older graph' && document.querySelectorAll('.wf-node').length===1",
    );
    await check(output + ".includes('second log')");
    snapshot.workflows = [];
    await evaluate("document.querySelector('.wf-tabs [data-view=Timeline]').click()");
    await check("document.querySelector('.time-key')?.textContent.includes('Partial timeline')");
    await evaluate(
      "window.historyRows=Array.from({length:34},(_,i)=>({...window.historyRows[0],id:'batch-'+i,finishedAt:200-i,peakParallel:i<31?2:undefined}));document.querySelector('.wf-tabs [data-view=Statistics]').click()",
    );
    await check("document.querySelectorAll('.bar-slot').length===30");
    await evaluate(
      "const series=document.querySelector('.chart-head select');series.value='Peak parallelism';series.dispatchEvent(new Event('change',{bubbles:true}))",
    );
    await check("document.querySelector('.readout')?.textContent.includes('31 / 34')");
    await evaluate("document.querySelector('.chart-pages button:first-child').click()");
    await check(
      "document.querySelectorAll('.bar-slot').length===4&&document.querySelectorAll('.bar.unmeasured').length===3",
    );
    await check("document.querySelector('.metric:nth-child(3) strong')?.textContent==='2'");
    await evaluate("document.querySelector('.chart-pages button:last-child').click()");
    await check("document.querySelectorAll('.bar-slot').length===30");
    await publish();
    await evaluate(
      "const filterInput=document.querySelector('.search input');filterInput.focus();document.execCommand('insertText',false,'Retry twice')",
    );
    await check(
      "document.querySelector('.flow-archive[open] .archive-entry')?.textContent.includes('Retry twice') && !document.querySelector('.tree .empty')",
    );
    console.log('Node selection, individual attempts, repeated script and expired history OK');
    console.log('Compact sidebar, dashboard navigation and long lists in both VS Code layouts OK');
  } finally {
    win.destroy();
  }
}
run().then(
  () => app.exit(0),
  (e) => {
    console.error(e);
    app.exit(1);
  },
);
