import React, { useEffect, useState } from 'react';
import { Glyph, useModal } from './Dialogs.tsx';
import { duration } from './Runs.tsx';
import type { Snapshot, ProcessInfo, ScriptView } from '../core/model.ts';
import type { T, Execute } from './i18n.ts';
import './processes.css';

export function Processes({
  snap,
  t,
  execute,
  close,
  clock,
  choose,
}: {
  snap: Snapshot;
  t: T;
  execute: Execute;
  close: () => void;
  clock: number;
  choose: (s: ScriptView) => Promise<boolean>;
}) {
  const ref = useModal();
  const [details, setDetails] = useState<ProcessInfo[]>([]);
  const [failed, setFailed] = useState(false);
  const active = snap.scripts.filter((s) => s.startedAt !== undefined);
  const ids = JSON.stringify(active.map((s) => s.runId ?? s.startedAt));
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const result = await execute({ action: 'processes' });
      if (closed) return;
      setFailed(!Array.isArray(result));
      setDetails(Array.isArray(result) ? result : []);
      timer = setTimeout(refresh, 2000);
    }
    if (active.length) void refresh();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [ids]);
  const labels = {
    alive: 'Alive',
    waiting: 'Waiting for input',
    exited: 'Root exited',
    stopping: 'Stopping',
    restarting: 'Restarting',
  } as const;
  return (
    <dialog
      className="dialog popover processes"
      ref={ref}
      aria-labelledby="process-title"
      onCancel={close}
    >
      <header>
        <h2 id="process-title">
          {t('Active processes')} · {active.length}
        </h2>
        <button className="bare" aria-label={t('Close')} onClick={close}>
          <Glyph name="close" />
        </button>
      </header>
      {!active.length ? (
        <p className="muted">{t('No active scripts.')}</p>
      ) : (
        <>
          {active.map((s) => {
            const info = details.find((p) => p.id === s.id && p.startedAt === s.startedAt);
            return (
              <section key={s.id}>
                <header>
                  <button
                    className="process-name"
                    onClick={async () => {
                      if (await choose(s)) close();
                    }}
                  >
                    {s.name}
                  </button>
                  <span className={'status ' + s.status}>
                    {info
                      ? t(labels[info.health])
                      : t(s.status === 'waiting' ? 'Waiting for input' : 'Running')}
                  </span>
                </header>
                <dl>
                  {[
                    ['PID', s.pid ?? '—'],
                    [t('Uptime'), duration(Math.max(0, clock - s.startedAt!))],
                    ['CPU', info?.cpuPercent === undefined ? '—' : info.cpuPercent + '%'],
                    ['RAM', info?.rssBytes ? (info.rssBytes / 1048576).toFixed(1) + ' MiB' : '—'],
                  ].map(([key, value]) => (
                    <div key={key}>
                      <dt>{key}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
                <p>
                  {t('Child PIDs')} · {info?.children.join(', ') || '—'}
                </p>
                <p>
                  {t('Listening ports')} ·{' '}
                  {info?.ports
                    .map((p) => p.protocol + ' ' + p.port + ' (PID ' + p.pid + ')')
                    .join(', ') || '—'}
                </p>
                {(failed || info?.partial) && (
                  <p className="muted">{t('Some process details are unavailable.')}</p>
                )}
                <div className="controls">
                  <button
                    className="restart"
                    title={
                      s.parameters?.length
                        ? t('Stop and run again to enter parameters.')
                        : undefined
                    }
                    disabled={
                      !!s.parameters?.length ||
                      !!s.workflowRunId ||
                      info?.health === 'restarting' ||
                      info?.health === 'stopping'
                    }
                    onClick={() => execute({ action: 'restart', id: s.id, startedAt: s.startedAt })}
                  >
                    {t('Restart')}
                  </button>
                  <button
                    className="delete-action"
                    onClick={() =>
                      s.workflowRunId
                        ? execute({ action: 'stopWorkflow', id: s.workflowRunId })
                        : execute({ action: 'stop', id: s.id, startedAt: s.startedAt })
                    }
                  >
                    {s.workflowRunId ? t('Stop workflow') : t('Stop tree')}
                  </button>
                </div>
              </section>
            );
          })}
          <p className="muted">
            {t(
              'CPU and memory refer to the main process. Health checks whether it is still running.',
            )}
          </p>
        </>
      )}
    </dialog>
  );
}
