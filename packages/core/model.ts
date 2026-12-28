export type Status = 'idle' | 'running' | 'waiting' | 'success' | 'failed' | 'cancelled';
export interface Script { id: string; name: string; path: string; args: string[]; cwd: string; shell: string; category: string; env: Record<string,string> }
export interface Run { id: string; startedAt: number; finishedAt: number; exitCode: number | null; status: Status; outputBytes: number; log: string }
export interface ScriptView extends Script { status: Status; pid?: number; startedAt?: number; log: string; history: Run[] }
export interface Snapshot { configPath: string; scripts: ScriptView[]; platform: string; waitingDetection: boolean }
export type Request = { action: 'snapshot' } | { action:'save'; script: Script } | { action:'delete'|'run'|'stop'|'clear'|'copy'|'open'; id:string } | { action:'input'; id:string; value:string } | {action:'readSource';id:string} | {action:'writeSource';id:string;value:string} | {action:'pickFile'};
export type Reply = { ok: true; value?: unknown } | { ok: false; error: string };
export function splitArgs(text: string): string[] {
  const result: string[] = []; let token = '', quote = '', started = false;
  for (let i=0;i<text.length;i++) { const c=text[i];
    if(c==='\\' && quote!=="'" && i+1<text.length){ token+=text[++i]; started=true; }
    else if(quote){ if(c===quote) quote=''; else token+=c; }
    else if(c==='"'||c==="'"){quote=c;started=true;}
    else if(/\s/.test(c)){ if(started){result.push(token);token='';started=false;} }
    else {token+=c;started=true;}
  }
  if(quote) throw new Error('Unclosed quote in arguments'); if(started)result.push(token);return result;
}
export function stats(runs:Run[]) {
  const durations=runs.map(r=>Math.max(0,r.finishedAt-r.startedAt)).sort((a,b)=>a-b);
  return {count:runs.length, success:runs.length?runs.filter(r=>r.status==='success').length/runs.length:0, average:durations.length?durations.reduce((a,b)=>a+b,0)/durations.length:0, p95:durations.length?durations[Math.ceil(durations.length*.95)-1]:0, min:durations[0]??0,max:durations.at(-1)??0};
}
