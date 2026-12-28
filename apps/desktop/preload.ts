import {contextBridge,ipcRenderer} from 'electron';
import type {Request,Snapshot} from '../../packages/core/model.ts';
contextBridge.exposeInMainWorld('bashboard',{request:(req:Request)=>ipcRenderer.invoke('bashboard:request',req),subscribe:(fn:(s:Snapshot)=>void)=>{const listener=(_event:unknown,s:Snapshot)=>fn(s);ipcRenderer.on('bashboard:change',listener);return ()=>ipcRenderer.removeListener('bashboard:change',listener);}});
