import React, { useEffect, useRef, useState } from 'react';
import { Console } from './Console.tsx';
import { Glyph } from './Dialogs.tsx';
import { LogTools } from './LogTools.tsx';
import { Runs, duration } from './Runs.tsx';
import { NodeLog } from './NodeLog.tsx';
import { Editor } from './Editor.tsx';
import { describe, type Execute, type T } from './i18n.ts';
import type { Appearance } from './theme.ts';
import type { Snapshot, ScriptView, Change, Request, Reply } from '../core/model.ts';
import type { StepRun } from '../core/workflow.ts';

export interface ScriptContext {
  snap: Snapshot;
  t: T;
  clock: number;
  execute: Execute;
  appearance: Appearance;
  request: (r: Request) => Promise<Reply>;
  subscribe: (listener: (change: Change) => void) => () => void;
  setNotice: (text: string) => void;
  setError: (text: string) => void;
  setDirtyId: (id: string) => void;
  allowDiscard: () => Promise<boolean>;
  edit: (script: ScriptView) => void;
  command: (action: 'run' | 'stop' | 'clear' | 'copy' | 'open' | 'delete', id: string) => void;
}
export function ScriptPane({
  current,
  node,
  step,
  pinned,
  setPinned,
  snap,
  t,
  clock,
  execute,
  appearance,
  request,
  subscribe,
  setNotice,
  setError,
  setDirtyId,
  allowDiscard,
  edit,
  command: dispatch,
}: ScriptContext & {
  current: ScriptView;
  node?: number;
  step?: StepRun;
  pinned?: number;
  setPinned?: (value: number | undefined) => void;
}) {
  const [tab, setTab] = useState('Output'),
    [past, setPast] = useState(''),
    [source, setSource] = useState<string | null>(null);
  const { scripts, preferences: pref } = snap;
  const isRunning = (s: ScriptView) => s.status === 'running' || s.status === 'waiting';
  const command = (action: Parameters<typeof dispatch>[0]) => dispatch(action, current.id);
  const selectedRun = current?.history.find((r) => r.id === past);
  const previousAttempt =
    tab === 'Output' && step && pinned && pinned < step.attempts ? pinned : undefined;
  const shown = previousAttempt
    ? step?.intervals?.find((s) => s.kind === 'attempt' && s.attempt === previousAttempt)
    : undefined;
  const status = previousAttempt
    ? ((shown?.kind === 'attempt'
        ? shown.status
        : current.history.find((r) => r.id === step?.attemptIds?.[previousAttempt - 1])?.status) ??
      'failed')
    : (step?.status ?? current.status);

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

  useEffect(() => {
    setDirtyId(dirty ? current.id : '');
    return () => setDirtyId('');
  }, [dirty, current.id]);
  const last = current.history[0];
  const started = current.startedAt ?? last?.startedAt;
  const logTools = (log: string, runId?: string) => (
    <LogTools {...{ scripts, current, execute, t, appearance, subscribe, log, runId }} />
  );
  function output(
    log: string,
    live: ScriptView | undefined,
    tools?: React.ReactNode,
    runId?: string,
  ) {
    return (
      <Console
        key={runId ?? (live?.pty ? live.runId : current.id)}
        t={t}
        appearance={appearance}
        log={log}
        logOffset={live?.pty ? live.logOffset : undefined}
        tools={
          <>
            {tools}
            {logTools(log, runId)}
          </>
        }
        live={
          live?.runId && (live.pty || !live.destination)
            ? {
                runId: live.runId,
                send: (value) =>
                  live.pty
                    ? execute({ action: 'terminalInput', id: live.id, runId: live.runId!, value })
                    : execute({ action: 'input', id: live.id, runId: live.runId, value }),
                resize: live.pty
                  ? (cols, rows) =>
                      request({
                        action: 'terminalResize',
                        id: live.id,
                        runId: live.runId!,
                        cols,
                        rows,
                      })
                  : undefined,
              }
            : undefined
        }
      />
    );
  }
  return (
    <>
      <div className={node ? 'node-head' : 'script-head'}>
        <header className="detail-head">
          <div>
            {!node && <div className="eyebrow">{current.category || t('Scripts')}</div>}
            <h1 title={current.name}>
              {node && <span className="wf-index">#{node} · </span>}
              {current.name}
              {current.pty && (
                <small className="pty-tag" title={t('Interactive terminal')}>
                  PTY
                </small>
              )}
            </h1>
            <p className="muted path">
              {current.destination && (current.shell === 'ssh-sh' ? 'SSH · ' : 'Docker · ')}
              {current.destination && current.destination + ' · '}
              {current.path || t('Stored in SQLite')}
            </p>
            {(current.project || current.profile) && (
              <p className="muted path context-path" title={current.project}>
                {[
                  current.project?.split(/[\\/]/).filter(Boolean).at(-1),
                  current.profile &&
                    (snap.profiles?.find((p) => p.id === current.profile)?.name ??
                      t('Environment profile not found.')),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
          </div>
          <span className={'status ' + status}>
            {previousAttempt && t('Attempt') + ' ' + previousAttempt + ' · '}
            {t(
              status === 'running' && current.status === 'waiting'
                ? 'waiting'
                : status === 'approval'
                  ? 'Approval needed'
                  : status,
            )}
          </span>
        </header>
        <div className="controls">
          <button
            className="primary"
            disabled={!!node && !!current.workflowRunId}
            onClick={() =>
              current.workflowRunId
                ? execute({ action: 'stopWorkflow', id: current.workflowRunId })
                : command(isRunning(current) ? 'stop' : 'run')
            }
          >
            {node && current.workflowRunId
              ? '▶ ' + t('Run')
              : current.workflowRunId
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

      {tab === 'Output' &&
        (step && setPinned ? (
          <NodeLog
            {...{ step, script: current, t, output, pinned, setPinned, clock }}
            clear={() => command('clear')}
            readLog={async (id, runId) => {
              const reply = await request({ action: 'runLog', id, runId });
              if (reply.ok && typeof reply.value === 'string') return reply.value;
            }}
          />
        ) : (
          <>
            <div className="output-toolbar">
              <span>
                {started ? (
                  <>
                    {current.pid ? 'PID ' + current.pid + ' · ' : ''}
                    {t('Started')} {new Date(started).toLocaleTimeString()} ·{' '}
                    {duration(Math.max(0, (current.startedAt ? clock : last.finishedAt) - started))}{' '}
                    · {((current.bytes ?? last?.outputBytes ?? 0) / 1024).toFixed(1)}{' '}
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

            {output(current.log, isRunning(current) ? current : undefined)}
          </>
        ))}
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
                setDirtyId('');
                setNotice(t('Saved'));
              }
            }}
          >
            {t('Save source')}
          </button>
        </div>
      )}
    </>
  );
}
