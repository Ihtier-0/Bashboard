import { contextBridge, ipcRenderer } from 'electron';
import type { Request, Change, DeletePrompt } from '../../packages/core/model.ts';
contextBridge.exposeInMainWorld('bashboard', {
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
