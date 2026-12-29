import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MAX_LOG, type Change, type ScriptView } from '../core/model.ts';
import { useModal, Glyph } from './Dialogs.tsx';
import { LogDiff } from './Editor.tsx';
import {
  plain,
  mergeOutput,
  parseLine,
  initialOutput,
  records,
  levels,
  sourceLabels,
  type LevelFilter,
  type Entry,
} from './logs.ts';
import type { Execute, T } from './i18n.ts';
import type { Appearance } from './theme.ts';
import { pageFor, pageRanges, pageSize } from './log-search.ts';
import { LogLine, useMatches } from './LogMatches.tsx';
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
  const [level, setLevel] = useState<LevelFilter>(),
    [pretty, setPretty] = useState(true);
  const [page, setPage] = useState(0),
    [message, setMessage] = useState('');
  const [compare, setCompare] = useState(''),
    [base, setBase] = useState<string | null>(null);
  const [frozen, setFrozen] = useState('');
  const [query, setQuery] = useState(''),
    [regex, setRegex] = useState(false),
    [sensitive, setSensitive] = useState(false);
  const [only, setOnly] = useState(false),
    [cursor, setCursor] = useState(0);
  const [held, setHeld] = useState<{ data: Entry[]; manual: boolean }>();
  const input = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const multi = extra.length > 0;
  const ids = [current.id, ...extra];
  const names = sourceLabels(scripts.filter((s) => ids.includes(s.id)));
  const single = useMemo(() => [{ id: current.id, text: log }], [current.id, log]);
  const live = multi ? feed : single;
  const source = held?.data ?? live;
  const lines = useMemo(() => records(source, level), [source, level]);
  const result = useMatches(lines, compare ? '' : query, regex, sensitive, pretty);
  const matches = typeof result === 'object' ? result : undefined;
  const problem = typeof result === 'string' ? result : undefined;
  const pending = !!query && !result;
  const hits = (matches?.hits.length ?? 0) / 3;
  const filtered = !!query && only;
  const count = filtered ? (matches?.rows.length ?? 0) : lines.length;
  const maxPage = Math.max(0, Math.ceil(count / pageSize) - 1);
  const end = count - Math.min(maxPage, page) * pageSize;
  const first = Math.max(0, end - pageSize);
  const active = cursor < hits ? cursor : 0;
  const rows = useMemo(() => {
    const ranges = matches ? pageRanges(matches, filtered, first, end, active) : undefined;
    return Array.from({ length: end - first }, (_, i) => {
      const index = i + first;
      const row = lines[filtered ? matches!.rows[index] : index];
      return { ...parseLine(row.text, pretty), id: row.id, ranges: ranges?.get(index) };
    });
  }, [lines, pretty, first, end, filtered, matches, active]);

  function resetView() {
    setMessage('');
    setPage(0);
    setCursor(0);
    follow.current = true;
  }
  function search(text: string) {
    resetView();
    if (!runId) {
      if (text && !held) setHeld({ data: live, manual: false });
      if (!text && !held?.manual) setHeld(undefined);
    }
    setQuery(text);
  }
  function changeSources(next: string[]) {
    const data = initialOutput(
      [current.id, ...next].map((id) => ({
        id,
        text: scripts.find((s) => s.id === id)?.log ?? '',
      })),
      MAX_LOG,
    );
    resetView();
    setExtra(next);
    setFeed(data);
    if (held) setHeld({ ...held, data: next.length ? data : single });
  }
  useEffect(() => {
    if (!multi) return;
    return subscribe((c) => {
      if (c.kind === 'output' && ids.includes(c.id))
        setFeed((old) => mergeOutput(old, { id: c.id, text: c.text }, c.reset, MAX_LOG));
    });
  }, [extra, current.id]);
  function jump(index: number) {
    if (!matches || !hits) return;
    const target = (index + hits) % hits;
    setCursor(target);
    setPage(pageFor(matches, target, filtered, lines.length));
    follow.current = false;
  }
  useEffect(() => {
    if (matches && hits) jump(0);
  }, [matches, filtered]);
  useEffect(() => {
    const box = scroll.current;
    if (!box) return;
    const mark = box.querySelector('.active-hit');
    if (mark) mark.scrollIntoView({ block: 'center', inline: 'nearest' });
    else if (follow.current) box.scrollTop = box.scrollHeight;
  }, [rows, page, compare]);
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
  async function save() {
    const visible = filtered && matches ? Array.from(matches.rows, (i) => lines[i]) : lines;
    const text = visible
      .map((row) => (multi ? '[' + (names.get(row.id) ?? row.id) + '] ' : '') + row.text)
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
  function refresh() {
    resetView();
    if (query) setHeld({ data: live, manual: held?.manual ?? false });
    else setHeld(held ? undefined : { data: live, manual: true });
  }
  const errors = {
    invalid: 'Invalid regular expression.',
    timeout: 'Search timed out. Try a simpler pattern.',
    unavailable: 'Search is unavailable.',
    broad: 'Too many matches. Narrow your search.',
  } as const;
  const liveAction = query ? t('Refresh results') : held ? t('Resume') : t('Pause');
  const compared = current.history.find((h) => h.id === runId);
  return (
    <dialog
      ref={ref}
      className="dialog popover log-viewer"
      aria-labelledby="logs-title"
      onCancel={close}
      onKeyDown={(e) => {
        if (compare) return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault();
          e.stopPropagation();
          input.current?.focus();
          input.current?.select();
        } else if (e.key === 'Escape' && query) {
          e.preventDefault();
          e.stopPropagation();
          search('');
          input.current?.focus();
        } else if (
          e.key === 'F3' ||
          (e.key === 'Enter' && e.target === input.current && !e.nativeEvent.isComposing)
        ) {
          e.preventDefault();
          jump(active + (e.shiftKey ? -1 : 1));
        }
      }}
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
                  onChange={(e) =>
                    changeSources(
                      e.target.checked ? [...extra, s.id] : extra.filter((id) => id !== s.id),
                    )
                  }
                />
                {s.name}
              </label>
            ))}
          </div>
        </details>
      )}
      {!compare && (
        <div className="log-query">
          <div className="log-query-field">
            <input
              ref={input}
              value={query}
              maxLength={512}
              spellCheck={false}
              autoComplete="off"
              className="log-pattern"
              aria-label={t('Search log')}
              placeholder={t('Search all lines…')}
              aria-invalid={!!problem}
              onChange={(e) => search(e.target.value)}
            />
            {query && (
              <button
                className="log-clear"
                aria-label={t('Clear search')}
                title={t('Clear search')}
                onClick={() => {
                  search('');
                  input.current?.focus();
                }}
              >
                <Glyph name="close" size={16} />
              </button>
            )}
            <button
              className="log-case"
              aria-label={t('Match case')}
              title={t('Match case')}
              aria-pressed={sensitive}
              onClick={() => {
                resetView();
                setSensitive(!sensitive);
              }}
            >
              Aa
            </button>
            <button
              className="log-regex"
              aria-label={t('Regex')}
              title={t('Regex')}
              aria-pressed={regex}
              onClick={() => {
                resetView();
                setRegex(!regex);
              }}
            >
              .*
            </button>
          </div>
          <div className="log-navigation">
            <span className="log-count" role="status">
              {!query
                ? ''
                : pending
                  ? '…'
                  : problem
                    ? ''
                    : hits
                      ? active + 1 + ' / ' + hits
                      : t('No matches')}
            </span>
            <button
              className="prev-hit"
              title={t('Previous match') + ' · Shift + Enter'}
              aria-label={t('Previous match')}
              disabled={!hits}
              onClick={() => jump(active - 1)}
            >
              <Glyph name="up" size={16} />
            </button>
            <button
              className="next-hit"
              title={t('Next match') + ' · Enter'}
              aria-label={t('Next match')}
              disabled={!hits}
              onClick={() => jump(active + 1)}
            >
              <Glyph name="down" size={16} />
            </button>
            <button
              className="log-only"
              disabled={!query}
              aria-pressed={only && !!query}
              onClick={() => {
                resetView();
                setOnly(!only);
              }}
            >
              {t('Matching lines')}
            </button>
          </div>
        </div>
      )}
      <div className="log-options">
        {!compare && (
          <>
            <select
              value={level ?? 'All'}
              aria-label={t('Log level')}
              className="log-level"
              onChange={(e) => {
                setLevel(levels.find((l) => l === e.target.value));
                resetView();
              }}
            >
              <option value="All">{t('All')}</option>
              {levels.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
            <label>
              <input
                type="checkbox"
                checked={pretty}
                onChange={(e) => {
                  setPretty(e.target.checked);
                  resetView();
                }}
              />
              {t('Format JSON')}
            </label>
            {!runId && (
              <button
                className="log-hold"
                disabled={!!query && held?.data === live}
                onClick={refresh}
                title={
                  query
                    ? t('Search uses a snapshot. Refresh to include new output.')
                    : t('Pause the view only. Scripts keep running.')
                }
              >
                {liveAction}
              </button>
            )}
            <button className="log-save" disabled={!count || !!problem || pending} onClick={save}>
              {filtered ? t('Export matches') : t('Export')}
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
              setFrozen(plain(source[0]?.text ?? ''));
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
      {problem && (
        <span className="log-problem" role="alert">
          {t(errors[problem])}
        </span>
      )}
      {message && <span role="status">{message}</span>}
      {compare ? (
        <>
          <p className="muted">
            {t('Baseline')} →{' '}
            {runId
              ? compared
                ? new Date(compared.startedAt).toLocaleString()
                : t('Run not found')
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
            {rows.map((r, i) => (
              <div key={i} data-level={r.level}>
                {multi && <span className="log-label">[{names.get(r.id) ?? r.id}] </span>}
                <LogLine
                  text={r.text}
                  ranges={r.ranges}
                  reveal={(path, line) => void reveal(r.id, path, line)}
                />
              </div>
            ))}
            {!count && !problem && !pending && (
              <div className="log-empty muted">{t('No lines to display.')}</div>
            )}
          </div>
          <div className="log-options log-pager">
            <span className="muted">
              {count ? first + 1 : 0}–{end} / {count}
            </span>
            {held && (
              <span className="muted log-pinned">
                {query ? t('Search snapshot') : t('Paused')}
                {live !== held.data ? ' · ' + t('New output') : ''}
              </span>
            )}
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
                setPage(Math.max(0, Math.min(page, maxPage) - 1));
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
