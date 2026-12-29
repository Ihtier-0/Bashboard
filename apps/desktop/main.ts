import { cliConfig, testEdition } from '../../packages/core/config.ts';
import { app, Notification, BrowserWindow, ipcMain, dialog, clipboard, shell } from 'electron';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { AgentClient } from '../../packages/agent/client.ts';
import { deletionDialog, handle, type NativeActions } from '../../packages/agent/host.ts';
import type { Request, Change, RunAlert } from '../../packages/core/model.ts';

const productName = testEdition ? 'Bashboard Test' : 'Bashboard';
app.setName(productName);
if (process.platform === 'win32')
  app.setAppUserModelId(testEdition ? 'io.bashboard.test' : 'io.bashboard.app');
const deletion = deletionDialog((prompt) => win?.webContents.send('bashboard:delete', prompt));
const native: NativeActions = {
  async saveFolder(defaultPath) {
    const result = await dialog.showSaveDialog({
      defaultPath,
      filters: [{ name: 'Bashboard', extensions: ['json'] }],
    });
    return result.canceled ? undefined : result.filePath;
  },
  async pickFolderFile() {
    return (
      await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: [{ name: 'Bashboard', extensions: ['json'] }],
      })
    ).filePaths[0];
  },
  confirmDelete: deletion.confirmDelete,
  async saveLog() {
    const result = await dialog.showSaveDialog({
      defaultPath: 'bashboard.log',
      filters: [{ name: 'Log', extensions: ['log', 'txt'] }],
    });
    return result.canceled ? undefined : result.filePath;
  },
  reveal(path) {
    shell.showItemInFolder(path);
  },
  async confirm(message, ru) {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message,
      buttons: ru ? ['Отмена', 'Подтвердить'] : ['Cancel', 'Confirm'],
      defaultId: 0,
      cancelId: 0,
    });
    return response === 1;
  },
  async pickFile(directory) {
    return (await dialog.showOpenDialog({ properties: [directory ? 'openDirectory' : 'openFile'] }))
      .filePaths[0];
  },
  copy(text) {
    clipboard.writeText(text);
  },
  async open(file) {
    const custom = process.env.VISUAL || process.env.EDITOR;
    if (custom) {
      const child = spawn(custom, [file], { detached: true, stdio: 'ignore' });
      await once(child, 'spawn');
      child.unref();
      return;
    }
    // Windows shell associations can run .bat or .cmd instead of editing them.
    if (process.platform === 'win32' || process.platform === 'darwin') {
      const mac = process.platform === 'darwin';
      const editor = spawn(
        mac
          ? '/usr/bin/open'
          : join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe'),
        mac ? ['-e', file] : [file],
        { detached: true, stdio: 'ignore' },
      );
      await once(editor, 'spawn');
      editor.unref();
      return;
    }
    const error = await shell.openPath(file);
    if (error) throw new Error(error);
  },
};
let win: BrowserWindow | null = null;
let client: AgentClient;

app.whenReady().then(() => {
  ipcMain.on('bashboard:decision', (event, token: string, choice: boolean) => {
    if (win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)
      deletion.answer(token, choice);
  });
  ipcMain.handle('bashboard:request', (event, req: Request) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
      return { ok: false, error: 'Invalid sender' };
    return handle(client, native, req);
  });
  function open() {
    try {
      client = new AgentClient({
        reviewUpdates: true,
        alerts: Notification.isSupported() ? 'desktop' : undefined,
        config: testEdition ? undefined : cliConfig(process.argv.slice(1)),
        entry: join(app.isPackaged ? process.resourcesPath : __dirname, 'agent.cjs'),
      });
    } catch (e) {
      dialog.showErrorBox('Bashboard configuration error', String(e));
      app.quit();
      return;
    }
    client.on('change', (change: Change) => win?.webContents.send('bashboard:change', change));
    client.on('alert', ({ message }: RunAlert) => {
      const notification = new Notification({ title: productName, body: message });
      notification.on('click', () => {
        win?.show();
        win?.focus();
      });
      notification.show();
    });
    client.on('warning', (error) => dialog.showErrorBox('Bashboard', String(error)));

    win = new BrowserWindow({
      width: 1150,
      height: 750,
      minWidth: 720,
      minHeight: 450,
      title: productName,
      backgroundColor: '#1c2028',
      webPreferences: {
        preload: join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.loadFile(join(__dirname, 'index.html'));
    win.on('closed', () => {
      deletion.cancel();
      win = null;
      client.close();
    });
  }
  open();
  app.on('activate', () => {
    if (!win) open();
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => client?.close());
