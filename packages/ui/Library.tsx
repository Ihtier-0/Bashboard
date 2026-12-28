import React, { useState, useRef } from 'react';
import { type T, type Execute } from './i18n.ts';
import type { Snapshot, Row, ScriptView, Move } from '../core/model.ts';

interface Props {
  snap: Snapshot;
  current?: ScriptView;
  t: T;
  clock: number;
  execute: Execute;
  edit: (s?: ScriptView) => void;
  choose: (s: ScriptView) => Promise<boolean>;
  discover: () => void;
  scanning: boolean;
  command: (action: 'run' | 'stop' | 'copy' | 'delete', id: string) => void;
}
const recent = (s: ScriptView) => s.startedAt ?? s.history[0]?.startedAt ?? 0;
const running = (s: ScriptView) => s.status === 'running' || s.status === 'waiting';
export function Library({
  snap,
  current,
  t,
  clock,
  execute,
  edit,
  choose,
  command,
  discover,
  scanning,
}: Props) {
  const [filter, setFilter] = useState(''),
    [mode, setMode] = useState<'All' | 'Favorites' | 'Recent'>('All');
  const [settings, setSettings] = useState(false),
    [collapsed, setCollapsed] = useState<string[]>([]),
    [menu, setMenu] = useState('');
  const [rename, setRename] = useState(''),
    [newName, setNewName] = useState('');
  const drag = useRef<Row | null>(null);
  const [indicator, setIndicator] = useState('');
  const active = snap.scripts.filter(running).length;
  const { theme, language } = snap.preferences;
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
          <button title={details} className="script-label" onClick={() => void choose(s)}>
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
            title={active ? t('Stop') : t('Run')}
            onClick={async () => {
              if (active) command('stop', s.id);
              else if (await choose(s)) command('run', s.id);
            }}
          >
            {active ? '■' : '▶'}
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
            <button onClick={() => command('copy', s.id)}>{t('Copy command')}</button>
            <button disabled={active} onClick={() => edit(s)}>
              {t('Edit')}
            </button>
            <button disabled={active} onClick={() => command('delete', s.id)}>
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
        <div className="logo">&gt;_</div>
        <strong>Bashboard</strong>
        <span className="spacer" />
        <button
          className="icon scan"
          title={t('Discover scripts')}
          aria-label={t('Discover scripts')}
          disabled={scanning}
          onClick={discover}
        >
          <svg
            viewBox="0 0 24 24"
            width="17"
            height="17"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 19H3V5h6l2 2h10v4" />
            <circle cx="15" cy="16" r="4" />
            <path d="m18 19 3 3" />
          </svg>
        </button>
        <button
          className="icon settings-button"
          title={t('Settings')}
          onClick={() => setSettings((v) => !v)}
        >
          ⚙
        </button>
        <button title={t('Add script')} className="primary icon add" onClick={() => edit()}>
          +
        </button>
      </header>
      {scanning && <span className="muted">{t('Scanning…')}</span>}
      {settings && (
        <section className="settings">
          <label>
            {t('Language')}
            <select
              value={language}
              onChange={(e) =>
                execute({
                  action: 'preferences',
                  change: { language: e.target.value as typeof language },
                })
              }
            >
              <option value="en">English</option>
              <option value="ru">Русский</option>
            </select>
          </label>
          <label>
            {t('Theme')}
            <select
              value={theme}
              onChange={(e) =>
                execute({
                  action: 'preferences',
                  change: { theme: e.target.value as typeof theme },
                })
              }
            >
              <option value="system">{t('System')}</option>
              <option value="light">{t('Light')}</option>
              <option value="dark">{t('Dark')}</option>
            </select>
          </label>
        </section>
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
      <footer>
        <span className="dot running" /> {t('Running')} · {active}
        <span className="spacer" />
        {active ? (
          <button onClick={() => execute({ action: 'stopAll' })}>{t('Stop all')}</button>
        ) : (
          snap.platform
        )}
      </footer>
    </aside>
  );
}
