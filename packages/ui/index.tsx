import { Logo, DeleteDialog, Glyph } from './Dialogs.tsx';
import { DiscoveryDialog } from './Discovery.tsx';
import type { Discovery } from '../core/model.ts';
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { Library } from './Library.tsx';
import { ScriptForm } from './ScriptForm.tsx';
import { Editor } from './Editor.tsx';
import { translate, describe, type T } from './i18n.ts';
import { applyChange, definition, stats } from '../core/model.ts';
import type {
  DeletePrompt,
  Change,
  Request,
  Reply,
  Snapshot,
  Script,
  ScriptView,
} from '../core/model.ts';
declare global {
  interface Window {
    bashboard?: {
      onDelete: (fn: (prompt: DeletePrompt) => void) => () => void;
      decide: (token: string, choice: boolean) => void;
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
    }, 60000);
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
function Console({
  log,
  t,
  echo,
  light,
}: {
  log: string;
  t: T;
  echo?: { value: string };
  light: boolean;
}) {
  const [finding, setFinding] = useState(false),
    input = useRef<HTMLInputElement>(null);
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
  useEffect(() => {
    const open = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'f' &&
        !document.querySelector('dialog[open]')
      ) {
        event.preventDefault();
        setFinding(true);
        requestAnimationFrame(() => {
          input.current?.focus();
          input.current?.select();
        });
      }
    };
    window.addEventListener('keydown', open);
    return () => window.removeEventListener('keydown', open);
  }, []);
  useEffect(() => {
    if (term.current)
      term.current.options.theme = light
        ? { background: '#f8fafc', foreground: '#19242c' }
        : { background: '#10141b', foreground: '#d9e2ef' };
  }, [light]);
  useEffect(() => {
    if (echo) term.current?.writeln('> ' + echo.value.replace(/[\x00-\x1f]/g, ''));
  }, [echo]);
  function find(back = false, incremental = false) {
    if (!query || !finding) {
      search.current?.clearDecorations();
      return;
    }
    const options = {
      regex,
      incremental,
      decorations: {
        matchBackground: '#735f12',
        matchOverviewRuler: '#e6c94b',
        activeMatchBackground: '#206d88',
        activeMatchColorOverviewRuler: '#3ebaf0',
      },
    };
    try {
      if (back) search.current?.findPrevious(query, options);
      else search.current?.findNext(query, options);
    } catch {
      search.current?.clearDecorations();
    }
  }
  useEffect(() => {
    find(false, true);
  }, [query, regex, finding]);
  return (
    <div className="console-wrap">
      <div className="log-search">
        {finding ? (
          <>
            <input
              ref={input}
              aria-label={t('Search log')}
              placeholder={t('Search log…')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setFinding(false);
                if (e.key === 'Enter') find(e.shiftKey);
              }}
            />
            <label>
              <input type="checkbox" checked={regex} onChange={(e) => setRegex(e.target.checked)} />
              {t('Regex')}
            </label>
            <button title={t('Previous match')} onClick={() => find(true)}>
              ↑
            </button>
            <button title={t('Next match')} onClick={() => find()}>
              ↓
            </button>
            <button title={t('Close')} onClick={() => setFinding(false)}>
              ×
            </button>
          </>
        ) : (
          <button
            className="find"
            onClick={() => {
              setFinding(true);
              requestAnimationFrame(() => input.current?.focus());
            }}
          >
            {t('Search log')} · Ctrl F
          </button>
        )}
      </div>
      <div className="console" ref={mount} />
    </div>
  );
}

function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null),
    [selected, setSelected] = useState(''),
    [tab, setTab] = useState('Output'),
    [input, setInput] = useState(''),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [draft, setDraft] = useState<Script | null>(null),
    [source, setSource] = useState<string | null>(null),
    [past, setPast] = useState(''),
    [clock, setClock] = useState(Date.now()),
    [showInput, setShowInput] = useState(false),
    [echo, setEcho] = useState<{ value: string } | undefined>(),
    [width, setWidth] = useState(300);
  const [deletion, setDeletion] = useState<DeletePrompt | null>(null);
  useEffect(() => {
    if (window.bashboard) return window.bashboard.onDelete(setDeletion);
    const receive = (e: MessageEvent) => {
      if (e.data?.deletion) setDeletion(e.data.deletion);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  function decide(choice: boolean) {
    if (!deletion) return;
    const token = deletion.token;
    if (window.bashboard) window.bashboard.decide(token, choice);
    else api?.postMessage({ decision: { token, choice } });
    setDeletion(null);
  }
  const pref = snap?.preferences ?? { theme: 'dark', language: 'en' };
  const t = translate(pref.language);
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [scanning, setScanning] = useState(false);
  async function discover() {
    if (scanning) return;
    setScanning(true);
    try {
      const result = await execute({ action: 'discover' });
      if (result) setDiscovery(result as Discovery);
    } finally {
      setScanning(false);
    }
  }
  const detect = () =>
    api
      ? document.body.classList.contains('vscode-light') ||
        document.body.classList.contains('vscode-high-contrast-light')
      : matchMedia('(prefers-color-scheme: light)').matches;
  const [systemLight, setSystemLight] = useState(detect);
  const light = pref.theme === 'light' || (pref.theme === 'system' && systemLight);
  useEffect(() => {
    document.documentElement.lang = pref.language;
    document.body.dataset.theme = light ? 'light' : 'dark';
    document.body.dataset.follow = String(pref.theme === 'system');
  }, [pref.language, pref.theme, light]);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: light)'),
      update = () => setSystemLight(detect());
    const observer = new MutationObserver(update);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    media.addEventListener('change', update);
    return () => {
      media.removeEventListener('change', update);
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(''), 2500);
    return () => clearTimeout(timeout);
  }, [notice]);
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
      setError(describe(reply.error, t));
      return;
    }
    if (reply.value && typeof reply.value === 'object' && 'scripts' in reply.value)
      setSnap((previous) => previous ?? (reply.value as Snapshot));
    return reply.value === undefined &&
      (r.action === 'open' || r.action === 'openDraft' || r.action === 'copy')
      ? true
      : reply.value;
  }
  const scripts = snap?.scripts || [],
    current = scripts.find((s) => s.id === selected) || scripts[0];
  useEffect(() => {
    setInput('');
    setEcho(undefined);
  }, [current?.id]);
  const selectedRun = current?.history.find((r) => r.id === past);

  const original = useRef<string | undefined>(undefined);

  useEffect(() => {
    setSource(null);
    original.current = undefined;
    if (tab !== 'Source' || !current) return;
    let dropped = false;
    request({ action: 'readSource', id: current.id }).then((reply) => {
      if (dropped) return;
      if (!reply.ok) setError(describe(reply.error, t));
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
      if (!reply.ok) setError(describe(reply.error, t));
      else if (typeof reply.value === 'string') setPastLog(reply.value);
    });
    return () => {
      dropped = true;
    };
  }, [current?.id, selectedRun?.id]);
  const dirty = tab === 'Source' && source !== null && source !== original.current;
  async function allowDiscard() {
    return !dirty || !!(await execute({ action: 'discard' }));
  }
  async function choose(s: ScriptView) {
    if (!(await allowDiscard())) return false;
    setSelected(s.id);
    setPast('');
    setSource(null);
    setTab('Output');
    setInput('');
    setEcho(undefined);
    return true;
  }
  async function edit(s?: ScriptView) {
    if (dirty) {
      if (!(await allowDiscard())) return;
      setTab('Output');
    }
    setError('');
    setDraft(s ? definition(s) : empty());
  }
  async function command(
    action: 'run' | 'stop' | 'clear' | 'copy' | 'open' | 'delete',
    id = current?.id,
  ) {
    if (!id) return;
    if (
      (action === 'delete' || action === 'open' || action === 'run') &&
      id === current?.id &&
      dirty
    ) {
      if (!(await allowDiscard())) return;
      setTab('Output');
    }
    const result = await execute({ action, id });
    if (action === 'delete') setDeletion(null);
    if (action === 'copy' && result) setNotice(t('Copied'));
    if (action === 'clear') setEcho(undefined);
  }
  if (!snap)
    return (
      <main className="welcome connecting">
        <h1>Bashboard</h1>
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button onClick={() => execute({ action: 'snapshot' })}>{t('Reconnect')}</button>
          </>
        ) : (
          <p>{t('Connecting to local agent…')}</p>
        )}
      </main>
    );
  const last = current?.history[0];
  const started = current?.startedAt ?? last?.startedAt;
  return (
    <main className="app" style={{ '--sidebar': width + 'px' } as React.CSSProperties}>
      <Library
        {...{ snap, current, t, clock, execute, edit, choose, command, discover, scanning }}
      />
      <div
        role="separator"
        aria-orientation="vertical"
        className="splitter"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            setWidth(Math.min(window.innerWidth - 380, Math.max(240, e.clientX)));
        }}
      />
      {deletion && <DeleteDialog key={deletion.token} prompt={deletion} t={t} decide={decide} />}
      {discovery && (
        <DiscoveryDialog
          report={discovery}
          t={t}
          execute={execute}
          error={error}
          close={(count) => {
            setDiscovery(null);
            setError('');
            if (typeof count === 'number') setNotice(t('Imported') + ' · ' + count);
          }}
        />
      )}
      <article>
        {error && !draft && (
          <div role="alert" className="error">
            {error}
            <button onClick={() => setError('')}>×</button>
          </div>
        )}
        {notice && (
          <div className="notice" role="status">
            {notice}
          </div>
        )}
        {current ? (
          <>
            <header className="detail-head">
              <div>
                <div className="eyebrow">{current.category || t('Scripts')}</div>
                <h1>{current.name}</h1>
                <p className="muted path">{current.path || t('Stored in SQLite')}</p>
              </div>
              <span className={'status ' + current.status}>{t(current.status)}</span>
            </header>
            <div className="controls">
              <button
                className="primary"
                onClick={() => command(isRunning(current) ? 'stop' : 'run')}
              >
                {isRunning(current) ? '■ ' + t('Stop') : '▶ ' + t('Run')}
              </button>
              <button disabled={isRunning(current)} onClick={() => edit(current)}>
                {t('Edit')}
              </button>
              <button onClick={() => command('copy')}>{t('Copy command')}</button>
              <button disabled={isRunning(current)} onClick={() => command('open')}>
                {t('Open file')}
              </button>
              <button className="delete-action" onClick={() => command('delete')}>
                <Glyph name="delete" size={16} />
                {t('Delete')}
              </button>
            </div>
            <nav>
              {(['Output', 'Statistics', 'History', 'Source'] as const).map((item) => (
                <button
                  key={item}
                  className={tab === item ? 'active' : ''}
                  onClick={async () => {
                    if (item !== tab && (await allowDiscard())) {
                      setTab(item);
                      setPast('');
                    }
                  }}
                >
                  {t(item)}
                  {item === 'Source' && dirty ? ' •' : ''}
                </button>
              ))}
            </nav>
            {tab === 'Output' && (
              <>
                <div className="output-toolbar">
                  <span>
                    {started ? (
                      <>
                        {current.pid ? 'PID ' + current.pid + ' · ' : ''}
                        {t('Started')} {new Date(started).toLocaleTimeString()} ·{' '}
                        {duration((current.startedAt ? clock : last.finishedAt) - started)} ·{' '}
                        {((current.bytes ?? last?.outputBytes ?? 0) / 1024).toFixed(1)}{' '}
                        {t('KB output')}{' '}
                        {!isRunning(current) && last
                          ? ' · ' + t('exit') + ' ' + (last.exitCode ?? '—')
                          : ''}
                      </>
                    ) : (
                      t('Latest output')
                    )}
                  </span>
                  <button onClick={() => command('clear')}>{t('Clear')}</button>
                </div>
                <Console key={current.id} t={t} light={light} log={current.log} echo={echo} />
                <form
                  className="stdin"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const value = input;
                    if (await execute({ action: 'input', id: current.id, value })) {
                      if (showInput) setEcho({ value });
                      setInput('');
                    }
                  }}
                >
                  <input
                    aria-label={t('Process input')}
                    disabled={!isRunning(current)}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder={t('Send input to running process…')}
                  />
                  <button
                    type="button"
                    className="echo"
                    aria-pressed={showInput}
                    title={t('Show input locally')}
                    onClick={() => setShowInput((v) => !v)}
                  >
                    {showInput ? '◉' : '○'}
                  </button>
                  <button disabled={!isRunning(current)} type="submit">
                    {t('Send')}
                  </button>
                </form>
              </>
            )}
            {tab === 'Statistics' && <Statistics t={t} script={current} />}
            {tab === 'History' && (
              <div className="scroll">
                <h2>{t('Run history')}</h2>
                {current.history.map((r) => (
                  <button
                    key={r.id}
                    className={'history-row ' + (past === r.id ? 'chosen' : '')}
                    onClick={() => setPast(r.id)}
                  >
                    <span className={'dot ' + r.status} />
                    <span>{new Date(r.startedAt).toLocaleString()}</span>
                    <strong>{duration(r.finishedAt - r.startedAt)}</strong>
                    <small>
                      {t('exit')} {r.exitCode ?? '—'}
                    </small>
                  </button>
                ))}
                {!current.history.length && <p className="muted">{t('No completed runs yet.')}</p>}
                {selectedRun && (
                  <div className="past-console">
                    <Console
                      key={selectedRun.id}
                      t={t}
                      light={light}
                      log={pastLog ?? t('Loading…')}
                    />
                  </div>
                )}
              </div>
            )}
            {tab === 'Source' && (
              <div className="source">
                <Editor
                  light={light}
                  shell={current.shell}
                  path={current.path}
                  value={source ?? ''}
                  onChange={setSource}
                  readOnly={source === null || isRunning(current)}
                />
                <button
                  className="primary"
                  disabled={!dirty || isRunning(current)}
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
                    ) {
                      original.current = source;
                      setNotice(t('Saved'));
                    }
                  }}
                >
                  {t('Save source')}
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="welcome">
            <Logo big />
            <h1>{t('Your scripts, in one place.')}</h1>
            <p className="muted">
              {t('Run commands and see output, execution history and statistics.')}
            </p>
            <button className="primary" onClick={() => edit()}>
              {t('Add script')}
            </button>
          </div>
        )}
        <div className="config muted" title={snap.configPath}>
          {snap.configPath}
          {!snap.waitingDetection ? ' · ' + t('Manual stdin') : ''}
        </div>
      </article>
      {draft && (
        <ScriptForm
          platform={snap.platform}
          initial={draft}
          {...{ t, light, execute, error }}
          close={(id) => {
            setDraft(null);
            setError('');
            if (id) {
              setSelected(id);
              setPast('');
              setSource(null);
              setTab('Output');
              setInput('');
              setEcho(undefined);
            }
          }}
        />
      )}
    </main>
  );
}
function Statistics({ script, t }: { script: ScriptView; t: T }) {
  const s = stats(script.history);
  const runs = [...script.history].reverse().slice(-20);
  const max = Math.max(1, ...runs.map((r) => r.finishedAt - r.startedAt));
  return (
    <div className="scroll">
      <h2>{t('Execution statistics')}</h2>
      <p className="muted">
        {script.name} · {t('Runs')} {s.count}
      </p>
      <div className="metrics">
        {[
          [t('Runs'), s.count],
          [t('Success'), s.count ? `${Math.round(s.success * 100)}%` : '—'],
          [t('Mean'), s.count ? duration(s.average) : '—'],
          ['P95', s.count ? duration(s.p95) : '—'],
          [t('Fastest'), s.count ? duration(s.min) : '—'],
          [t('Slowest'), s.count ? duration(s.max) : '—'],
        ].map(([label, value]) => (
          <div className="metric" key={label}>
            <small>{label}</small>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <h2>{t('Run duration')}</h2>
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
        <p className="muted">{t('Run this script to collect statistics.')}</p>
      )}
      <h2>{t('Last run')}</h2>
      {script.history[0] && (
        <p className="muted">
          {t('Exit code')} {script.history[0].exitCode ?? '—'} ·{' '}
          {(script.history[0].outputBytes / 1024).toFixed(1)} {t('KB output')}
        </p>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
