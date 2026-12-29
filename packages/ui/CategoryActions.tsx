import React, { useEffect, useState } from 'react';
import { Glyph, useModal } from './Dialogs.tsx';
import { definition, type CategoryTarget, type Script, type Snapshot } from '../core/model.ts';
import { entries } from '../core/library.ts';
import type { Values } from '../core/parameters.ts';
import { describe, type Execute, type T } from './i18n.ts';
import { FlowIcon, ScriptIcon } from './WorkflowList.tsx';
import { RunForm } from './Parameters.tsx';
import { inScope } from './scope.ts';

interface Member {
  key: string;
  name: string;
  target: CategoryTarget;
  scripts: Script[];
  blocked?: 'In workflow' | 'Already running' | 'Script not found' | 'Stopping';
}

function membersOf(snap: Snapshot, category: string, scope?: string): Member[] {
  const byId = new Map(
    snap.scripts.map((s) => [
      s.id,
      { script: definition(s), busy: !!(s.runId || s.workflowRunId) },
    ]),
  );
  return entries(snap.scripts, snap.workflows)
    .filter((row) => row.category === category && inScope(row, scope, snap.scripts))
    .map((row) => {
      if (!('steps' in row))
        return {
          key: 'script:' + row.id,
          name: row.name,
          scripts: [definition(row)],
          target: { id: row.id, runId: row.workflowRunId ? undefined : row.runId },
          blocked: row.workflowRunId ? 'In workflow' : undefined,
        };
      const job = snap.workflowRuns.find((r) => r.workflowId === row.id && !r.finishedAt);
      const steps = job?.steps ?? row.steps;
      const scripts = steps.map((s) => byId.get(s.script));
      const blocked = job
        ? job.status === 'stopping'
          ? 'Stopping'
          : undefined
        : scripts.some((s) => !s)
          ? 'Script not found'
          : scripts.some((s) => s?.busy)
            ? 'Already running'
            : undefined;
      return {
        key: 'flow:' + row.id,
        name: job?.name ?? row.name,
        blocked,
        scripts: scripts.flatMap((s) => (s ? [s.script] : [])),
        target: { workflow: row.id, revision: row.revision, runId: job?.id },
      };
    });
}
// Compare definitions once, even when many workflows reuse a large form.
function signature(members: Member[]) {
  const definitions = new Map<string, Script>();
  const rows = members.map(({ key, name, blocked, target, scripts }) => {
    for (const script of scripts) definitions.set(script.id, script);
    return [key, name, blocked, target];
  });
  return JSON.stringify([rows, [...definitions.values()]]);
}
interface FieldSet {
  index: number;
  step: number;
  script: Script;
}
export function CategoryActions({
  category,
  snap,
  scope,
  onExport,
  execute,
  t,
  dirty,
  error,
  close,
}: {
  category: string;
  snap: Snapshot;
  scope?: string;
  onExport: () => void;
  execute: Execute;
  t: T;
  dirty: boolean;
  error: string;
  close: () => void;
}) {
  const ref = useModal();
  const current = membersOf(snap, category, scope);
  const [members] = useState(current);
  const [original] = useState(() => signature(members));
  const changed = signature(current) !== original;
  // Preserve the original default selection. Workflows may include scripts
  // outside the folder, so starting or stopping one requires an explicit tick.
  const selectable = members.filter((m) => !m.blocked && 'id' in m.target);
  const scriptsOnly = () => new Set(selectable.map((m) => m.key));
  const [selected, setSelected] = useState(scriptsOnly);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [failures, setFailures] = useState<string[]>([]);
  const [forms, setForms] = useState<{ queue: FieldSet[]; targets: CategoryTarget[] }>();
  useEffect(() => {
    if (changed) setForms(undefined);
  }, [changed]);
  const chosen = members.filter((m) => selected.has(m.key));
  const idle = chosen.filter((m) => !m.target.runId);
  const running = chosen.filter((m) => m.target.runId);
  const hasWorkflows = members.some((m) => 'workflow' in m.target);
  const frozen = busy || changed || !!failures.length;
  function toggle(member: Member) {
    const next = new Set(selected);
    if (!next.delete(member.key)) {
      const ids = new Set(member.scripts.map((s) => s.id));
      for (const row of chosen) if (row.scripts.some((s) => ids.has(s.id))) next.delete(row.key);
      next.add(member.key);
    }
    setSelected(next);
  }
  async function apply(operation: 'run' | 'stop', targets: CategoryTarget[]) {
    if (frozen || (operation === 'run' && dirty)) return;
    setBusy(true);
    try {
      const result = await execute({ action: 'category', operation, category, targets });
      if (!Array.isArray(result)) setFailed(true);
      else if (result.length) {
        const items = operation === 'run' ? idle : running;
        setFailures(result.map((f) => items[f.index].name + ' · ' + describe(f.error, t)));
      } else close();
    } finally {
      setBusy(false);
      setForms(undefined);
    }
  }
  function launch() {
    const targets = idle.map((m) =>
      'id' in m.target ? { ...m.target, previous: m.scripts[0] } : m.target,
    );
    const queue = idle.flatMap((m, index) =>
      m.scripts.flatMap((script, i) =>
        script.parameters?.length ? [{ index, step: i + 1, script }] : [],
      ),
    );
    if (queue.length) setForms({ queue, targets });
    else void apply('run', targets);
  }
  const field = forms?.queue[0];
  async function submit(values: Values) {
    if (!forms || !field) return;
    const { index, step, script: previous } = field;
    const targets = forms.targets.slice();
    const target = targets[index];
    targets[index] =
      'id' in target
        ? { ...target, values }
        : { ...target, inputs: [...(target.inputs ?? []), { step, previous, values }] };
    const queue = forms.queue.slice(1);
    if (queue.length) setForms({ targets, queue });
    else await apply('run', targets);
  }
  return (
    <>
      <dialog
        ref={ref}
        className="dialog popover category-dialog"
        aria-labelledby="category-title"
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) close();
        }}
      >
        <header>
          <h2 id="category-title">{category}</h2>
          <button className="bare" disabled={busy} onClick={close} aria-label={t('Close')}>
            <Glyph name="close" />
          </button>
        </header>
        {hasWorkflows && (
          <p className="muted">
            {t(
              'Select a workflow to include all its steps. Items that share a script are deselected.',
            )}
          </p>
        )}
        <div className="category-selection">
          <strong>
            {t('Selected')} · {selected.size} / {members.length}
          </strong>
          <button
            className="bare"
            disabled={frozen || (!selected.size && !selectable.length)}
            onClick={() => setSelected(selected.size ? new Set() : scriptsOnly())}
          >
            {t(selected.size ? 'Clear selection' : 'Select scripts')}
          </button>
        </div>
        <div className="category-members">
          {members.map((m) => {
            const flow = 'workflow' in m.target;
            const state =
              m.blocked ??
              (m.target.runId
                ? 'Running'
                : m.scripts.some((s) => s.parameters?.length)
                  ? 'Run parameters'
                  : 'Ready');
            return (
              <div key={m.key}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.has(m.key)}
                    onChange={() => toggle(m)}
                    disabled={frozen || !!m.blocked}
                    aria-label={m.name}
                  />
                  {flow ? <FlowIcon /> : <ScriptIcon />}
                  <span>
                    {m.name}
                    {flow && <small>{m.scripts.map((s) => s.name).join(' · ')}</small>}
                  </span>
                  <small>{t(state)}</small>
                </label>
              </div>
            );
          })}
        </div>
        {failures.length > 0 ? (
          <div role="alert">
            {failures.map((f, i) => (
              <p key={i}>{f}</p>
            ))}
          </div>
        ) : changed && !busy ? (
          <div role="alert">{t('Category changed. Review the scripts and try again.')}</div>
        ) : failed ? (
          <div role="alert">{error}</div>
        ) : dirty ? (
          <p>{t('Save or discard your script edits before running a category.')}</p>
        ) : null}
        <div className="dialog-actions">
          <button className="export-folder" disabled={busy || changed || dirty} onClick={onExport}>
            <Glyph name="export" size={16} /> {t('Export folder')}
          </button>
          <button
            className="category-stop"
            onClick={() =>
              apply(
                'stop',
                running.map((m) => m.target),
              )
            }
            disabled={frozen || !running.length}
          >
            {t('Stop')} · {running.length}
          </button>
          <button
            className="primary category-run"
            onClick={launch}
            disabled={frozen || dirty || !idle.length}
          >
            {t('Run')} · {idle.length}
          </button>
        </div>
      </dialog>
      {forms && field && !changed && (
        <RunForm
          key={field.index + '-' + field.step}
          action="run"
          script={field.script}
          {...{ t, execute, error }}
          close={() => setForms(undefined)}
          group={{
            title:
              'workflow' in idle[field.index].target
                ? idle[field.index].name + ' · #' + field.step
                : category,
            button: forms.queue.length === 1 ? t('Run selected') + ' · ' + idle.length : t('Next'),
            submit,
          }}
        />
      )}
    </>
  );
}
