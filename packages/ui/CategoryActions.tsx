import { needsInput } from '../core/parameters.ts';
import React, { useState } from 'react';
import { Glyph, useModal } from './Dialogs.tsx';
import type { ScriptView } from '../core/model.ts';
import { describe, type Execute, type T } from './i18n.ts';

export function CategoryActions({
  category,
  scripts,
  workflows,
  onExport,
  execute,
  t,
  dirty,
  error,
  close,
}: {
  category: string;
  scripts: ScriptView[];
  workflows: { id: string; name: string }[];
  onExport: () => void;
  execute: Execute;
  t: T;
  dirty: boolean;
  error: string;
  close: () => void;
}) {
  const ref = useModal();
  const [members] = useState(() =>
    scripts.map((s) => ({
      id: s.id,
      name: s.name,
      runId: s.runId,
      workflowRunId: s.workflowRunId,
      interactive: needsInput(s),
    })),
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [failures, setFailures] = useState<{ id: string; error: string }[]>([]);
  const eligible = members.filter((s) => !s.workflowRunId);
  const idle = eligible.filter((s) => !s.runId && !s.interactive),
    running = eligible.filter((s) => s.runId);
  const changed =
    members.length !== scripts.length ||
    members.some((s, i) => {
      const row = scripts[i];
      return (
        row.id !== s.id ||
        row.name !== s.name ||
        row.runId !== s.runId ||
        row.workflowRunId !== s.workflowRunId
      );
    });
  async function apply(operation: 'run' | 'stop') {
    setBusy(true);
    try {
      const targets = (operation === 'run' ? idle : running).map(({ id, runId }) => ({
        id,
        runId,
      }));
      const result = await execute({ action: 'category', operation, category, targets });
      if (!Array.isArray(result)) setFailed(true);
      else if (result.length) setFailures(result);
      else close();
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className="dialog popover category-dialog"
      aria-labelledby="category-title"
      onCancel={close}
    >
      <header>
        <h2 id="category-title">{category}</h2>
        <button className="bare" onClick={close} aria-label={t('Close')}>
          <Glyph name="close" />
        </button>
      </header>
      <p className="muted">
        {t(
          'Run and Stop apply to the listed standalone scripts. Export includes the entire folder and dependencies.',
        )}
      </p>
      <div className="category-members">
        {members.map((s) => (
          <div key={s.id}>
            <span>{s.name}</span>
            <small>
              {s.workflowRunId
                ? t('Workflows')
                : s.runId
                  ? t('Running')
                  : s.interactive
                    ? t('Input required')
                    : t('Ready')}
            </small>
          </div>
        ))}
        {workflows.map((w) => (
          <div key={'flow:' + w.id}>
            <span>{w.name}</span>
            <small>{t('Workflow')}</small>
          </div>
        ))}
      </div>
      {failures.length > 0 ? (
        <div role="alert">
          {failures.map((f) => (
            <p key={f.id}>
              {members.find((m) => m.id === f.id)?.name} · {describe(f.error, t)}
            </p>
          ))}
        </div>
      ) : failed ? (
        <div role="alert">{error}</div>
      ) : changed && !busy ? (
        <div role="alert">{t('Category changed. Review the scripts and try again.')}</div>
      ) : dirty ? (
        <p>{t('Save or discard your script edits before running a category.')}</p>
      ) : null}
      <div className="dialog-actions">
        <button className="export-folder" disabled={busy || changed || dirty} onClick={onExport}>
          <Glyph name="export" size={16} /> {t('Export')}
        </button>
        <button className="cancel" onClick={close}>
          {t('Close')}
        </button>
        <button
          className="category-stop"
          onClick={() => apply('stop')}
          disabled={busy || changed || !running.length || !!failures.length}
        >
          {t('Stop')} · {running.length}
        </button>
        <button
          className="primary category-run"
          onClick={() => apply('run')}
          disabled={busy || changed || dirty || !idle.length || !!failures.length}
        >
          {t('Run')} · {idle.length}
        </button>
      </div>
    </dialog>
  );
}
