import { contextBridge, ipcRenderer } from 'electron';
import type { Request, Change, DeletePrompt } from '../../packages/core/model.ts';
import type { TrayDestination } from '../../packages/ui/navigation.ts';
contextBridge.exposeInMainWorld('bashboard', {
  onTray: (fn: (target: TrayDestination) => void) => {
    const listener = (_event: unknown, target: TrayDestination) => fn(target);
    ipcRenderer.on('bashboard:tray', listener);
    return () => ipcRenderer.removeListener('bashboard:tray', listener);
  },
  request: (req: Request) => ipcRenderer.invoke('bashboard:request', req),
  decide: (token: string, choice: boolean) => ipcRenderer.send('bashboard:decision', token, choice),
  onDelete: (fn: (prompt: DeletePrompt) => void) => {
    const listener = (_event: unknown, prompt: DeletePrompt) => fn(prompt);
    ipcRenderer.on('bashboard:delete', listener);
    return () => ipcRenderer.removeListener('bashboard:delete', listener);
  },
  subscribe: (fn: (s: Change) => void) => {
    const listener = (_event: unknown, s: Change) => fn(s);
    ipcRenderer.on('bashboard:change', listener);
    return () => ipcRenderer.removeListener('bashboard:change', listener);
  },
});
