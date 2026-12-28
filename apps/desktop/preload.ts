import { contextBridge, ipcRenderer } from 'electron';
import type { Request, Change } from '../../packages/core/model.ts';
contextBridge.exposeInMainWorld('bashboard', {
  request: (req: Request) => ipcRenderer.invoke('bashboard:request', req),
  subscribe: (fn: (s: Change) => void) => {
    const listener = (_event: unknown, s: Change) => fn(s);
    ipcRenderer.on('bashboard:change', listener);
    return () => ipcRenderer.removeListener('bashboard:change', listener);
  },
});
