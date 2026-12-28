import React, { useState } from 'react';
import { needsInput } from '../core/parameters.ts';
import { Glyph } from './Dialogs.tsx';
import { describe, type Execute, type T } from './i18n.ts';
import {
  newStep,
  validatePlan,
  stepLimit,
  retryLimit,
  type Workflow,
  type WorkflowStep,
  type WorkflowRequest,
} from '../core/workflow.ts';
import type { Snapshot } from '../core/model.ts';
import type { FlowSelection } from './navigation.ts';
import { WorkflowGraph } from './WorkflowGraph.tsx';
import { NodeLog, type NodeViewer } from './NodeLog.tsx';
import { FlowIcon } from './WorkflowList.tsx';
import { removeNode, toggleParent } from './workflow-layout.ts';
import { duration } from './Runs.tsx';
import './workflows.css';

type Props = NodeViewer & {
  snap: Snapshot;
  t: T;
  execute: Execute;
  flow: FlowSelection;
  select: (selection?: FlowSelection) => void;
  setDirty: (changed: boolean) => void;
  clock: number;
};

export function Workflows({ snap, t, execute, flow, select, setDirty, clock, ...viewer }: Props) {
  const { scripts } = snap;
  const saved = snap.workflows.find((w) => w.id === flow.plan);
  const records = snap.workflowRuns.filter((r) =>
    flow.plan ? r.workflowId === flow.plan : r.id === flow.run,
  );
  const run = records.find((r) => r.id === flow.run);
  const active = records.find((r) => !r.finishedAt);
  const [draft, setDraft] = useState<Workflow | undefined>(() =>
    flow.create
      ? {
          id: '',
          revision: 0,
          name: '',
          failFast: true,
          steps: [newStep(scripts[0]?.id ?? '', 0)],
        }
      : undefined,
  );
  const [focus, setFocus] = useState(flow.node);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [confirm, setConfirm] = useState<'delete' | 'discard'>();
  const [changed, setChanged] = useState(false);
  const [height, setHeight] = useState<number>();
  const model = draft ?? run ?? saved;
  if (!model || (flow.run && !run && !draft))
    return (
      <section className="wf-empty">
        {t('Run not found')}
        <button onClick={() => select(saved ? { plan: saved.id } : undefined)}>{t('Back')}</button>
      </section>
    );
  const { steps } = model;
  const results = draft ? undefined : run?.steps;
  const approval =
    focus !== undefined && results?.[focus]?.status === 'approval'
      ? focus
      : (results?.findIndex((s) => s.status === 'approval') ?? -1);
  const primary =
    results?.findIndex(
      (s) => s.status === 'failed' || s.status === 'running' || s.status === 'retrying',
    ) ?? -1;
  const fallback =
    approval >= 0
      ? approval
      : primary >= 0
        ? primary
        : run?.finishedAt && !draft
          ? steps.length - 1
          : 0;
  const index = focus !== undefined && steps[focus] ? focus : fallback;
  const step = steps[index],
    result = results?.[index];
  const script = (id: string) => scripts.find((s) => s.id === id);
  const names = steps.map(
    (s, i) => results?.[i].name ?? script(s.script)?.name ?? t('Script not found'),
  );
  const missing = saved?.steps.some((s) => !script(s.script));
  const interactive = saved?.steps.some((s) => {
    const row = script(s.script);
    return row && needsInput(row);
  });
  const labels = scripts.map((s) => (s.category ? s.category + ' / ' : '') + s.name);
  const previous = steps.slice(0, index);
  const submit = async (req: WorkflowRequest) => {
    setIssue('');
    setBusy(true);
    try {
      return await execute(req);
    } finally {
      setBusy(false);
    }
  };
  function update(patch: Partial<Workflow>) {
    if (!draft) return;
    setIssue('');
    setDirty(true);
    setChanged(true);
    setDraft({ ...draft, ...patch });
  }
  function change(patch: Partial<WorkflowStep>) {
    update({ steps: steps.map((s, i) => (i === index ? { ...s, ...patch } : s)) });
  }
  function connect(from: number, to: number) {
    update({ steps: toggleParent(steps, from, to) });
    setFocus(to);
  }
  function add(parallel: boolean) {
    const next = scripts.find((s) => !steps.some((item) => item.script === s.id)) ?? scripts[0];
    if (!next) return;
    const node = newStep(next.id, index + 1);
    if (parallel) node.after = [...step.after];
    update({ steps: [...steps, node] });
    setFocus(steps.length);
  }
  function finishEdit() {
    setDirty(false);
    setChanged(false);
    setDraft(undefined);
    setConfirm(undefined);
    setIssue('');
    if (!saved) select();
  }
  async function save() {
    if (!draft) return;
    try {
      const plan = validatePlan(draft);
      const id = await submit({
        action: 'saveWorkflow',
        plan,
        ...(draft.id ? { id: draft.id, revision: draft.revision } : {}),
      });
      if (typeof id === 'string') {
        setDraft(undefined);
        setChanged(false);
        select({ plan: id, node: index });
      }
    } catch (e) {
      setIssue(describe(e, t));
    }
  }
  async function start() {
    if (!saved) return;
    const id = await submit({ action: 'runWorkflow', id: saved.id, revision: saved.revision });
    if (typeof id === 'string') select({ plan: saved.id, run: id });
  }
  const canAdd = steps.length < stepLimit && !!scripts.length;
  const prompt =
    issue ||
    (!draft &&
      (missing
        ? t('Script not found')
        : interactive
          ? t('Provide defaults or run this script separately.')
          : undefined));
  return (
    <section className="workflows" aria-label={t('Workflows')}>
      <header className="wf-row wf-header">
        <div className="wf-heading">
          <div className="eyebrow">
            <FlowIcon />
            {t('Workflows')} · {t('Nodes')} {steps.length}
          </div>
          {draft ? (
            <input
              className="wf-input"
              aria-label={t('Name')}
              placeholder={t('Workflow name')}
              autoFocus
              maxLength={100}
              value={draft.name}
              onChange={(e) => update({ name: e.target.value })}
            />
          ) : (
            <h1 title={model.name}>{model.name}</h1>
          )}
        </div>
        {draft ? (
          <>
            <button
              disabled={busy}
              onClick={() => (changed ? setConfirm('discard') : finishEdit())}
            >
              {t('Cancel')}
            </button>
            <button
              className="primary wf-save"
              disabled={busy || !draft.name.trim() || steps.some((s) => !script(s.script))}
              onClick={save}
            >
              {t('Save')}
            </button>
          </>
        ) : (
          <>
            {saved && (
              <>
                <button
                  className="wf-edit"
                  disabled={busy || !!active}
                  onClick={() => {
                    setDraft(saved);
                    setFocus(Math.min(index, saved.steps.length - 1));
                    setIssue('');
                  }}
                >
                  {t('Edit')}
                </button>
                <button
                  className="wf-delete"
                  title={t('Delete')}
                  aria-label={t('Delete')}
                  disabled={busy || !!active}
                  onClick={() => setConfirm('delete')}
                >
                  <Glyph name="delete" size={16} />
                </button>
              </>
            )}
            {active ? (
              <button
                className="wf-stop"
                disabled={busy || active.status === 'stopping'}
                onClick={() => submit({ action: 'stopWorkflow', id: active.id })}
              >
                ■ {t('Stop workflow')}
              </button>
            ) : (
              saved && (
                <button
                  className="primary wf-start"
                  disabled={busy || missing || interactive}
                  onClick={start}
                >
                  ▶ {t('Run')}
                </button>
              )
            )}
          </>
        )}
      </header>
      {confirm && (
        <div className="wf-row wf-confirmation" role="alert">
          <div className="spacer">
            <strong>{confirm === 'delete' ? t('Delete workflow?') : t('Discard changes?')}</strong>
            <p>
              {confirm === 'delete'
                ? t('Scripts and their history will stay in the library.')
                : t('Unsaved workflow changes will be lost.')}
            </p>
          </div>
          <button onClick={() => setConfirm(undefined)}>{t('Cancel')}</button>
          <button
            className="danger wf-confirm"
            disabled={busy}
            onClick={async () => {
              if (confirm === 'discard') return finishEdit();
              if (
                saved &&
                (await submit({ action: 'deleteWorkflow', id: saved.id, revision: saved.revision }))
              ) {
                setConfirm(undefined);
                select(run ? { run: run.id } : undefined);
              }
            }}
          >
            {confirm === 'delete' ? t('Delete') : t('Discard')}
          </button>
        </div>
      )}
      {prompt && (
        <div role="alert" className="wf-error">
          {prompt}
        </div>
      )}
      <div className="wf-workspace" inert={!!confirm || busy}>
        <div className="wf-row wf-bar">
          {draft ? (
            <>
              <button className="wf-add" disabled={!canAdd} onClick={() => add(false)}>
                <Glyph name="plus" size={15} />
                {t('Next node')}
              </button>
              <button className="wf-parallel" disabled={!canAdd} onClick={() => add(true)}>
                <FlowIcon />
                {t('Parallel node')}
              </button>
              <label className="wf-check">
                <input
                  type="checkbox"
                  checked={draft.failFast}
                  onChange={(e) => update({ failFast: e.target.checked })}
                />
                {t('Stop all steps on failure')}
              </label>
            </>
          ) : (
            <>
              {records.length > 0 ? (
                <select
                  className="wf-history"
                  aria-label={t('This session')}
                  value={run?.id ?? ''}
                  onChange={(e) => select({ plan: flow.plan, run: e.target.value || undefined })}
                >
                  {saved && <option value="">{t('Definition')}</option>}
                  <optgroup label={t('This session')}>
                    {records.map((r) => (
                      <option key={r.id} value={r.id}>
                        {t('Run')} · {new Date(r.startedAt).toLocaleTimeString()} ·{' '}
                        {r.status === 'stopping' ? t('Stopping') : t(r.status)}
                      </option>
                    ))}
                  </optgroup>
                </select>
              ) : (
                <span className="muted">
                  {t('Select a node to inspect it. Run the workflow to see its logs.')}
                </span>
              )}
              {run && (
                <span className={'wf-run ' + run.status}>
                  {run.steps.filter((s) => s.status === 'success').length}/{steps.length} ·{' '}
                  {duration(Math.max(0, (run.finishedAt ?? clock) - run.startedAt))}
                </span>
              )}
              {approval >= 0 && run && (
                <button
                  className="primary wf-approve"
                  onClick={() => {
                    setFocus(approval);
                    void submit({ action: 'approveStep', id: run.id, step: approval + 1 });
                  }}
                >
                  {t('Approve')} #{approval + 1} · {names[approval]}
                </button>
              )}
            </>
          )}
        </div>
        <WorkflowGraph
          t={t}
          steps={steps}
          names={names}
          results={results}
          selected={index}
          select={setFocus}
          connect={draft ? connect : undefined}
        />
        <div
          className="wf-resize"
          role="separator"
          aria-orientation="horizontal"
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            const el = e.currentTarget;
            if (!el.hasPointerCapture(e.pointerId)) return;
            const box = el.parentElement!.getBoundingClientRect();
            setHeight(Math.max(160, Math.min(box.height - 185, box.bottom - e.clientY)));
          }}
          onDoubleClick={() => setHeight(undefined)}
        />
        <section
          className={'wf-inspector' + (draft ? ' editing' : '')}
          style={height ? { flexBasis: height } : undefined}
        >
          <div className="wf-row wf-caption">
            <strong title={names[index]}>
              #{index + 1} · {names[index]}
            </strong>
            {result && !result.runId && (
              <span className={'status ' + result.status}>
                {result.status === 'approval' ? t('Approval needed') : t(result.status)}
              </span>
            )}
            {draft && (
              <button
                className="wf-remove"
                disabled={steps.length === 1}
                onClick={() => {
                  update({ steps: removeNode(steps, index) });
                  setFocus(Math.max(0, index - 1));
                }}
              >
                <Glyph name="delete" size={15} />
                {t('Remove step')}
              </button>
            )}
          </div>
          {draft ? (
            <div className="wf-fields">
              <div className="wf-row">
                <label className="wf-script">
                  {t('Script')}
                  <select value={step.script} onChange={(e) => change({ script: e.target.value })}>
                    {!script(step.script) && (
                      <option disabled value={step.script}>
                        {t('Script not found')}
                      </option>
                    )}
                    {scripts.map((s, i) => (
                      <option key={s.id} value={s.id}>
                        {labels[i]}
                        {labels.indexOf(labels[i]) !== labels.lastIndexOf(labels[i])
                          ? ' · ' + s.id.slice(0, 8)
                          : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('Retries')}
                  <select
                    className="wf-retries"
                    value={step.retries}
                    onChange={(e) => change({ retries: Number(e.target.value) })}
                  >
                    {Array.from({ length: retryLimit + 1 }, (_, n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="wf-row">
                <label className="wf-check">
                  <input
                    className="wf-gate"
                    type="checkbox"
                    checked={step.confirm}
                    onChange={(e) => change({ confirm: e.target.checked })}
                  />
                  {t('Require approval')}
                </label>
                {!!step.after.length && (
                  <label className="wf-check">
                    <input
                      className="wf-pass"
                      type="checkbox"
                      checked={step.passOutput}
                      onChange={(e) => change({ passOutput: e.target.checked })}
                    />
                    {t('Pass output')}
                  </label>
                )}
                {step.passOutput && (
                  <small className="muted">
                    {t('Redacted stdout, up to 4 KiB per step')} ·{' '}
                    <code>{step.after.map((n) => 'BASHBOARD_STEP_' + n).join(', ')}</code>
                  </small>
                )}
              </div>
              {previous.length > 0 && (
                <div className="wf-row wf-deps">
                  <span>{t('After')}</span>
                  {previous.map((_, j) => (
                    <button
                      key={j}
                      aria-pressed={step.after.includes(j + 1)}
                      onClick={() => connect(j, index)}
                    >
                      #{j + 1} {names[j]}
                    </button>
                  ))}
                </div>
              )}
              <small className="muted">
                {t('Next follows the selected node. Parallel shares its dependencies.')}
              </small>
            </div>
          ) : result && run ? (
            <NodeLog
              key={run.id + ':' + index}
              step={result}
              script={script(step.script)}
              t={t}
              {...viewer}
            />
          ) : (
            <div className="wf-details">
              <span>
                {step.after.length
                  ? t('After') +
                    ' ' +
                    step.after.map((n) => '#' + n + ' ' + names[n - 1]).join(', ')
                  : t('No dependencies')}
              </span>
              <span>
                {t('Retries')} · {step.retries}
              </span>
              {step.confirm && <span>{t('Require approval')}</span>}
              {step.passOutput && <span>{t('Pass output')}</span>}
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
