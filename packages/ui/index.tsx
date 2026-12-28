import { RunForm } from './Parameters.tsx';
import { Upgrade } from './Upgrade.tsx';
import { LogTools } from './LogTools.tsx';
import { Runs, duration } from './Runs.tsx';
import { Logo, DeleteDialog, Glyph } from './Dialogs.tsx';
import { DiscoveryDialog } from './Discovery.tsx';
import type { Discovery } from '../core/model.ts';
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Terminal } from '@xterm/xterm';
import { attachLine } from './terminal-input.ts';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { CategoryActions } from './CategoryActions.tsx';
import { Processes } from './Processes.tsx';
import { Workflows } from './Workflows.tsx';
import { Settings } from './Dialogs.tsx';
import { Library } from './Library.tsx';
import type { Destination, LibraryDialog, FlowSelection } from './navigation.ts';
import './sidebar.css';
import { ScriptForm } from './ScriptForm.tsx';
import { useAppearance, type Appearance } from './theme.ts';
import { Editor } from './Editor.tsx';
import { translate, describe, type T } from './i18n.ts';
import { applyChange, definition, updateTaskLog } from '../core/model.ts';
import type {
  AgentUpdate,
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
const sidebar = !!api && document.body.dataset.view === 'sidebar';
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
function subscribe(listener: (change: Change) => void) {
  if (window.bashboard) return window.bashboard.subscribe(listener);
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}
function Console({
  tools,
  log,
  t,
  live,
  appearance,
}: {
  log: string;
  tools: React.ReactNode;
  t: T;
  live?: { runId: string; send: (value: string) => Promise<unknown> };
  appearance: Appearance;
}) {
  const [finding, setFinding] = useState(false),
    input = useRef<HTMLInputElement>(null),
    line = useRef<HTMLInputElement>(null),
    [echo, setEcho] = useState(false);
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
      cursorInactiveStyle: 'none',
      fontFamily: 'Consolas, monospace',
      fontSize: 13,
      scrollback: 12000,
      theme: appearance.terminal,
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
    if (term.current) term.current.options.theme = appearance.terminal;
  }, [appearance]);
  useEffect(() => {
    const field = line.current;
    const terminal = term.current;
    if (!field || !terminal) return;
    const dispose = attachLine(terminal, field);
    const active = document.activeElement;
    if (
      !document.querySelector('dialog[open]') &&
      (!active || active === document.body || active.matches('button, .xterm-helper-textarea'))
    )
      field.focus({ preventScroll: true });
    return dispose;
  }, [live?.runId]);
  async function typeLine(event: React.KeyboardEvent<HTMLInputElement>) {
    if (!live || event.nativeEvent.isComposing) return;
    const field = event.currentTarget;
    if (event.ctrlKey && event.key.toLowerCase() === 'u') {
      event.preventDefault();
      field.value = '';
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (field.readOnly || event.repeat) return;
    const value = field.value;
    const terminal = term.current!;
    terminal.scrollToBottom();
    field.readOnly = true;
    try {
      // Only a deliberate Enter sends a line. Terminal escape replies never reach stdin.
      if ((await live.send(value)) && field === line.current) {
        field.value = '';
        if (echo) terminal.writeln(value.replace(/[\x00-\x1f\x7f-\x9f]/g, ''));
      }
    } finally {
      field.readOnly = false;
    }
  }
  function closeSearch() {
    setFinding(false);
    line.current?.focus({ preventScroll: true });
  }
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
        {!finding && live && (
          <label className="echo" title={t('Show input locally')}>
            <input
              type="checkbox"
              checked={echo}
              onChange={(e) => {
                setEcho(e.target.checked);
                line.current?.focus({ preventScroll: true });
              }}
            />
            {t('Local echo')}
          </label>
        )}
        {!finding && tools}
        {finding ? (
          <>
            <input
              ref={input}
              aria-label={t('Search log')}
              placeholder={t('Search log…')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') closeSearch();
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
            <button title={t('Close')} onClick={closeSearch}>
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
      <div
        className="console"
        onClick={(event) => {
          if (live && event.target !== line.current && !term.current?.hasSelection()) {
            term.current?.scrollToBottom();
            line.current?.focus({ preventScroll: true });
          }
        }}
      >
        <div className="terminal-surface">
          <div className="terminal-host" ref={mount} />
          {live && (
            <input
              key={live.runId}
              className="terminal-line"
              ref={line}
              aria-label={t('Process input')}
              placeholder={t('Type here · Enter to send')}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              onKeyDown={typeLine}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null),
    [selected, setSelected] = useState(''),
    [tab, setTab] = useState('Output'),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [draft, setDraft] = useState<Script | null>(null),
    [source, setSource] = useState<string | null>(null),
    [past, setPast] = useState(''),
    [clock, setClock] = useState(Date.now()),
    [width, setWidth] = useState(300);
  const [launch, setLaunch] = useState<{ script: Script; action: 'run' | 'copy' }>();
  const [update, setUpdate] = useState<AgentUpdate>();
  const [retrying, setRetrying] = useState(false);
  const [deletion, setDeletion] = useState<DeletePrompt | null>(null);
  const [external, setExternal] = useState(false);
  const [sideFlow, setSideFlow] = useState<string>();
  const [flow, setFlow] = useState<FlowSelection>();
  const [flowDirty, setFlowDirty] = useState(false);
  const [dialog, setDialog] = useState<LibraryDialog>();
  const [destination, setDestination] = useState<Destination>();
  useEffect(() => {
    if (window.bashboard) return window.bashboard.onDelete(setDeletion);
    const receive = (e: MessageEvent) => {
      if (sidebar && e.data?.selected) {
        setSideFlow(e.data.selected.workflow);
        setSelected(e.data.selected.script ?? '');
      }
      if (!sidebar && typeof e.data?.libraryVisible === 'boolean')
        setExternal(e.data.libraryVisible);
      if (e.data?.deletion) setDeletion(e.data.deletion);
      if (!sidebar && e.data?.destination) setDestination(e.data.destination);
    };
    window.addEventListener('message', receive);
    api?.postMessage({ ready: true });
    return () => window.removeEventListener('message', receive);
  }, []);
  function decide(choice: boolean) {
    if (!deletion) return;
    const token = deletion.token;
    if (window.bashboard) window.bashboard.decide(token, choice);
    else api?.postMessage({ decision: { token, choice } });
    setDeletion(null);
  }
  const pref = snap?.preferences ?? { theme: 'system', language: update?.language ?? 'en' };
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
  const appearance = useAppearance(snap?.preferences ?? update?.review?.themes);
  useEffect(() => {
    document.documentElement.lang = pref.language;
  }, [pref.language]);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(''), 2500);
    return () => clearTimeout(timeout);
  }, [notice]);
  useEffect(() => {
    const onChange = (change: Change) => {
      if (change.kind === 'disconnected') setUpdate(change.update);
      if (change.kind === 'output')
        setUpdate((previous) =>
          previous?.review
            ? { ...previous, review: updateTaskLog(previous.review, change) }
            : previous,
        );
      if (change.kind === 'snapshot') {
        setUpdate(undefined);
        setError('');
      }
      setSnap((value) => applyChange(value, change));
    };
    const unsub = subscribe(onChange);
    void execute({ action: 'snapshot' });
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => {
      unsub();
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
    if (!sidebar && snap)
      api?.postMessage({
        selected: flow ? { workflow: flow.plan ?? flow.run ?? '' } : { script: current?.id ?? '' },
      });
  }, [current?.id, flow, !!snap]);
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
    return !(dirty || flowDirty) || !!(await execute({ action: 'discard' }));
  }
  async function choose(s: ScriptView) {
    if (!(await allowDiscard())) return false;
    setFlow(undefined);
    setFlowDirty(false);
    setSelected(s.id);
    setPast('');
    setSource(null);
    setTab('Output');
    return true;
  }
  async function edit(s?: ScriptView) {
    if (dirty || flowDirty) {
      if (!(await allowDiscard())) return;
      setFlow(undefined);
      setFlowDirty(false);
      setTab('Output');
    }
    setError('');
    setDraft(s ? definition(s) : empty());
  }
  async function command(
    action: 'run' | 'stop' | 'clear' | 'copy' | 'open' | 'delete',
    id = current?.id,
    checkedDraft = false,
  ) {
    if (!id) return;
    if (
      (action === 'delete' || action === 'open' || action === 'run') &&
      !checkedDraft &&
      id === current?.id &&
      dirty
    ) {
      if (!(await allowDiscard())) return;
      setTab('Output');
    }
    const selectedScript = scripts.find((s) => s.id === id);
    if ((action === 'run' || action === 'copy') && selectedScript?.parameters?.length) {
      setError('');
      setLaunch({ script: definition(selectedScript), action });
      return;
    }
    if (action === 'run') {
      setTab('Output');
      setPast('');
    }
    const result = await execute({ action, id });
    if (action === 'delete') setDeletion(null);
    if (action === 'copy' && result) setNotice(t('Copied'));
  }
  async function navigate(target: Destination) {
    if (sidebar) {
      api?.postMessage({ destination: target });
      return;
    }
    if (target.view === 'workflow') {
      if (
        flowDirty &&
        flow?.plan === target.flow.plan &&
        !target.start &&
        !target.flow.run &&
        !target.flow.create
      )
        return;
      if (!(await allowDiscard())) return;
      setTab('Output');
      setSource(null);
      setPast('');
      setError('');
      setFlowDirty(false);
      const next = target.flow;
      const plan = snap?.workflows.find((w) => w.id === next.plan);
      const latest =
        plan &&
        snap?.workflowRuns.find(
          (r) =>
            r.workflowId === plan.id &&
            (!r.finishedAt || r.revision === undefined || r.revision === plan.revision),
        );
      setFlow({ ...next, run: next.run ?? latest?.id });
      if (target.start && plan && (!latest || latest.finishedAt)) {
        const run = await execute({ action: 'runWorkflow', id: plan.id, revision: plan.revision });
        if (typeof run === 'string')
          setFlow((prev) => (prev?.plan === plan.id ? { plan: plan.id, run } : prev));
      }
      return;
    }
    if ('id' in target) {
      const script = scripts.find((s) => s.id === target.id);
      if (!script) return setError(t('Script not found'));
      if (target.view === 'edit') return edit(script);
      if (target.view === 'output' || target.view === 'run') {
        if (
          !(await choose(script)) ||
          target.view === 'output' ||
          isRunning(script) ||
          script.workflowRunId
        )
          return;
      }
      return command(target.view, script.id, target.view === 'run');
    }
    switch (target.view) {
      case 'add':
        return edit();
      case 'discover':
        return discover();
      case 'dashboard':
        return;
      default:
        setDialog(target);
    }
  }
  useEffect(() => {
    if (!destination || !snap) return;
    setDestination(undefined);
    // Keep an open form or confirmation intact when the sidebar reveals its tab.
    if (!document.querySelector('dialog[open]')) void navigate(destination);
  }, [destination, snap]);
  async function reconnect() {
    setRetrying(true);
    if (!update?.review) setUpdate(undefined);
    try {
      await execute({ action: 'reconnect' });
    } finally {
      setRetrying(false);
    }
  }
  if (!snap && update?.review)
    return (
      <Upgrade
        review={update.review}
        t={t}
        retrying={retrying}
        reconnect={reconnect}
        stop={(token) => request({ action: 'stopForUpgrade', token })}
        output={(task) => (
          <Console
            key={task.id}
            t={t}
            tools={<strong>{task.name}</strong>}
            appearance={appearance}
            log={task.log}
          />
        )}
      />
    );
  if (!snap) {
    const message =
      update?.reason === 'busy'
        ? t(
            'Scripts or workflows are still active in the previous version. Wait for them to finish or stop them there, then reconnect.',
          )
        : update?.reason === 'waiting'
          ? t(
              'Close older Bashboard windows and extensions. The old Agent exits after five idle minutes. Bashboard will reconnect automatically.',
            )
          : update?.reason === 'newer'
            ? t('A newer Agent is running. Update Bashboard and reconnect.')
            : error;
    return (
      <main className="welcome connecting">
        <Logo big />
        <h1>
          {update?.reason === 'busy'
            ? t('Agent update paused')
            : update?.reason === 'waiting'
              ? t('Waiting for the previous Agent')
              : 'Bashboard'}
        </h1>
        {message ? (
          <>
            <p role={update?.reason === 'waiting' ? 'status' : 'alert'}>{message}</p>
            <button className="primary" disabled={retrying} onClick={reconnect}>
              {t('Reconnect')}
            </button>
          </>
        ) : (
          <p role="status">{t('Connecting to local agent…')}</p>
        )}
      </main>
    );
  }
  const close = () => setDialog(undefined);
  const last = current?.history[0];
  const started = current?.startedAt ?? last?.startedAt;
  return (
    <main
      className={external ? 'app external-library' : 'app'}
      style={{ '--sidebar': width + 'px' } as React.CSSProperties}
    >
      {!external && (
        <Library
          {...{
            snap,
            current: flow || sideFlow !== undefined ? undefined : current,
            selectedFlow: sidebar ? sideFlow : (flow?.plan ?? flow?.run),
            t,
            clock,
            execute,
            sidebar,
            navigate,
            stop: (id) => command('stop', id),
            scanning,
          }}
        />
      )}
      {dialog?.view === 'settings' && (
        <Settings prefs={snap.preferences} {...{ t, execute, close }} />
      )}
      {dialog?.view === 'category' && (
        <CategoryActions
          category={dialog.category}
          scripts={snap.scripts.filter((s) => s.category === dialog.category)}
          {...{ execute, t, error, close }}
          dirty={dirty || flowDirty}
        />
      )}
      {dialog?.view === 'processes' && (
        <Processes {...{ snap, t, execute, clock, choose, close }} />
      )}
      {!external && !sidebar && (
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
      )}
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
      {sidebar ? (
        error && (
          <div className="error" role="alert">
            {error}
            <button onClick={() => setError('')}>×</button>
          </div>
        )
      ) : (
        <article className={flow ? 'flow-page' : undefined}>
          {error && !draft && !launch && (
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
          {flow ? (
            <Workflows
              key={JSON.stringify(flow)}
              {...{ flow, snap, t, execute, clock }}
              setDirty={setFlowDirty}
              select={(next) => {
                setFlow(next);
                setFlowDirty(false);
                setError('');
              }}
              readLog={async (id, runId) => {
                const reply = await request({ action: 'runLog', id, runId });
                if (reply.ok && typeof reply.value === 'string') return reply.value;
              }}
              output={(log, script, tools) => (
                <Console
                  t={t}
                  appearance={appearance}
                  tools={tools}
                  log={log}
                  live={
                    script?.runId
                      ? {
                          runId: script.runId,
                          send: (value) =>
                            execute({ action: 'input', id: script.id, runId: script.runId, value }),
                        }
                      : undefined
                  }
                />
              )}
            />
          ) : current ? (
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
                  onClick={() =>
                    current.workflowRunId
                      ? execute({ action: 'stopWorkflow', id: current.workflowRunId })
                      : command(isRunning(current) ? 'stop' : 'run')
                  }
                >
                  {current.workflowRunId
                    ? '■ ' + t('Stop workflow')
                    : isRunning(current)
                      ? '■ ' + t('Stop')
                      : '▶ ' + t('Run')}
                </button>
                <button
                  disabled={isRunning(current) || !!current.workflowRunId}
                  onClick={() => edit(current)}
                >
                  {t('Edit')}
                </button>
                <button onClick={() => command('copy')}>{t('Copy command')}</button>
                <button
                  disabled={isRunning(current) || !!current.workflowRunId}
                  onClick={() => command('open')}
                >
                  {t('Open file')}
                </button>
                <button
                  className="delete-action"
                  disabled={!!current.workflowRunId}
                  onClick={() => command('delete')}
                >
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
                  <Console
                    key={current.id}
                    tools={
                      <LogTools
                        {...{ scripts, current, execute, t, appearance, subscribe }}
                        log={current.log}
                      />
                    }
                    t={t}
                    appearance={appearance}
                    log={current.log}
                    live={
                      isRunning(current) && current.runId
                        ? {
                            runId: current.runId,
                            send: (value) =>
                              execute({
                                action: 'input',
                                id: current.id,
                                runId: current.runId,
                                value,
                              }),
                          }
                        : undefined
                    }
                  />
                </>
              )}
              {(tab === 'Statistics' || tab === 'History') && (
                <Runs
                  key={current.id}
                  t={t}
                  history={current.history}
                  language={pref.language}
                  showHistory={tab === 'History'}
                  selected={past}
                  select={setPast}
                  open={(id) => {
                    setPast(id);
                    setTab('History');
                  }}
                  log={
                    selectedRun && (
                      <Console
                        key={selectedRun.id}
                        tools={
                          pastLog !== null && (
                            <LogTools
                              {...{ scripts, current, execute, t, appearance, subscribe }}
                              runId={selectedRun.id}
                              log={pastLog}
                            />
                          )
                        }
                        t={t}
                        appearance={appearance}
                        log={pastLog ?? t('Loading…')}
                      />
                    )
                  }
                />
              )}
              {tab === 'Source' && (
                <div className="source">
                  <Editor
                    appearance={appearance}
                    shell={current.shell}
                    path={current.path}
                    value={source ?? ''}
                    onChange={setSource}
                    readOnly={source === null || isRunning(current) || !!current.workflowRunId}
                  />
                  <button
                    className="primary"
                    disabled={!dirty || isRunning(current) || !!current.workflowRunId}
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
          {!flow && (
            <div className="config muted" title={snap.configPath}>
              {snap.configPath}
              {!snap.waitingDetection ? ' · ' + t('Manual stdin') : ''}
            </div>
          )}
        </article>
      )}
      {launch && (
        <RunForm
          {...launch}
          {...{ t, execute, error }}
          close={(done) => {
            if (done && launch.action === 'copy') setNotice(t('Copied'));
            if (done && launch.action === 'run') {
              setTab('Output');
              setPast('');
            }
            setLaunch(undefined);
            setError('');
          }}
        />
      )}
      {draft && (
        <ScriptForm
          platform={snap.platform}
          initial={draft}
          {...{ t, appearance, execute, error }}
          close={(id) => {
            setDraft(null);
            setError('');
            if (id) {
              setFlow(undefined);
              setFlowDirty(false);
              setSelected(id);
              setPast('');
              setSource(null);
              setTab('Output');
            }
          }}
        />
      )}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
