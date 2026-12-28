import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { applyChange, definition, stats } from '../core/model.ts';
import type { Change, Request, Reply, Snapshot, Script, ScriptView } from '../core/model.ts';
declare global {
  interface Window {
    bashboard?: {
      request: (r: Request) => Promise<Reply>;
      subscribe: (fn: (s: Change) => void) => () => void;
    };
  }
}
declare const acquireVsCodeApi: () => { postMessage: (v: unknown) => void };
const api = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
let messageId = 0;
const pending = new Map<number, (r: Reply) => void>();
const subscribers = new Set<(s: Change) => void>();
window.addEventListener('message', (e) => {
  const m = e.data;
  if (m?.change) subscribers.forEach((fn) => fn(m.change));
  if (typeof m?.id === 'number' && m.reply) {
    pending.get(m.id)?.(m.reply);
    pending.delete(m.id);
  }
});
function request(r: Request): Promise<Reply> {
  if (window.bashboard) return window.bashboard.request(r);
  return new Promise((resolve) => {
    if (!api) {
      resolve({ ok: false, error: 'No host connected' });
      return;
    }
    const id = ++messageId;
    pending.set(id, resolve);
    api.postMessage({ id, request: r });
    setTimeout(() => {
      if (pending.delete(id)) resolve({ ok: false, error: 'Host request timed out' });
    }, 15000);
  });
}
const duration = (ms: number) =>
  ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
const isRunning = (s: ScriptView) => s.status === 'running' || s.status === 'waiting';
const empty = (): Script => ({
  id: '',
  name: '',
  path: '',
  args: [],
  cwd: '',
  shell: 'bash',
  category: '',
  env: {},
});
function Console({ log }: { log: string }) {
  const mount = useRef<HTMLDivElement>(null),
    term = useRef<Terminal | null>(null),
    last = useRef(''),
    search = useRef<SearchAddon | null>(null),
    [query, setQuery] = useState(''),
    [regex, setRegex] = useState(false);
  useEffect(() => {
    const t = new Terminal({
      convertEol: true,
      disableStdin: true,
      fontSize: 13,
      scrollback: 12000,
      theme: { background: '#10141b', foreground: '#d9e2ef' },
    });
    const fit = new FitAddon();
    t.loadAddon(fit);
    const finder = new SearchAddon();
    t.loadAddon(finder);
    search.current = finder;
    t.open(mount.current!);
    term.current = t;
    const resize = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {}
    });
    resize.observe(mount.current!);
    fit.fit();
    last.current = '';
    return () => {
      resize.disconnect();
      t.dispose();
      term.current = null;
      search.current = null;
    };
  }, []);
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    if (log.startsWith(last.current)) {
      t.write(log.slice(last.current.length));
    } else {
      t.reset();
      t.write(log);
    }
    last.current = log;
  }, [log]);
  return (
    <div className="console-wrap">
      <div className="log-search">
        <input
          aria-label="Search log"
          placeholder="Search log…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && query)
              try {
                if (e.shiftKey) search.current?.findPrevious(query, { regex });
                else search.current?.findNext(query, { regex });
              } catch {}
          }}
        />
        <label>
          <input type="checkbox" checked={regex} onChange={(e) => setRegex(e.target.checked)} />{' '}
          Regex
        </label>
        <button
          title="Previous match"
          onClick={() => {
            try {
              if (query) search.current?.findPrevious(query, { regex });
            } catch {}
          }}
        >
          ↑
        </button>
        <button
          title="Next match"
          onClick={() => {
            try {
              if (query) search.current?.findNext(query, { regex });
            } catch {}
          }}
        >
          ↓
        </button>
      </div>
      <div className="console" ref={mount} />
    </div>
  );
}
function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null),
    [selected, setSelected] = useState(''),
    [filter, setFilter] = useState(''),
    [tab, setTab] = useState('output'),
    [input, setInput] = useState(''),
    [error, setError] = useState(''),
    [draft, setDraft] = useState<Script | null>(null),
    [argText, setArgText] = useState('[]'),
    [envText, setEnvText] = useState('{}'),
    [source, setSource] = useState<string | null>(null),
    [past, setPast] = useState(''),
    [collapsed, setCollapsed] = useState<string[]>([]),
    [clock, setClock] = useState(Date.now());
  useEffect(() => {
    const onChange = (change: Change) => setSnap((value) => applyChange(value, change));
    const unsub = window.bashboard?.subscribe(onChange);
    subscribers.add(onChange);
    void execute({ action: 'snapshot' });
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => {
      unsub?.();
      subscribers.delete(onChange);
      clearInterval(timer);
    };
  }, []);
  async function execute(r: Request) {
    setError('');
    const reply = await request(r);
    if (!reply.ok) {
      setError(reply.error);
      return;
    }
    if (reply.value && typeof reply.value === 'object' && 'scripts' in reply.value)
      setSnap((previous) => previous ?? (reply.value as Snapshot));
    return reply.value;
  }
  const scripts = snap?.scripts || [],
    current = scripts.find((s) => s.id === selected) || scripts[0];
  const visible = scripts.filter((s) =>
    `${s.name} ${s.path} ${s.category}`.toLowerCase().includes(filter.toLowerCase()),
  );
  const groups = [...new Set(visible.map((s) => s.category))];
  const selectedRun = current?.history.find((r) => r.id === past);
  const editing = useRef<Script | undefined>(undefined);
  const original = useRef<string | undefined>(undefined);
  const active = scripts.filter(isRunning).length;
  useEffect(() => {
    setSource(null);
    original.current = undefined;
    if (tab !== 'source' || !current) return;
    let dropped = false;
    request({ action: 'readSource', id: current.id }).then((reply) => {
      if (dropped) return;
      if (!reply.ok) setError(reply.error);
      else if (typeof reply.value === 'string') {
        original.current = reply.value;
        setSource(reply.value);
      }
    });
    return () => {
      dropped = true;
    };
  }, [current?.id, current?.path, tab]);
  const [pastLog, setPastLog] = useState<string | null>(null);
  useEffect(() => {
    setPastLog(null);
    if (!current || !selectedRun) return;
    let dropped = false;
    request({ action: 'runLog', id: current.id, runId: selectedRun.id }).then((reply) => {
      if (dropped) return;
      if (!reply.ok) setError(reply.error);
      else if (typeof reply.value === 'string') setPastLog(reply.value);
    });
    return () => {
      dropped = true;
    };
  }, [current?.id, selectedRun?.id]);
  function choose(s: ScriptView) {
    setSelected(s.id);
    setPast('');
    setSource(null);
    setTab('output');
  }
  function edit(s: Script = empty()) {
    editing.current = s.id ? definition(s) : undefined;
    setDraft(definition(s));
    setArgText(JSON.stringify(s.args));
    setEnvText(JSON.stringify(s.env, null, 2));
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    try {
      const args = JSON.parse(argText),
        env = JSON.parse(envText);
      if (
        !Array.isArray(args) ||
        args.some((a) => typeof a !== 'string') ||
        !env ||
        Array.isArray(env) ||
        typeof env !== 'object' ||
        Object.values(env).some((v) => typeof v !== 'string')
      )
        throw new Error(
          'Arguments must be a JSON string array; environment must be a string object.',
        );
      const result = await execute({
        action: 'save',
        script: { ...draft, args, env },
        previous: editing.current,
      });
      if (result) setDraft(null);
    } catch (e) {
      setError(String(e));
    }
  }
  const command = (
    action: 'run' | 'stop' | 'clear' | 'copy' | 'open' | 'delete',
    id = current?.id,
  ) => id && execute({ action, id });
  if (!snap)
    return (
      <main className="welcome connecting">
        <h1>Bashboard</h1>
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button onClick={() => execute({ action: 'snapshot' })}>Reconnect</button>
          </>
        ) : (
          <p>Connecting to local agent…</p>
        )}
      </main>
    );
  return (
    <main className="app">
      <aside>
        <header className="brand">
          <div className="logo">&gt;_</div>
          <div>
            <strong>Bashboard</strong>
            <small>Script manager</small>
          </div>
          <button title="Add script" className="primary icon" onClick={() => edit()}>
            +
          </button>
        </header>
        <div className="search">
          <input
            aria-label="Search scripts"
            placeholder="Find script…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <div className="tree">
          {groups.map((g) => (
            <section key={g}>
              {g && (
                <button
                  className="group"
                  onClick={() =>
                    setCollapsed((c) => (c.includes(g) ? c.filter((x) => x !== g) : [...c, g]))
                  }
                >
                  {collapsed.includes(g) ? '▸' : '▾'} {g}
                </button>
              )}
              {!collapsed.includes(g) &&
                visible
                  .filter((s) => s.category === g)
                  .map((s) => (
                    <div className={`script ${s.id === current?.id ? 'selected' : ''}`} key={s.id}>
                      <button className="script-label" onClick={() => choose(s)}>
                        <span className={`dot ${s.status}`} />
                        <span>
                          <b>{s.name}</b>
                          <small>
                            {isRunning(s) ? duration(clock - (s.startedAt || clock)) : s.path}
                          </small>
                        </span>
                      </button>
                      <button
                        className="icon"
                        title={isRunning(s) ? 'Stop' : 'Run'}
                        onClick={() => command(isRunning(s) ? 'stop' : 'run', s.id)}
                      >
                        {isRunning(s) ? '■' : '▶'}
                      </button>
                    </div>
                  ))}
            </section>
          ))}
          {!visible.length && (
            <p className="muted empty">
              {filter ? 'No matching scripts.' : 'Add your first script.'}
            </p>
          )}
        </div>
        <footer>
          <span className="dot running" /> {active} running <span className="spacer" />
          {active ? (
            <button onClick={() => execute({ action: 'stopAll' })}>Stop all</button>
          ) : (
            snap.platform
          )}
        </footer>
      </aside>
      <article>
        {error && (
          <div role="alert" className="error">
            {error}
            <button onClick={() => setError('')}>×</button>
          </div>
        )}
        {current ? (
          <>
            <header className="detail-head">
              <div>
                <div className="eyebrow">{current.category || 'SCRIPTS'}</div>
                <h1>{current.name}</h1>
                <p className="muted path">{current.path}</p>
              </div>
              <span className={`status ${current.status}`}>{current.status}</span>
            </header>
            <div className="controls">
              <button
                className="primary"
                onClick={() => command(isRunning(current) ? 'stop' : 'run')}
              >
                {isRunning(current) ? '■ Stop' : '▶ Run'}
              </button>
              <button disabled={isRunning(current)} onClick={() => edit(current)}>
                Edit
              </button>
              <button onClick={() => command('copy')}>Copy command</button>
              <button onClick={() => command('open')}>Open file</button>
              <button disabled={isRunning(current)} onClick={() => command('delete')}>
                Delete
              </button>
            </div>
            <nav>
              {['output', 'statistics', 'history', 'source'].map((t) => (
                <button
                  key={t}
                  className={tab === t ? 'active' : ''}
                  onClick={() => {
                    setTab(t);
                    setPast('');
                  }}
                >
                  {t[0].toUpperCase() + t.slice(1)}
                </button>
              ))}
            </nav>
            {tab === 'output' && (
              <>
                <div className="output-toolbar">
                  <span>
                    {current.pid
                      ? `PID ${current.pid} · ${duration(clock - (current.startedAt || clock))}`
                      : 'Latest output'}
                  </span>
                  <button onClick={() => command('clear')}>Clear</button>
                </div>
                <Console key={current.id} log={current.log} />
                <form
                  className="stdin"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await execute({ action: 'input', id: current.id, value: input });
                    setInput('');
                  }}
                >
                  <input
                    aria-label="Process input"
                    disabled={!isRunning(current)}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder="Send input to running process…"
                  />
                  <button disabled={!isRunning(current)} type="submit">
                    Send
                  </button>
                </form>
              </>
            )}
            {tab === 'statistics' && <Statistics script={current} />}
            {tab === 'history' && (
              <div className="scroll">
                <h2>Run history</h2>
                {current.history.map((r) => (
                  <button
                    key={r.id}
                    className={`history-row ${past === r.id ? 'chosen' : ''}`}
                    onClick={() => setPast(r.id)}
                  >
                    <span className={`dot ${r.status}`} />
                    <span>{new Date(r.startedAt).toLocaleString()}</span>
                    <strong>{duration(r.finishedAt - r.startedAt)}</strong>
                    <small>exit {r.exitCode ?? '—'}</small>
                  </button>
                ))}
                {!current.history.length && <p className="muted">No completed runs yet.</p>}
                {selectedRun && (
                  <div className="past-console">
                    <Console key={selectedRun.id} log={pastLog ?? 'Loading…'} />
                  </div>
                )}
              </div>
            )}
            {tab === 'source' && (
              <div className="source">
                <textarea
                  aria-label="Script source"
                  spellCheck={false}
                  value={source ?? ''}
                  onChange={(e) => setSource(e.target.value)}
                  readOnly={source === null || isRunning(current)}
                />
                <button
                  className="primary"
                  disabled={source === null || isRunning(current)}
                  onClick={async () => {
                    const previous = original.current;
                    if (
                      source !== null &&
                      (await execute({
                        action: 'writeSource',
                        id: current.id,
                        value: source,
                        previous,
                      })) &&
                      original.current === previous
                    )
                      original.current = source;
                  }}
                >
                  Save source
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="welcome">
            <div className="logo big">&gt;_</div>
            <h1>Your scripts, in one place.</h1>
            <p className="muted">Run commands and see output, execution history and statistics.</p>
            <button className="primary" onClick={() => edit()}>
              Add script
            </button>
          </div>
        )}
        <div className="config muted" title={snap?.configPath}>
          {snap?.configPath}
          {snap && !snap.waitingDetection ? ' · stdin detection unavailable on this OS' : ''}
        </div>
      </article>
      {draft && (
        <div className="overlay">
          <form className="dialog" onSubmit={save}>
            <header>
              <h2>{draft.id ? 'Edit script' : 'New script'}</h2>
              <button type="button" onClick={() => setDraft(null)}>
                ×
              </button>
            </header>
            {error && <div className="error">{error}</div>}
            <label>
              Name
              <input
                required
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              Script path
              <div className="field-row">
                <input
                  required
                  value={draft.path}
                  onChange={(e) => setDraft({ ...draft, path: e.target.value })}
                />
                <button
                  type="button"
                  onClick={async () => {
                    const v = await execute({ action: 'pickFile' });
                    if (typeof v === 'string') setDraft({ ...draft, path: v });
                  }}
                >
                  Browse
                </button>
              </div>
            </label>
            <label>
              Interpreter
              <input
                list="shells"
                value={draft.shell}
                onChange={(e) => setDraft({ ...draft, shell: e.target.value })}
              />
              <datalist id="shells">
                {[
                  'bash',
                  'sh',
                  'zsh',
                  'pwsh',
                  'powershell',
                  'cmd',
                  'python',
                  'python3',
                  'node',
                  'direct',
                ].map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>
            <label>
              Category
              <input
                value={draft.category}
                onChange={(e) => setDraft({ ...draft, category: e.target.value })}
              />
            </label>
            <label>
              Working directory
              <input
                value={draft.cwd}
                onChange={(e) => setDraft({ ...draft, cwd: e.target.value })}
              />
            </label>
            <label>
              Arguments (JSON array)
              <input value={argText} onChange={(e) => setArgText(e.target.value)} />
            </label>
            <label>
              Environment (JSON; do not enter secrets)
              <textarea rows={3} value={envText} onChange={(e) => setEnvText(e.target.value)} />
            </label>
            <div className="dialog-actions">
              <button type="button" onClick={() => setDraft(null)}>
                Cancel
              </button>
              <button className="primary" type="submit">
                Save script
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
function Statistics({ script }: { script: ScriptView }) {
  const s = stats(script.history);
  const runs = [...script.history].reverse().slice(-20);
  const max = Math.max(1, ...runs.map((r) => r.finishedAt - r.startedAt));
  return (
    <div className="scroll">
      <h2>Execution statistics</h2>
      <p className="muted">
        {script.name} · last {s.count} completed runs
      </p>
      <div className="metrics">
        {[
          ['Runs', s.count],
          ['Success', s.count ? `${Math.round(s.success * 100)}%` : '—'],
          ['Mean', s.count ? duration(s.average) : '—'],
          ['P95', s.count ? duration(s.p95) : '—'],
          ['Fastest', s.count ? duration(s.min) : '—'],
          ['Slowest', s.count ? duration(s.max) : '—'],
        ].map(([label, value]) => (
          <div className="metric" key={label}>
            <small>{label}</small>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <h2>Run duration</h2>
      {runs.length ? (
        <div className="chart">
          {runs.map((r) => (
            <div
              className="bar-slot"
              key={r.id}
              title={`${new Date(r.startedAt).toLocaleString()} · ${duration(r.finishedAt - r.startedAt)}`}
            >
              <div
                className={`bar ${r.status}`}
                style={{ height: `${Math.max(3, ((r.finishedAt - r.startedAt) / max) * 100)}%` }}
              />
            </div>
          ))}
        </div>
      ) : (
        <p className="muted">Run this script to collect statistics.</p>
      )}
      <h2>Last run</h2>
      {script.history[0] && (
        <p className="muted">
          Exit code {script.history[0].exitCode ?? '—'} ·{' '}
          {(script.history[0].outputBytes / 1024).toFixed(1)} KB output
        </p>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
