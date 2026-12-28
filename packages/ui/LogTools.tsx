import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MAX_LOG, type Change, type ScriptView } from '../core/model.ts';
import { useModal, Glyph } from './Dialogs.tsx';
import { LogDiff } from './Editor.tsx';
import { plain, mergeOutput, parseLine, location, type Entry } from './logs.ts';
import type { Execute, T } from './i18n.ts';
import type { Appearance } from './theme.ts';
import './logs.css';

interface Props {
  scripts: ScriptView[];
  current: ScriptView;
  runId?: string;
  log: string;
  t: T;
  execute: Execute;
  appearance: Appearance;
  subscribe: (listener: (c: Change) => void) => () => void;
}
export function LogTools(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="find log-tools" onClick={() => setOpen(true)}>
        {props.t('Log tools')}
      </button>
      {open && <Viewer {...props} close={() => setOpen(false)} />}
    </>
  );
}
function Viewer({
  scripts,
  current,
  runId,
  log,
  appearance,
  t,
  execute,
  subscribe,
  close,
}: Props & { close: () => void }) {
  const ref = useModal();
  const [extra, setExtra] = useState<string[]>([]),
    [feed, setFeed] = useState<Entry[]>([]);
  const [level, setLevel] = useState('All'),
    [pretty, setPretty] = useState(true);
  const [page, setPage] = useState(0),
    [message, setMessage] = useState('');
  const [compare, setCompare] = useState(''),
    [base, setBase] = useState<string | null>(null);
  const [frozen, setFrozen] = useState('');
  const multi = extra.length > 0;
  const ids = [current.id, ...extra];
  const names = new Map(scripts.map((s) => [s.id, s.name]));
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (!multi) return;
    const initial = ids.map((id) => ({ id, text: scripts.find((s) => s.id === id)?.log ?? '' }));
    setFeed(
      initial.reduce<Entry[]>((entries, item) => mergeOutput(entries, item, false, MAX_LOG), []),
    );
    return subscribe((c) => {
      if (c.kind === 'output' && ids.includes(c.id))
        setFeed((old) => mergeOutput(old, { id: c.id, text: c.text }, c.reset, MAX_LOG));
    });
  }, [extra]);
  useEffect(() => {
    if (!compare) return;
    let active = true;
    void execute({ action: 'runLog', id: current.id, runId: compare }).then((value) => {
      if (!active) return;
      if (typeof value === 'string') setBase(plain(value));
      else {
        setMessage(t('Run not found'));
        setCompare('');
      }
    });
    return () => {
      active = false;
    };
  }, [compare]);
  const source = multi || compare ? '' : log;
  // Only materialize styled/pretty rows for the visible page.
  const groups = useMemo(
    () =>
      (multi ? feed : [{ id: current.id, text: source }]).map((entry) => {
        let lines = plain(entry.text).split('\n');
        if (level !== 'All')
          lines = lines.filter((line) => {
            const parsed = parseLine(line, false);
            return level === 'JSON' ? parsed.json : parsed.level === level;
          });
        return { id: entry.id, lines };
      }),
    [feed, source, multi, level, current.id],
  );
  const count = groups.reduce((n, g) => n + g.lines.length, 0);
  const maxPage = Math.max(0, Math.ceil(count / 300) - 1);
  const end = count - Math.min(maxPage, page) * 300;
  const rows = useMemo(() => {
    let offset = 0;
    return groups.flatMap(({ id, lines }) => {
      const start = Math.max(0, end - 300 - offset),
        stop = Math.max(0, end - offset);
      offset += lines.length;
      return lines.slice(start, stop).map((line) => ({ ...parseLine(line, pretty), id }));
    });
  }, [groups, end, pretty]);
  useEffect(() => {
    const box = scroll.current;
    if (box && follow.current) box.scrollTop = box.scrollHeight;
  }, [rows, page, compare]);
  async function save() {
    const text = groups
      .map(({ id, lines }) =>
        lines.map((line) => (multi ? '[' + names.get(id) + '] ' : '') + line).join('\n'),
      )
      .join('\n');
    const result = await execute({ action: 'exportLog', text });
    setMessage(
      result === true
        ? t('Log saved')
        : result === false
          ? ''
          : t('Could not save log. Choose a .log or .txt file.'),
    );
  }
  async function reveal(id: string, path: string, line: number) {
    const ok = await execute({ action: 'openLogPath', id, path, line });
    setMessage(ok ? '' : t('Could not open this local file.'));
  }
  return (
    <dialog
      ref={ref}
      className="dialog popover log-viewer"
      aria-labelledby="logs-title"
      onCancel={close}
    >
      <header>
        <h2 id="logs-title">
          {t('Log tools')} · {current.name}
        </h2>
        <button className="bare" onClick={close} aria-label={t('Close')}>
          <Glyph name="close" />
        </button>
      </header>
      {!runId && !compare && scripts.length > 1 && (
        <details className="combine">
          <summary>
            {t('Combine output')} · {ids.length}
          </summary>
          <div>
            {scripts.map((s) => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={ids.includes(s.id)}
                  disabled={s.id === current.id}
                  onChange={(e) => {
                    setPage(0);
                    setExtra(
                      e.target.checked ? [...extra, s.id] : extra.filter((id) => id !== s.id),
                    );
                  }}
                />
                {s.name}
              </label>
            ))}
          </div>
        </details>
      )}
      <div className="log-options">
        {!compare && (
          <>
            <select
              value={level}
              aria-label={t('Log level')}
              onChange={(e) => {
                setLevel(e.target.value);
                setPage(0);
              }}
            >
              {['All', 'INFO', 'WARN', 'ERROR', 'JSON'].map((k) => (
                <option key={k} value={k}>
                  {k === 'All' ? t('All') : k}
                </option>
              ))}
            </select>
            <label>
              <input
                type="checkbox"
                checked={pretty}
                onChange={(e) => setPretty(e.target.checked)}
              />
              {t('Format JSON')}
            </label>
            <button className="log-save" onClick={save}>
              {t('Export')}
            </button>
          </>
        )}
        {!multi && current.history.some((h) => h.id !== runId) && (
          <select
            className="log-compare"
            aria-label={t('Compare logs')}
            value={compare}
            onChange={(e) => {
              setMessage('');
              setFrozen(plain(log));
              setBase(null);
              setCompare(e.target.value);
            }}
          >
            <option value="">{t('Compare logs')}…</option>
            {current.history.map(
              (h, i) =>
                h.id !== runId && (
                  <option key={h.id} value={h.id}>
                    #{current.history.length - i} · {new Date(h.startedAt).toLocaleString()}
                  </option>
                ),
            )}
          </select>
        )}
      </div>
      {message && <span role="status">{message}</span>}
      {compare ? (
        <>
          <p className="muted">
            {t('Baseline')} →{' '}
            {runId
              ? new Date(current.history.find((h) => h.id === runId)!.startedAt).toLocaleString()
              : t('Latest output')}
          </p>
          {base === null ? (
            <p>{t('Loading…')}</p>
          ) : (
            <LogDiff before={base} after={frozen} appearance={appearance} />
          )}
        </>
      ) : (
        <>
          <div
            className="log-rows"
            ref={scroll}
            onScroll={(e) => {
              const box = e.currentTarget;
              follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 10;
            }}
          >
            {rows.map((r, i) => {
              const link = location(r.text);
              return (
                <div key={i} data-level={r.level}>
                  {multi && <span className="log-label">[{names.get(r.id)}] </span>}
                  {link ? (
                    <>
                      {r.text.slice(0, link.start)}
                      <button
                        className="log-path"
                        onClick={() => reveal(r.id, link.path, link.line)}
                      >
                        {r.text.slice(link.start, link.end)}
                      </button>
                      {r.text.slice(link.end)}
                    </>
                  ) : (
                    r.text
                  )}
                </div>
              );
            })}
          </div>
          <div className="log-options">
            <span className="muted">
              {count ? Math.max(1, end - 299) : 0}–{end} / {count}
            </span>
            <button
              disabled={page >= maxPage}
              onClick={() => {
                follow.current = true;
                setPage(page + 1);
              }}
            >
              {t('Older')}
            </button>
            <button
              disabled={!page}
              onClick={() => {
                follow.current = true;
                setPage(page - 1);
              }}
            >
              {t('Newer')}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
