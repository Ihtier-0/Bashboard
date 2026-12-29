import { cliConfig, testEdition } from '../../packages/core/config.ts';
import {
  app,
  Notification,
  BrowserWindow,
  ipcMain,
  dialog,
  clipboard,
  shell,
  Tray,
  Menu,
  nativeImage,
} from 'electron';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { AgentClient } from '../../packages/agent/client.ts';
import { deletionDialog, handle, type NativeActions } from '../../packages/agent/host.ts';
import type { Request, Change, RunAlert } from '../../packages/core/model.ts';
import type { TrayDestination } from '../../packages/ui/navigation.ts';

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
let tray: Tray | undefined,
  quitting = false,
  menuKey = '';
function reveal() {
  if (win?.isMinimized()) win.restore();
  win?.show();
  win?.focus();
}
function openTrayView(target: TrayDestination) {
  reveal();
  win?.webContents.send('bashboard:tray', target);
}
function clearTray() {
  tray?.destroy();
  tray = undefined;
  menuKey = '';
}
function syncTray(change: Change) {
  const snap =
    change.kind === 'snapshot'
      ? change.snapshot
      : change.kind === 'state'
        ? change.state
        : undefined;
  if (!snap || quitting) return;
  if (!snap.preferences.closeToTray) {
    if (tray && win && !win.isVisible()) reveal();
    clearTray();
    return;
  }
  if (!tray) {
    try {
      const icon = nativeImage.createFromPath(join(__dirname, 'tray.png'));
      if (icon.isEmpty()) throw Error('Missing tray icon');
      tray = new Tray(icon.resize({ width: process.platform === 'darwin' ? 18 : 24 }));
      tray.on('click', reveal);
    } catch {
      void client
        .request({ action: 'preferences', change: { closeToTray: false } })
        .catch(() => {});
      return;
    }
  }
  const ru = snap.preferences.language === 'ru';
  const active = snap.scripts.flatMap(({ id, runId, name, status }) =>
    runId ? [{ id, runId, name, status }] : [],
  );
  const visible = active.slice(0, 10);
  const key = JSON.stringify([ru, active.length, visible]);
  if (menuKey === key) return;
  menuKey = key;
  const label = (ru ? 'Запущено' : 'Running') + ' · ' + active.length;
  tray.setToolTip(productName + ' — ' + label);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: (ru ? 'Открыть ' : 'Open ') + productName, click: reveal },
      {
        label: (ru ? 'Активные процессы' : 'Active processes') + ' · ' + active.length,
        click: () => openTrayView({ view: 'processes' }),
      },
      ...visible.map(({ id, runId, name, status }) => ({
        label:
          (status === 'waiting' ? (ru ? 'Ожидает ввод · ' : 'Waiting · ') : '') +
          Array.from(name.replace(/[\x00-\x1f]/g, ' '))
            .slice(0, 55)
            .join('')
            .replaceAll('&', '&&'),
        click: () => openTrayView({ view: 'output', id, runId }),
      })),
      ...(active.length > visible.length
        ? [
            {
              label: (ru ? 'Показать все' : 'Show all') + '…',
              click: () => openTrayView({ view: 'processes' }),
            },
          ]
        : []),
      { type: 'separator' },
      { label: ru ? 'Выйти' : 'Quit', click: () => app.quit() },
    ]),
  );
}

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
    client.on('change', (change: Change) => {
      syncTray(change);
      win?.webContents.send('bashboard:change', change);
    });
    client.on('alert', ({ message }: RunAlert) => {
      const notification = new Notification({ title: productName, body: message });
      notification.on('click', reveal);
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
    win.on('close', (e) => {
      if (!quitting && tray) {
        e.preventDefault();
        win?.hide();
      }
    });
    win.on('closed', () => {
      clearTray();
      deletion.cancel();
      win = null;
      client.close();
    });
  }
  open();
  app.on('activate', () => {
    if (!win) open();
    else reveal();
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => {
  quitting = true;
  clearTray();
  client?.close();
});
