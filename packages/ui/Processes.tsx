import React, { useEffect, useState } from 'react';
import { Glyph, useModal } from './Dialogs.tsx';
import { duration } from './Runs.tsx';
import type { Snapshot, ProcessInfo, ScriptView, ProcessMember } from '../core/model.ts';
import type { T, Execute } from './i18n.ts';
import './processes.css';

const memory = (size?: number) => (size ? (size / 1048576).toFixed(1) + ' MiB' : '—');
const portsFor = (info: ProcessInfo, pid: number) =>
  info.ports
    .filter((port) => port.pid === pid)
    .map((port) => port.protocol + ' ' + port.port)
    .join(', ');

function ProcessTree({ info, t }: { info: ProcessInfo; t: T }) {
  const children = new Map<number, ProcessMember[]>();
  const rows: { member: ProcessMember; depth: number }[] = [];
  for (const node of info.members) {
    if (node.parent === undefined) continue;
    const list = children.get(node.parent) ?? [];
    list.push(node);
    children.set(node.parent, list);
  }
  function visit(member: ProcessMember, depth: number) {
    rows.push({ member, depth });
    for (const child of children.get(member.pid) ?? []) visit(child, depth + 1);
  }
  if (!info.members.length) return null;
  visit(info.members[0], 0);
  return (
    <details className="process-tree">
      <summary>
        {t('Process tree')} · {rows.length}
      </summary>
      <div className="members">
        <table>
          <thead>
            <tr>
              <th>PID</th>
              <th>{t('CPU time')}</th>
              <th>RAM</th>
              <th>{t('Listening ports')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ member, depth }) => (
              <tr key={member.pid}>
                <th
                  scope="row"
                  style={{ paddingLeft: 8 + Math.min(5, depth) * 14 }}
                  title={member.parent ? t('Parent PID') + ' ' + member.parent : t('Main process')}
                >
                  {depth > 0 && <span className="branch" aria-hidden="true" />}
                  {member.pid}
                </th>
                <td>{member.cpuMs === undefined ? '—' : duration(member.cpuMs)}</td>
                <td>{memory(member.rssBytes)}</td>
                <td>{portsFor(info, member.pid) || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function PortStatus({
  script,
  info,
  t,
  failed,
}: {
  script: ScriptView;
  info?: ProcessInfo;
  t: T;
  failed: boolean;
}) {
  const check = script.portCheck;
  if (!check) return null;
  const result = info?.portCheck;
  const labels = {
    starting: 'Starting up',
    ready: check.protocol === 'TCP' ? 'Listening' : 'Bound',
    missing: 'Port missing',
    unknown: 'Check unavailable',
  } as const;
  return (
    <div className="port-status" data-state={result?.state}>
      <span>
        {check.protocol} {check.port}
      </span>
      <strong>
        {result ? t(labels[result.state]) : t(failed ? 'Check unavailable' : 'Checking…')}
      </strong>
      {result?.pid && <span>PID {result.pid}</span>}
    </div>
  );
}

export function Processes({
  snap,
  t,
  execute,
  close,
  clock,
  choose,
  restart,
}: {
  snap: Snapshot;
  t: T;
  execute: Execute;
  close: () => void;
  clock: number;
  choose: (s: ScriptView) => Promise<boolean>;
  restart: (s: ScriptView) => void;
}) {
  const ref = useModal();
  const [details, setDetails] = useState<ProcessInfo[]>([]);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const active = snap.scripts.filter((s) => s.startedAt !== undefined);
  const ids = JSON.stringify(active.map((s) => s.runId ?? s.startedAt));
  const findInfo = (s: ScriptView) => details.find((p) => p.id === s.id && p.runId === s.runId);
  const filter = query.trim().toLowerCase();
  const visible = filter
    ? active.filter((s) => {
        const info = findInfo(s);
        return [
          s.name,
          s.category,
          s.pid,
          s.portCheck?.port,
          ...(info?.children ?? []),
          ...(info?.ports.map((p) => p.port) ?? []),
        ].some((value) =>
          String(value ?? '')
            .toLowerCase()
            .includes(filter),
        );
      })
    : active;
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
          {(active.length > 1 || query) && (
            <input
              className="process-search"
              type="search"
              aria-label={t('Find by name, PID or port')}
              placeholder={t('Find by name, PID or port')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          {!visible.length && <p className="muted">{t('No matching processes.')}</p>}
          {visible.map((s) => {
            const info = findInfo(s);
            return (
              <section key={s.runId}>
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
                    ['RAM', memory(info?.rssBytes)],
                  ].map(([key, value]) => (
                    <div key={key}>
                      <dt>{key}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
                <PortStatus script={s} info={info} t={t} failed={failed} />
                {info && <ProcessTree info={info} t={t} />}
                {info && info.ports.length > 0 && (
                  <div className="port-chips" aria-label={t('Listening ports')}>
                    {info.ports.slice(0, 6).map((p) => (
                      <span key={p.protocol + '-' + p.port + '-' + p.pid} title={'PID ' + p.pid}>
                        {p.protocol} {p.port}
                      </span>
                    ))}
                    {info.ports.length > 6 && <span>+{info.ports.length - 6}</span>}
                  </div>
                )}
                {(failed || info?.partial) && (
                  <p className="muted">{t('Some process details are unavailable.')}</p>
                )}
                <div className="controls">
                  <button
                    className="restart"
                    disabled={
                      !s.runId ||
                      !!s.workflowRunId ||
                      info?.health === 'restarting' ||
                      info?.health === 'stopping'
                    }
                    onClick={() => restart(s)}
                  >
                    {t('Restart')}
                    {s.parameters?.length ? '…' : ''}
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
              'CPU and RAM show the main process. Expand the tree for CPU time, memory and ports by PID.',
            )}
          </p>
        </>
      )}
    </dialog>
  );
}
