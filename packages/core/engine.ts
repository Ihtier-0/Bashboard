import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {readFileSync,readlinkSync,existsSync,copyFileSync} from 'node:fs';
import {dirname,resolve,join} from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {configPath,loadScripts,saveScripts,readJson,writeJson} from './config.ts';
import type {Script,Run,Snapshot,Status,Request} from './model.ts';
type Active={child:ChildProcessWithoutNullStreams;startedAt:number;log:string;bytes:number;status:Status;cancelled:boolean;error:boolean;timer?:ReturnType<typeof setInterval>};
const MAX_LOG=500_000, MAX_HISTORY=100;
export class Engine extends EventEmitter {
  readonly path:string; private scripts:Script[]; private active=new Map<string,Active>(); private histories:Record<string,Run[]>; private logs=new Map<string,string>(); private historyPath:string; private notifyTimer?:ReturnType<typeof setTimeout>;
  constructor(path=configPath()){super();this.path=resolve(path);this.scripts=loadScripts(this.path);this.historyPath=this.path+'.runs.json';this.histories=readJson(this.historyPath,{});}
  private update(){if(!this.notifyTimer)this.notifyTimer=setTimeout(()=>{this.notifyTimer=undefined;this.emit('change',this.snapshot());},60);}
  snapshot():Snapshot{return {configPath:this.path,platform:process.platform,waitingDetection:process.platform==='linux',scripts:this.scripts.map(s=>{const a=this.active.get(s.id), h=this.histories[s.id]||[];return {...s,status:a?.status||h[0]?.status||'idle',pid:a?.child.pid,startedAt:a?.startedAt,log:this.logs.get(s.id)??h[0]?.log??'',history:h};})};}
  script(id:string){const s=this.scripts.find(s=>s.id===id);if(!s)throw new Error('Script not found');return s;}
  source(id:string){return resolve(dirname(this.path),this.script(id).path);}
  save(script:Script){if(!script.name.trim()||!script.path.trim()||!Array.isArray(script.args)||!script.args.every(a=>typeof a==='string'))throw new Error('Name, path and valid arguments required');if(this.active.has(script.id))throw new Error('Stop the script first');const next=this.scripts.filter(s=>s.id!==script.id);const at=this.scripts.findIndex(s=>s.id===script.id);next.splice(at<0?next.length:at,0,{...script,id:script.id||randomUUID()});this.persist(next);}
  private persist(next:Script[]){if(existsSync(this.path)&&!existsSync(this.path+'.bak'))copyFileSync(this.path,this.path+'.bak');saveScripts(this.path,next);this.scripts=next;this.update();}
  private append(id:string,a:Active,chunk:string){a.log=(a.log+chunk).slice(-MAX_LOG);this.logs.set(id,((this.logs.get(id)||'')+chunk).slice(-MAX_LOG));this.update();}
  run(id:string){if(this.active.has(id))throw new Error('Already running');const s=this.script(id),file=this.source(id),cwd=s.cwd?resolve(dirname(this.path),s.cwd):dirname(file);const shell=s.shell||'bash';let executable=shell,args=[file,...s.args];
    if(shell==='powershell'||shell==='pwsh')args=['-NoProfile','-File',file,...s.args];
    if(shell==='cmd'||shell==='cmd.exe'){if([file,...s.args].some(x=>/[&|<>^%\r\n!" ]/.test(x)))throw new Error('CMD paths/arguments with spaces or metacharacters are not supported yet; use PowerShell');args=['/d','/c',file,...s.args];}
    if(shell==='direct'){executable=file;args=s.args;}
    const child=spawn(executable,args,{cwd,env:{...process.env,...s.env},stdio:'pipe',windowsHide:true,detached:process.platform!=='win32'});const a:Active={child,startedAt:Date.now(),log:'',bytes:0,status:'running',cancelled:false,error:false};this.active.set(id,a);this.append(id,a,`\n--- Run ${new Date(a.startedAt).toISOString()} ---\n`);
    const decoders=[new StringDecoder('utf8'),new StringDecoder('utf8')];[child.stdout,child.stderr].forEach((stream,i)=>stream.on('data',(b:Buffer)=>{a.bytes+=b.length;this.append(id,a,decoders[i].write(b));}));child.stdin.on('error',()=>{});
    child.on('error',e=>{a.error=true;this.append(id,a,`\n[error: ${e.message}]\n`);});
    child.once('close',(code)=>{clearInterval(a.timer);for(const d of decoders)this.append(id,a,d.end());this.append(id,a,`\n[exit code: ${code??'none'}]\n`);const run:Run={id:randomUUID(),startedAt:a.startedAt,finishedAt:Date.now(),exitCode:code,status:a.cancelled?'cancelled':code===0&&!a.error?'success':'failed',outputBytes:a.bytes,log:a.log};this.active.delete(id);this.histories[id]=[run,...(this.histories[id]||[])].slice(0,MAX_HISTORY);try{writeJson(this.historyPath,this.histories);}catch(e){this.emit('warning',String(e));}this.update();});
    if(process.platform==='linux')a.timer=setInterval(()=>{const status=child.pid&&waiting(child.pid)?'waiting':'running';if(a.status!==status){a.status=status;this.update();}},500);this.update();}
  stop(id:string){const a=this.active.get(id);if(!a)return;a.cancelled=true;const pid=a.child.pid;if(!pid)return;if(process.platform==='win32'){const fallback=()=>{if(this.active.get(id)===a)a.child.kill();};const k=spawn('taskkill',['/PID',String(pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});k.on('error',fallback);k.on('close',fallback);const timer=setTimeout(()=>{fallback();if(k.exitCode===null)k.kill();},1500);timer.unref();}else{try{process.kill(-pid,'SIGTERM');}catch{a.child.kill();}const timer=setTimeout(()=>{if(this.active.get(id)===a)try{process.kill(-pid,'SIGKILL');}catch{}},3000);timer.unref();}}
  stopAll(){for(const id of this.active.keys())this.stop(id);}
  async request(req:Request):Promise<unknown>{switch(req.action){case 'snapshot':return this.snapshot();case 'save':this.save(req.script);break;case 'run':this.run(req.id);break;case 'stop':this.stop(req.id);break;case 'delete':if(this.active.has(req.id))throw new Error('Stop the script first');this.persist(this.scripts.filter(s=>s.id!==req.id));break;case 'input':{const a=this.active.get(req.id);if(!a)throw new Error('Not running');a.child.stdin.write(req.value.endsWith('\n')?req.value:req.value+'\n');break;}case 'clear':this.logs.set(req.id,'');this.update();break;case 'readSource':return readFileSync(this.source(req.id),'utf8');default:throw new Error('Unsupported request');}return this.snapshot();}
}
function waiting(pid:number):boolean{try{const fd=readlinkSync(`/proc/${pid}/fd/0`), queue=[pid],seen=new Set<number>();const nr=({x64:'0',ia32:'3',arm64:'63',arm:'3',riscv64:'63'} as Record<string,string>)[process.arch];if(!nr)return false;while(queue.length){const p=queue.pop()!;if(seen.has(p))continue;seen.add(p);try{const call=readFileSync(`/proc/${p}/syscall`,'utf8').trim().split(/\s+/);if(call[0]===nr&&Number(call[1])===0&&readlinkSync(`/proc/${p}/fd/0`)===fd)return true;}catch{}try{queue.push(...readFileSync(`/proc/${p}/task/${p}/children`,'utf8').trim().split(/\s+/).filter(Boolean).map(Number));}catch{}}}catch{}return false;}
