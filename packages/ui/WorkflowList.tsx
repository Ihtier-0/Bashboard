import React from 'react';
import type { Snapshot } from '../core/model.ts';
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

export function ScriptIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="4" width="20" height="16" rx="3" />
      <path d="m6.5 9 3 3-3 3M12.5 15h5" />
    </svg>
  );
}

export function DetachedRuns({
  detached,
  selectedFlow,
  filter,
  t,
  navigate,
}: {
  detached: Snapshot['workflowRuns'];
  selectedFlow?: string;
  filter: string;
  t: T;
  navigate: (target: Destination) => void;
}) {
  return detached.length ? (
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
  ) : null;
}
