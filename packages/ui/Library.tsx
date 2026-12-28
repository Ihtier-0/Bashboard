import type { Destination, LibraryDialog } from './navigation.ts';
import { CategoryActions } from './CategoryActions.tsx';
import { Workflows } from './Workflows.tsx';
import { Processes } from './Processes.tsx';
import { Logo, Glyph, Settings } from './Dialogs.tsx';
declare const __TEST_EDITION__: boolean;
import React, { useState, useRef } from 'react';
import { type T, type Execute } from './i18n.ts';
import type { Snapshot, Row, ScriptView, Move } from '../core/model.ts';

interface Props {
  snap: Snapshot;
  current?: ScriptView;
  t: T;
  clock: number;
  execute: Execute;
  navigate: (target: Destination) => void;
  dialog?: LibraryDialog;
  close: () => void;
  sidebar: boolean;
  choose: (s: ScriptView) => Promise<boolean>;

  scanning: boolean;
  error: string;
  dirty: boolean;
  stop: (id: string) => void;
}
const recent = (s: ScriptView) => s.startedAt ?? s.history[0]?.startedAt ?? 0;
const running = (s: ScriptView) => s.status === 'running' || s.status === 'waiting';
export function Library({
  snap,
  current,
  t,
  clock,
  execute,
  navigate,
  dialog,
  close,
  sidebar,
  choose,
  stop,
  scanning,
  error,
  dirty,
}: Props) {
  const [filter, setFilter] = useState(''),
    [mode, setMode] = useState<'All' | 'Favorites' | 'Recent'>('All');

  const pending = snap.workflowRuns.filter((r) => !r.finishedAt);
  const approval = pending.some((r) => r.steps.some((s) => s.status === 'approval'));
  const [collapsed, setCollapsed] = useState<string[]>([]),
    [menu, setMenu] = useState('');
  const [rename, setRename] = useState(''),
    [newName, setNewName] = useState('');
  const drag = useRef<Row | null>(null);
  const [indicator, setIndicator] = useState('');
  const active = snap.scripts.filter(running).length;
  let visible = snap.scripts.filter(
    (s) =>
      (mode === 'All' || (mode === 'Favorites' ? s.favorite : recent(s))) &&
      [s.name, s.path, s.category].join(' ').toLowerCase().includes(filter.toLowerCase()),
  );
  if (mode === 'Recent') visible.sort((a, b) => recent(b) - recent(a));
  const canDrag = mode === 'All' && !filter;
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
        e.dataTransfer.setData('text/plain', 'id' in row ? row.id : row.category);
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
              onClick={() => navigate({ view: 'category', category: group })}
            >
              ⋯
            </button>
          )}
        </div>,
      );
    }
    last = group;
    if (hidden) continue;
    const active = running(s);
    const started = recent(s);
    const details = [
      t(s.status),
      started ? new Date(started).toLocaleString() : '',
      Math.round((s.bytes ?? s.history[0]?.outputBytes ?? 0) / 1024) + ' ' + t('KB output'),
    ]
      .filter(Boolean)
      .join(' · ');
    list.push(
      <div key={'s:' + s.id} className={group ? 'nested' : ''}>
        <div
          {...target({ id: s.id }, 's:' + s.id)}
          className={'script ' + (current?.id === s.id ? 'selected' : '')}
        >
          <button
            title={s.name + ' · ' + details}
            className="script-label"
            onClick={() => navigate({ view: 'output', id: s.id })}
          >
            <span className={'dot ' + s.status} />
            <span>
              <b>{s.name}</b>
              <small>
                {active
                  ? Math.floor((clock - started) / 1000) + ' s · ' + t(s.status)
                  : s.path || t('Stored in SQLite')}
              </small>
            </span>
          </button>
          <button
            title={s.favorite ? t('Remove from favorites') : t('Add to favorites')}
            className={'favorite ' + (s.favorite ? 'pinned' : '')}
            onClick={() => execute({ action: 'favorite', id: s.id, value: !s.favorite })}
          >
            {s.favorite ? '★' : '☆'}
          </button>
          <button
            className="icon"
            title={s.workflowRunId ? t('Workflows') : active ? t('Stop') : t('Run')}
            onClick={() => {
              if (s.workflowRunId) navigate({ view: 'workflows' });
              else if (active) stop(s.id);
              else navigate({ view: 'run', id: s.id });
            }}
          >
            {s.workflowRunId ? '↗' : active ? '■' : '▶'}
          </button>
          <button
            className="more"
            aria-label={s.name + ' …'}
            onClick={() => setMenu(menu === s.id ? '' : s.id)}
          >
            ⋯
          </button>
        </div>
        {menu === s.id && (
          <div className="row-menu" onClick={() => setMenu('')}>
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
        <button
          title={t('Add script')}
          className="primary icon add"
          onClick={() => navigate({ view: 'add' })}
        >
          <Glyph name="plus" size={20} />
        </button>
      </header>
      {scanning && <span className="muted">{t('Scanning…')}</span>}
      {dialog?.view === 'settings' && (
        <Settings prefs={snap.preferences} t={t} execute={execute} close={close} />
      )}
      <div className="search">
        <input
          aria-label={t('Search scripts')}
          placeholder={t('Find script…')}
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
        {!list.length && (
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
      <button
        className={'workflow-toggle' + (approval ? ' approval' : '')}
        onClick={() => navigate({ view: 'workflows' })}
      >
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="6" height="6" rx="1.6" />
          <rect x="15" y="15" width="6" height="6" rx="1.6" />
          <path d="M6 9v5a4 4 0 0 0 4 4h5M9 6h5a4 4 0 0 1 4 4v5" />
        </svg>
        {t('Workflows')}
        <span className="spacer" />
        {approval
          ? t('Approval needed')
          : pending.length
            ? t('Running') + ' · ' + pending.length
            : snap.workflows.length || <span aria-hidden="true">›</span>}
      </button>
      {dialog?.view === 'category' && (
        <CategoryActions
          category={dialog.category}
          {...{ execute, t, dirty, error }}
          scripts={snap.scripts.filter((s) => s.category === dialog.category)}
          close={close}
        />
      )}
      {dialog?.view === 'workflows' && (
        <Workflows {...{ snap, t, execute, choose, error, dirty }} close={close} />
      )}
      {dialog?.view === 'processes' && (
        <Processes {...{ snap, t, execute, clock, choose }} close={close} />
      )}
      <footer>
        <button className="process-toggle" onClick={() => navigate({ view: 'processes' })}>
          <span className={'dot ' + (active ? 'running' : 'idle')} /> {t('Processes')} · {active}
        </button>
        <span className="spacer" />
        {active || pending.length ? (
          <button onClick={() => execute({ action: 'stopAll' })}>{t('Stop all')}</button>
        ) : (
          snap.platform
        )}
      </footer>
    </aside>
  );
}
