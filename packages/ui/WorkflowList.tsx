import React, { useState } from 'react';
import { Glyph } from './Dialogs.tsx';
import type { Snapshot } from '../core/model.ts';
import type { Workflow } from '../core/workflow.ts';
import type { Destination } from './navigation.ts';
import type { T } from './i18n.ts';

export function FlowIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <rect x="2" y="9" width="6" height="6" rx="1.5" />
      <rect x="16" y="2" width="6" height="6" rx="1.5" />
      <rect x="16" y="16" width="6" height="6" rx="1.5" />
      <path d="M8 12h1q3 0 3-3V8q0-3 3-3h1M9 12q3 0 3 3v1q0 3 3 3h1" />
    </svg>
  );
}

export function WorkflowList({
  snap,
  flows,
  detached,
  selectedFlow,
  filter,
  t,
  navigate,
}: {
  snap: Snapshot;
  flows: Workflow[];
  detached: Snapshot['workflowRuns'];
  selectedFlow?: string;
  filter: string;
  t: T;
  navigate: (target: Destination) => void;
}) {
  const [fold, setFold] = useState(false);
  const collapsed = fold && !filter;
  const waiting = snap.workflowRuns.some((r) => r.steps.some((s) => s.status === 'approval'));
  return (
    <div className="flow-library">
      <div className="flow-section">
        <button
          className="flow-fold"
          aria-expanded={!collapsed}
          onClick={() => setFold(!collapsed)}
        >
          <span>{collapsed ? '▸' : '▾'}</span> {t('Workflows')} <small>{flows.length}</small>
          {waiting && <span className="dot waiting" title={t('Approval needed')} />}
        </button>
        <button
          className="bare wf-new"
          title={t('New workflow')}
          aria-label={t('New workflow')}
          disabled={!snap.scripts.length}
          onClick={() => navigate({ view: 'workflow', flow: { create: true } })}
        >
          <Glyph name="plus" size={17} />
        </button>
      </div>
      {!collapsed && (
        <>
          {flows.map((w) => {
            const latest = snap.workflowRuns.find((r) => r.workflowId === w.id);
            const active = latest && !latest.finishedAt;
            const gate = active && latest.steps.some((s) => s.status === 'approval');
            return (
              <div
                key={w.id}
                className={'flow-entry script' + (selectedFlow === w.id ? ' selected' : '')}
              >
                <button
                  className="script-label"
                  title={w.name}
                  onClick={() => navigate({ view: 'workflow', flow: { plan: w.id } })}
                >
                  <span className={'flow-icon ' + (gate ? 'approval' : (latest?.status ?? ''))}>
                    <FlowIcon />
                  </span>
                  <span>
                    <b>{w.name}</b>
                  </span>
                </button>
                <button
                  className={'icon flow-play' + (gate ? ' approval' : '')}
                  title={gate ? t('Approval needed') : active ? t('Running') : t('Run')}
                  onClick={() =>
                    navigate({ view: 'workflow', flow: { plan: w.id }, start: !active })
                  }
                >
                  {gate ? '◷' : active ? '↗' : '▶'}
                </button>
              </div>
            );
          })}
          {detached.length > 0 && (
            <details
              className="flow-archive"
              open={!!filter || detached.some((r) => !r.finishedAt || r.id === selectedFlow)}
            >
              <summary>
                {t('This session')} · {detached.length}
              </summary>
              {detached.map((r) => (
                <button
                  key={r.id}
                  className="archive-entry"
                  onClick={() => navigate({ view: 'workflow', flow: { run: r.id } })}
                >
                  {r.name} · {new Date(r.startedAt).toLocaleTimeString()}
                </button>
              ))}
            </details>
          )}
        </>
      )}
    </div>
  );
}
