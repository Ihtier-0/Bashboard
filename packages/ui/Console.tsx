import React, { useEffect, useRef, useState } from 'react';
import type { Appearance } from './theme.ts';
import type { T } from './i18n.ts';
import { Terminal } from '@xterm/xterm';
import { attachLine } from './terminal-input.ts';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';

export function Console({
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
