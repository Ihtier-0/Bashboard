import { needsInput } from '../core/parameters.ts';
import React, { useState } from 'react';
import { Glyph, useModal } from './Dialogs.tsx';
import { describe, type Execute, type T } from './i18n.ts';
import {
  newStep,
  validatePlan,
  stepLimit,
  retryLimit,
  type Workflow,
  type WorkflowStep,
  type WorkflowRequest,
  type WorkflowRun,
} from '../core/workflow.ts';
import type { Snapshot, ScriptView } from '../core/model.ts';
import './workflows.css';

type Props = {
  snap: Snapshot;
  t: T;
  execute: Execute;
  choose: (s: ScriptView) => Promise<boolean>;
  close: () => void;
  error: string;
  dirty: boolean;
};
const refs = (after: number[]) => after.map((n) => '#' + n).join(' + ');

export function Workflows({ snap, t, execute, choose, close, error, dirty }: Props) {
  const ref = useModal();
  const [draft, setDraft] = useState<Workflow>();
  const [remove, setRemove] = useState<Workflow>();
  const [discard, setDiscard] = useState(false);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [showError, setShowError] = useState(false);
  const [expanded, setExpanded] = useState('');
  const [detail, setDetail] = useState(0);
  const scripts = snap.scripts;
  const lookup = new Map(scripts.map((s) => [s.id, s]));
  const script = (id: string) => lookup.get(id);
  const labelKey = (s: ScriptView) => JSON.stringify([s.category, s.name]);
  const counts = new Map<string, number>();
  for (const s of scripts) counts.set(labelKey(s), (counts.get(labelKey(s)) ?? 0) + 1);
  const name = (id: string) => script(id)?.name ?? t('Script not found');
  const active = snap.workflowRuns.filter((r) => !r.finishedAt);
  const recent = snap.workflowRuns.filter((r) => r.finishedAt);
  const edit = (item?: Workflow) => {
    setIssue('');
    setShowError(false);
    setChanged(false);
    setDetail(0);
    setDraft(
      item ?? {
        id: '',
        revision: 0,
        name: '',
        failFast: true,
        steps: [newStep(scripts[0]?.id ?? '', 0)],
      },
    );
  };
  function dismiss() {
    if (busy) return;
    if (remove) {
      setRemove(undefined);
      return;
    }
    if (discard) {
      setDiscard(false);
      return;
    }
    if (draft) {
      if (changed) setDiscard(true);
      else {
        setDraft(undefined);
        setIssue('');
        setShowError(false);
      }
    } else close();
  }
  async function send(req: WorkflowRequest) {
    setBusy(true);
    setIssue('');
    setShowError(false);
    try {
      const answer = await execute(req);
      if (!answer) setShowError(true);
      return answer;
    } finally {
      setBusy(false);
    }
  }
  function update(patch: Partial<Workflow>) {
    if (!draft) return;
    setIssue('');
    setShowError(false);
    setChanged(true);
    setDraft({ ...draft, ...patch });
  }
  function change(index: number, patch: Partial<WorkflowStep>) {
    if (!draft) return;
    update({ steps: draft.steps.map((s, i) => (i === index ? { ...s, ...patch } : s)) });
  }
  function drop(index: number) {
    if (!draft) return;
    const steps = draft.steps
      .filter((_, i) => i !== index)
      .map((s) => {
        const after = s.after
          .filter((n) => n !== index + 1)
          .map((n) => (n > index + 1 ? n - 1 : n));
        return { ...s, after, passOutput: s.passOutput && !!after.length };
      });
    update({ steps });
    setDetail(Math.min(index, steps.length - 1));
  }
  async function save() {
    if (!draft) return;
    try {
      const plan = validatePlan(draft);
      const previous = draft.id ? { id: draft.id, revision: draft.revision } : {};
      if (await send({ action: 'saveWorkflow', plan, ...previous })) setDraft(undefined);
    } catch (e) {
      setIssue(describe(e, t));
    }
  }
  function runCard(run: WorkflowRun) {
    const live = !run.finishedAt;
    const open = live || expanded === run.id;
    return (
      <section className={'wf-card wf-run ' + run.status} key={run.id}>
        <div className="wf-row">
          <button
            className="wf-name"
            disabled={live}
            aria-expanded={open}
            onClick={() => setExpanded(open ? '' : run.id)}
          >
            {!live && (open ? '▾ ' : '▸ ')}
            {run.name}
          </button>
          <span className="muted">{new Date(run.startedAt).toLocaleTimeString()}</span>
          <span className={'status ' + run.status}>
            {run.status === 'stopping' ? t('Stopping') : t(run.status)}
          </span>
          {live && (
            <button
              className="wf-stop"
              disabled={busy || run.status === 'stopping'}
              onClick={() => send({ action: 'stopWorkflow', id: run.id })}
            >
              {t('Stop')}
            </button>
          )}
        </div>
        {open &&
          run.steps.map((step, i) => {
            const item = script(step.script);
            return (
              <div key={i} className="wf-item">
                <div className="wf-row">
                  <span className="wf-index">{i + 1}</span>
                  <button
                    className="wf-name"
                    disabled={!item}
                    title={t('Output')}
                    onClick={async () => {
                      if (item && (await choose(item))) close();
                    }}
                  >
                    {step.name}
                  </button>
                  {step.retries > 0 && (
                    <small className="muted">
                      {t('Attempts')} · {step.attempts}/{step.retries + 1}
                    </small>
                  )}
                  <span className={'status ' + step.status}>
                    {step.status === 'approval' ? t('Approval needed') : t(step.status)}
                    {step.result?.exitCode != null ? ' · ' + step.result.exitCode : ''}
                  </span>
                  {step.status === 'approval' && (
                    <button
                      className="primary wf-approve"
                      disabled={busy || dirty}
                      onClick={() => send({ action: 'approveStep', id: run.id, step: i + 1 })}
                    >
                      {t('Approve')}
                    </button>
                  )}
                </div>
                {step.error && <p className="wf-error">{describe(step.error, t)}</p>}
              </div>
            );
          })}
      </section>
    );
  }
  const alert = issue || (showError && error);
  return (
    <dialog
      ref={ref}
      className="dialog popover workflows"
      aria-labelledby="wf-title"
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <header>
        <h2 id="wf-title">
          {remove
            ? t('Delete workflow?')
            : discard
              ? t('Discard changes?')
              : draft
                ? draft.id
                  ? t('Edit workflow')
                  : t('New workflow')
                : t('Workflows')}
        </h2>
        <button className="bare" onClick={dismiss} aria-label={t('Close')}>
          <Glyph name="close" />
        </button>
      </header>
      {alert && (
        <div role="alert" className="wf-error">
          {alert}
        </div>
      )}
      {remove || discard ? (
        <>
          <p>
            {remove ? (
              <>
                <strong>{remove.name}</strong> ·{' '}
                {t('Scripts and their history will stay in the library.')}
              </>
            ) : (
              t('Unsaved workflow changes will be lost.')
            )}
          </p>
          <div className="dialog-actions">
            <button className="cancel" onClick={dismiss}>
              {t('Cancel')}
            </button>
            <button
              disabled={busy}
              className="danger wf-confirm"
              onClick={async () => {
                if (remove) {
                  if (
                    await send({
                      action: 'deleteWorkflow',
                      id: remove.id,
                      revision: remove.revision,
                    })
                  )
                    setRemove(undefined);
                } else {
                  setDiscard(false);
                  setDraft(undefined);
                  setIssue('');
                  setShowError(false);
                }
              }}
            >
              {remove ? t('Delete') : t('Discard')}
            </button>
          </div>
        </>
      ) : draft ? (
        <>
          <div className="wf-scroll">
            <div className="wf-row">
              <label className="wf-title">
                {t('Name')}
                <input
                  className="wf-input"
                  maxLength={100}
                  value={draft.name}
                  onChange={(e) => update({ name: e.target.value })}
                />
              </label>
              <label className="wf-check">
                <input
                  type="checkbox"
                  checked={draft.failFast}
                  onChange={(e) => update({ failFast: e.target.checked })}
                />
                {t('Stop all steps on failure')}
              </label>
            </div>
            <p className="muted">
              {t('New steps follow the previous one. Clear dependencies to run in parallel.')}
            </p>
            {draft.steps.map((step, i) => {
              const open = detail === i;
              return (
                <section className={'wf-card' + (open ? ' selected' : '')} key={i}>
                  <div className="wf-row">
                    <span className="wf-index">{i + 1}</span>
                    <select
                      aria-label={t('Scripts') + ' ' + (i + 1)}
                      value={step.script}
                      onChange={(e) => change(i, { script: e.target.value })}
                    >
                      {!script(step.script) && (
                        <option disabled value={step.script}>
                          {t('Script not found')}
                        </option>
                      )}
                      {scripts.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.category ? s.category + ' / ' : ''}
                          {s.name}
                          {counts.get(labelKey(s))! > 1 ? ' · ' + s.id.slice(0, 8) : ''}
                        </option>
                      ))}
                    </select>
                    <button
                      className="wf-options"
                      aria-expanded={open}
                      onClick={() => setDetail(open ? -1 : i)}
                    >
                      {t('Options')}
                      <Glyph name={open ? 'up' : 'down'} size={15} />
                    </button>
                    <button
                      className="wf-remove"
                      disabled={draft.steps.length === 1}
                      aria-label={t('Remove step') + ' ' + (i + 1)}
                      onClick={() => drop(i)}
                    >
                      <Glyph name="delete" size={16} />
                    </button>
                  </div>
                  {!open ? (
                    <div className="wf-summary muted">
                      {[
                        step.after.length
                          ? t('After') + ' ' + refs(step.after)
                          : t('No dependencies'),
                        step.confirm ? t('Require approval') : '',
                        step.retries ? t('Retries') + ' · ' + step.retries : '',
                        step.passOutput ? t('Pass output') : '',
                      ]
                        .filter(Boolean)
                        .join('  ·  ')}
                    </div>
                  ) : (
                    <div className="wf-options-body">
                      {!!i && (
                        <div className="wf-deps">
                          <span>{t('After')}</span>
                          {draft.steps.slice(0, i).map((prior, j) => {
                            const n = j + 1,
                              on = step.after.includes(n);
                            return (
                              <button
                                key={j}
                                aria-pressed={on}
                                onClick={() => {
                                  const after = on
                                    ? step.after.filter((x) => x !== n)
                                    : [...step.after, n].sort((a, b) => a - b);
                                  change(i, {
                                    after,
                                    passOutput: step.passOutput && !!after.length,
                                  });
                                }}
                              >
                                {on ? '✓ ' : ''}#{n} {name(prior.script)}
                              </button>
                            );
                          })}
                          {!step.after.length && <small>{t('No dependencies')}</small>}
                        </div>
                      )}
                      <div className="wf-row">
                        <label className="wf-check">
                          {t('Retries')}
                          <select
                            className="wf-retries"
                            value={step.retries}
                            onChange={(e) => change(i, { retries: Number(e.target.value) })}
                          >
                            {Array.from({ length: retryLimit + 1 }, (_, n) => (
                              <option key={n}>{n}</option>
                            ))}
                          </select>
                        </label>
                        <label className="wf-check">
                          <input
                            className="wf-gate"
                            type="checkbox"
                            checked={step.confirm}
                            onChange={(e) => change(i, { confirm: e.target.checked })}
                          />
                          {t('Require approval')}
                        </label>
                        {!!step.after.length && (
                          <label className="wf-check">
                            <input
                              className="wf-pass"
                              type="checkbox"
                              checked={step.passOutput}
                              onChange={(e) => change(i, { passOutput: e.target.checked })}
                            />
                            {t('Pass output')}
                          </label>
                        )}
                      </div>
                      {step.passOutput && (
                        <small className="muted">
                          {t('Redacted stdout, up to 4 KiB per step')} ·{' '}
                          <code>{step.after.map((n) => 'BASHBOARD_STEP_' + n).join(', ')}</code>
                        </small>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
            <button
              className="wf-add"
              disabled={draft.steps.length >= stepLimit}
              onClick={() => {
                const next =
                  scripts.find((s) => !draft.steps.some((item) => item.script === s.id)) ??
                  scripts[0];
                if (!next) return;
                update({ steps: [...draft.steps, newStep(next.id, draft.steps.length)] });
                setDetail(draft.steps.length);
                requestAnimationFrame(() =>
                  ref.current?.querySelector('.wf-add')?.scrollIntoView({ block: 'nearest' }),
                );
              }}
            >
              <Glyph name="plus" size={16} />
              {t('Add step')}
            </button>
          </div>
          <div className="dialog-actions">
            <button onClick={dismiss}>{t('Cancel')}</button>
            <button
              className="primary wf-save"
              disabled={busy || !draft.name.trim() || draft.steps.some((s) => !script(s.script))}
              onClick={save}
            >
              {t('Save')}
            </button>
          </div>
        </>
      ) : (
        <>
          {dirty && (
            <div className="muted">
              {t('Save or discard your script edits before launching a workflow.')}
            </div>
          )}
          <div className="wf-scroll">
            {!!active.length && <h3>{t('Running')}</h3>}
            {active.map(runCard)}
            <div className="wf-row">
              <h3 className="spacer">{t('Saved workflows')}</h3>
              <button className="primary wf-new" disabled={!scripts.length} onClick={() => edit()}>
                <Glyph name="plus" size={16} />
                {t('New workflow')}
              </button>
            </div>
            {!snap.workflows.length && (
              <p className="muted">
                {scripts.length
                  ? t('Group scripts into reusable sequences or parallel branches.')
                  : t('Add your first script.')}
              </p>
            )}
            {snap.workflows.map((w) => {
              const running = active.some((r) => r.workflowId === w.id);
              const missing = w.steps.some((s) => !script(s.script));
              const interactive = w.steps.some((s) => {
                const row = script(s.script);
                return row && needsInput(row);
              });
              return (
                <section className="wf-card" key={w.id}>
                  <div className="wf-row">
                    <strong className="wf-name">{w.name}</strong>
                    <button className="wf-edit" onClick={() => edit(w)}>
                      {t('Edit')}
                    </button>
                    <button
                      className="wf-delete"
                      aria-label={t('Delete') + ' ' + w.name}
                      disabled={running}
                      onClick={() => {
                        setShowError(false);
                        setRemove(w);
                      }}
                    >
                      <Glyph name="delete" size={16} />
                    </button>
                    <button
                      disabled={running || busy || dirty || missing || interactive}
                      className="primary wf-start"
                      onClick={() =>
                        send({ action: 'runWorkflow', id: w.id, revision: w.revision })
                      }
                    >
                      {t('Run')}
                    </button>
                  </div>
                  {interactive && (
                    <small className="wf-error">
                      {t('Provide defaults or run this script separately.')}
                    </small>
                  )}
                  <div className="wf-preview">
                    {w.steps.map((s, i) => (
                      <span key={i} className={!script(s.script) ? 'wf-error' : ''}>
                        <b>#{i + 1}</b> {name(s.script)}
                        {s.after.length ? ' ← ' + refs(s.after) : ''}
                        {s.confirm ? ' · ' + t('Require approval') : ''}
                      </span>
                    ))}
                  </div>
                </section>
              );
            })}
            {!!recent.length && <h3>{t('This session')}</h3>}
            {recent.map(runCard)}
          </div>
        </>
      )}
    </dialog>
  );
}
