import { matchesTarget } from './Automation.tsx';
import type { Destination } from './navigation.ts';
import { Logo, Glyph } from './Dialogs.tsx';
import { inScope } from './scope.ts';
import { DetachedRuns, FlowIcon, ScriptIcon } from './WorkflowList.tsx';
import { entries, rowFor, type Entry } from '../core/library.ts';
declare const __TEST_EDITION__: boolean;
import React, { useState, useRef, useEffect } from 'react';
import { type T, type Execute } from './i18n.ts';
import type { Snapshot, Row, ScriptView, Move } from '../core/model.ts';

interface Props {
  snap: Snapshot;
  current?: ScriptView;
  t: T;
  clock: number;
  execute: Execute;
  navigate: (target: Destination) => void;
  selectedFlow?: string;
  sidebar: boolean;
  scanning: boolean;
  stop: (id: string) => void;
}

const running = (s: ScriptView) => s.status === 'running' || s.status === 'waiting';
export function Library({
  snap,
  current,
  t,
  clock,
  execute,
  navigate,
  selectedFlow,
  sidebar,
  stop,
  scanning,
}: Props) {
  const [filter, setFilter] = useState(''),
    [mode, setMode] = useState<'All' | 'Favorites' | 'Recent'>('All');

  const pending = snap.workflowRuns.filter((r) => !r.finishedAt);
  const [picked, setPicked] = useState('');
  const projects = [
    ...new Set(snap.scripts.map((s) => s.project).filter((p): p is string => !!p)),
  ].sort();
  const scope = picked === 'global' || projects.includes(picked) ? picked : '';
  const query = filter.toLowerCase();
  const detached = snap.workflowRuns.filter(
    (r) =>
      mode !== 'Favorites' &&
      !scope &&
      !snap.workflows.some((w) => w.id === r.workflowId) &&
      r.name.toLowerCase().includes(query),
  );
  const latest = (id: string) => snap.workflowRuns.find((r) => r.workflowId === id);
  const recent = (s: Entry<ScriptView>) =>
    'steps' in s ? (latest(s.id)?.startedAt ?? 0) : (s.startedAt ?? s.history[0]?.startedAt ?? 0);
  const [adding, setAdding] = useState(false);
  const pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!adding) return;
    const dismiss = (e: PointerEvent) => {
      if (!pop.current?.contains(e.target as Node)) setAdding(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAdding(false);
    };
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', key);
    };
  }, [adding]);
  const [collapsed, setCollapsed] = useState<string[]>([]),
    [menu, setMenu] = useState('');
  const [rename, setRename] = useState(''),
    [newName, setNewName] = useState('');
  const drag = useRef<Row | null>(null);
  const [indicator, setIndicator] = useState('');
  const active = snap.scripts.filter(running).length;
  const visible = entries(snap.scripts, snap.workflows).filter(
    (s) =>
      inScope(s, scope, snap.scripts) &&
      (mode === 'All' || (mode === 'Favorites' ? s.favorite : recent(s))) &&
      [s.name, 'steps' in s ? t('Workflows') : s.path, s.category]
        .join(' ')
        .toLowerCase()
        .includes(query),
  );
  if (mode === 'Recent') visible.sort((a, b) => recent(b) - recent(a));
  const canDrag = mode === 'All' && !filter && !scope;
  function target(row: Row | undefined, key: string) {
    function position(e: React.DragEvent): Move['position'] {
      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = (e.clientY - rect.top) / rect.height;
      return !row ? 'after' : ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'on';
    }
    return {
      draggable: !!row && canDrag && !rename,
      'data-drop': indicator.startsWith(key + '|') ? indicator.slice(key.length + 1) : undefined,
      onDragStart: (e: React.DragEvent) => {
        if (!row) return;
        drag.current = row;
        e.dataTransfer.setData(
          'text/plain',
          'id' in row ? row.id : 'workflow' in row ? row.workflow : row.category,
        );
        e.dataTransfer.effectAllowed = 'move';
      },
      onDragOver: (e: React.DragEvent) => {
        if (!drag.current) return;
        e.preventDefault();
        e.stopPropagation();
        setIndicator(key + '|' + position(e));
      },
      onDragEnd: () => {
        drag.current = null;
        setIndicator('');
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const from = drag.current;
        drag.current = null;
        setIndicator('');
        if (from) void execute({ action: 'move', from, to: row, position: position(e) });
      },
    };
  }
  const list: React.ReactNode[] = [];
  let last = '';
  for (const s of visible) {
    const group = mode === 'Recent' ? '' : s.category;
    const hidden = collapsed.includes(group) && !filter;
    if (group && group !== last) {
      list.push(
        <div
          className="group-row"
          key={'g:' + group}
          {...target({ category: group }, 'g:' + group)}
        >
          {rename === group ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (
                  newName === group ||
                  (await execute({ action: 'rename', category: group, name: newName }))
                )
                  setRename('');
              }}
            >
              <input
                aria-label={t('Rename category')}
                value={newName}
                autoFocus
                onChange={(e) => setNewName(e.target.value)}
                onBlur={() => setRename('')}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setRename('');
                }}
              />
            </form>
          ) : (
            <button
              className="group"
              title={t('Rename category')}
              onDoubleClick={() => {
                setRename(group);
                setNewName(group);
              }}
              onClick={() =>
                setCollapsed((c) =>
                  c.includes(group) ? c.filter((x) => x !== group) : [...c, group],
                )
              }
            >
              {hidden ? '▸' : '▾'} {group}
            </button>
          )}
          {rename !== group && (
            <button
              className="category-actions"
              title={t('Category actions')}
              aria-label={t('Category actions') + ' · ' + group}
              onClick={() => navigate({ view: 'category', category: group, scope })}
            >
              ⋯
            </button>
          )}
        </div>,
      );
    }
    last = group;
    if (hidden) continue;
    const flow = 'steps' in s;
    const row = rowFor(s);
    const automatic = snap.rules?.find((r) => matchesTarget(r.target, row));
    const key = (flow ? 'w:' : 's:') + s.id;
    const lastRun = flow ? latest(s.id) : undefined;
    const active = flow ? !!lastRun && !lastRun.finishedAt : running(s);
    const gate = active && lastRun?.steps.some((n) => n.status === 'approval');
    const waiting =
      active &&
      lastRun?.steps.some(
        (n) =>
          n.runId && snap.scripts.some((scr) => scr.runId === n.runId && scr.status === 'waiting'),
      );
    const status = flow
      ? gate
        ? 'approval'
        : waiting
          ? 'waiting'
          : (lastRun?.status ?? 'idle')
      : s.status;
    const started = recent(s);
    const label =
      status === 'stopping'
        ? t('Stopping')
        : status === 'approval'
          ? t('Approval needed')
          : t(status);
    const details = [
      label,
      started ? new Date(started).toLocaleString() : '',
      flow
        ? t('Nodes') + ' ' + s.steps.length
        : Math.round((s.bytes ?? s.history[0]?.outputBytes ?? 0) / 1024) + ' ' + t('KB output'),
    ]
      .filter(Boolean)
      .join(' · ');
    const pick = () =>
      navigate(flow ? { view: 'workflow', flow: { plan: s.id } } : { view: 'output', id: s.id });
    list.push(
      <div key={key} className={group ? 'nested' : ''}>
        <div
          {...target(row, key)}
          className={
            'script ' +
            (flow ? 'flow-entry ' : '') +
            ((flow ? selectedFlow : !selectedFlow && current?.id) === s.id ? 'selected' : '')
          }
        >
          <button title={s.name + ' · ' + details} className="script-label" onClick={pick}>
            <span
              title={
                label +
                (automatic
                  ? ' · ' + t('Automatic run') + (automatic.paused ? ' · ' + t('Paused') : '')
                  : '')
              }
              data-auto={automatic ? (automatic.paused ? 'paused' : 'active') : undefined}
              aria-label={label}
              className={'entry-icon ' + (flow ? 'flow-icon ' : 'script-icon ') + status}
            >
              {flow ? <FlowIcon /> : <ScriptIcon />}
            </span>
            <span>
              <b>{s.name}</b>
              <small>
                {active
                  ? Math.max(0, Math.floor((clock - started) / 1000)) + ' s · ' + label
                  : flow
                    ? t('Nodes') + ' · ' + s.steps.length
                    : s.path || t('Stored in SQLite')}
              </small>
            </span>
          </button>
          <button
            title={s.favorite ? t('Remove from favorites') : t('Add to favorites')}
            className={'favorite ' + (s.favorite ? 'pinned' : '')}
            onClick={() =>
              execute({
                action: flow ? 'favoriteWorkflow' : 'favorite',
                id: s.id,
                value: !s.favorite,
              })
            }
          >
            {s.favorite ? '★' : '☆'}
          </button>
          <button
            className={'icon' + (flow ? ' flow-play' : '')}
            title={
              flow
                ? active
                  ? label
                  : t('Run workflow')
                : s.workflowRunId
                  ? t('Workflows')
                  : active
                    ? t('Stop')
                    : t('Run')
            }
            onClick={() => {
              if (flow) return navigate({ view: 'workflow', flow: { plan: s.id }, start: !active });
              if (s.workflowRunId) {
                const run = snap.workflowRuns.find((r) => r.id === s.workflowRunId);
                navigate({
                  view: 'workflow',
                  flow: {
                    plan: run?.workflowId,
                    run: s.workflowRunId,
                    node: run?.steps.findIndex((n) => n.runId && n.runId === s.runId),
                  },
                });
              } else if (active) stop(s.id);
              else navigate({ view: 'run', id: s.id });
            }}
          >
            {flow ? (gate ? '◷' : active ? '↗' : '▶') : s.workflowRunId ? '↗' : active ? '■' : '▶'}
          </button>
          <button
            className="more"
            aria-label={s.name + ' …'}
            onClick={() => setMenu(menu === key ? '' : key)}
          >
            ⋯
          </button>
        </div>
        {menu === key && (
          <div className="row-menu" onClick={() => setMenu('')}>
            {flow ? (
              <>
                <button onClick={pick}>{t('Graph')}</button>
                <button
                  className="as-template"
                  onClick={() =>
                    navigate({ view: 'workflow', flow: { create: true, template: s.id } })
                  }
                >
                  {t('Use as template')}
                </button>
              </>
            ) : (
              <>
                {!['task', 'make', 'npm', 'direct'].includes(s.shell) && (
                  <button
                    className="as-template"
                    onClick={() => navigate({ view: 'add', template: s.id })}
                  >
                    {t('Use as template')}
                  </button>
                )}
                <button onClick={() => navigate({ view: 'copy', id: s.id })}>
                  {t('Copy command')}
                </button>
                <button
                  disabled={active || !!s.workflowRunId}
                  onClick={() => navigate({ view: 'edit', id: s.id })}
                >
                  {t('Edit')}
                </button>
                <button
                  disabled={!!s.workflowRunId}
                  onClick={() => navigate({ view: 'delete', id: s.id })}
                >
                  {t('Delete')}
                </button>
              </>
            )}
            <button
              className="auto-item"
              onClick={() => navigate({ view: 'automation', target: row })}
            >
              {t('Automatic run')}
              {automatic?.paused ? ' · ' + t('Paused') : automatic ? ' ✓' : ''}
            </button>
            <button
              className="export-item"
              onClick={() => navigate({ view: 'transfer', target: row })}
            >
              {t('Export')}
            </button>
          </div>
        )}
      </div>,
    );
  }
  return (
    <aside>
      <header className="brand">
        {sidebar ? (
          <button
            className="dashboard-link"
            title={t('Open dashboard')}
            aria-label={t('Open dashboard')}
            onClick={() => navigate({ view: 'dashboard' })}
          >
            <Glyph name="dashboard" size={16} />
            <span>{t('Dashboard')}</span>
          </button>
        ) : (
          <>
            <Logo />
            <strong>
              Bashboard{__TEST_EDITION__ && <small className="test-label">TEST</small>}
            </strong>
          </>
        )}
        <span className="spacer" />
        <button
          className="icon scan"
          title={t('Discover scripts')}
          aria-label={t('Discover scripts')}
          disabled={scanning}
          onClick={() => navigate({ view: 'discover' })}
        >
          <Glyph name="folder" size={19} />
        </button>
        <button
          className="icon settings-button"
          title={t('Settings')}
          onClick={() => navigate({ view: 'settings' })}
        >
          <Glyph name="settings" size={21} />
        </button>
        <div ref={pop} className="library-add">
          <button
            className="primary icon add"
            title={t('Add or transfer')}
            aria-expanded={adding}
            onClick={() => setAdding(!adding)}
          >
            <Glyph name="plus" size={20} />
          </button>
          {adding && (
            <div className="add-menu" onClick={() => setAdding(false)}>
              <button
                className="new-script"
                onClick={() =>
                  navigate({
                    view: 'add',
                    project: scope && scope !== 'global' ? scope : undefined,
                  })
                }
              >
                <ScriptIcon />
                {t('Add script')}
              </button>
              <button
                className="wf-new"
                disabled={!snap.scripts.length}
                onClick={() => navigate({ view: 'workflow', flow: { create: true } })}
              >
                <FlowIcon />
                {t('New workflow')}
              </button>
              <button className="import-library" onClick={() => navigate({ view: 'transfer' })}>
                <Glyph name="import" size={16} />
                {t('Import from file')}
              </button>
              <button
                className="export-library"
                disabled={!snap.scripts.length && !snap.workflows.length}
                onClick={() => navigate({ view: 'transfer', target: 'library' })}
              >
                <Glyph name="export" size={16} />
                {t('Export library')}
              </button>
            </div>
          )}
        </div>
      </header>
      {scanning && <span className="muted">{t('Scanning…')}</span>}
      <div className="search">
        {projects.length > 0 && (
          <select
            className="project-filter"
            aria-label={t('Project')}
            value={scope}
            onChange={(e) => setPicked(e.target.value)}
            title={scope && scope !== 'global' ? scope : undefined}
          >
            <option value="">{t('All projects')}</option>
            <option value="global">{t('Global')}</option>
            {projects.map((p) => (
              <option key={p} value={p}>
                {p.split(/[\\/]/).filter(Boolean).at(-1) || p} · {p}
              </option>
            ))}
          </select>
        )}
        <input
          aria-label={t('Search scripts and workflows…')}
          placeholder={t('Search scripts and workflows…')}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <div className="modes">
        {(['All', 'Favorites', 'Recent'] as const).map((item) => (
          <button key={item} aria-pressed={mode === item} onClick={() => setMode(item)}>
            {t(item)}
          </button>
        ))}
      </div>
      <div className="tree">
        {list}
        <DetachedRuns {...{ detached, t, navigate, selectedFlow, filter }} />
        {!list.length && !detached.length && (
          <p className="muted empty">
            {snap.scripts.length ? t('No matching scripts.') : t('Add your first script.')}
          </p>
        )}
        {canDrag && (
          <div className="root-drop" {...target(undefined, 'root')}>
            {indicator && t('Move to root')}
          </div>
        )}
      </div>
      <footer>
        <button className="process-toggle" onClick={() => navigate({ view: 'processes' })}>
          <span className={'dot ' + (active ? 'running' : 'idle')} /> {t('Processes')} · {active}
        </button>
        <span className="spacer" />
        {active || pending.length ? (
          <button onClick={() => execute({ action: 'stopAll' })}>{t('Stop all')}</button>
        ) : document.body.dataset.remote ? (
          <span title={snap.configPath}>
            {document.body.dataset.remote} · {snap.platform}
          </span>
        ) : (
          snap.platform
        )}
      </footer>
    </aside>
  );
}
