import React, { useEffect, useState } from 'react';
import { useGraphHistory } from './useGraphHistory.ts';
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
  type WorkflowRun,
  type WorkflowSummary,
} from '../core/workflow.ts';
import type { Snapshot } from '../core/model.ts';
import type { FlowSelection } from './navigation.ts';
import { WorkflowGraph } from './WorkflowGraph.tsx';
import { Timeline } from './Timeline.tsx';
import { ScriptPane, type ScriptContext } from './ScriptPane.tsx';
import { FlowIcon } from './WorkflowList.tsx';
import { removeNode, toggleParent } from './workflow-layout.ts';
import { Runs, duration } from './Runs.tsx';
import './workflows.css';

function newDraft(snap: Snapshot, template: string | undefined, t: T): Workflow {
  const source = snap.workflows.find((w) => w.id === template);
  const draft = { id: '', revision: 0, name: '', failFast: true };
  if (!source) return { ...draft, steps: [newStep(snap.scripts[0]?.id ?? '', 0)] };
  const names = new Set(snap.workflows.map((w) => w.name.toLowerCase()));
  let suffix = ' ' + t('(copy)');
  for (let n = 2; ; n++) {
    const name = source.name.slice(0, 100 - suffix.length).trimEnd() + suffix;
    if (!names.has(name.toLowerCase()))
      return { ...draft, name, failFast: source.failFast, steps: structuredClone(source.steps) };
    suffix = ' ' + t('(copy)') + ' ' + n;
  }
}

type Props = {
  context: ScriptContext;
  startWorkflow: (plan: Workflow) => Promise<void>;
  reset: number;
  snap: Snapshot;
  t: T;
  execute: Execute;
  flow: FlowSelection;
  select: (selection?: FlowSelection) => void;
  setDirty: (changed: boolean) => void;
  clock: number;
};

export function Workflows({
  snap,
  t,
  execute,
  flow,
  select,
  setDirty,
  clock,
  context,
  reset,
  startWorkflow,
}: Props) {
  const { scripts } = snap;
  const saved = snap.workflows.find((w) => w.id === flow.plan);
  const records = snap.workflowRuns.filter((r) =>
    flow.plan ? r.workflowId === flow.plan : r.id === flow.run,
  );
  const [page, setPage] = useState<'Graph' | 'Timeline' | 'Statistics' | 'History'>(
    flow.timeline && flow.run ? 'Timeline' : 'Graph',
  );
  const showingRun = page === 'Graph' || page === 'Timeline';
  const [history, setHistory] = useState<WorkflowSummary[]>();
  const [archive, setArchive] = useState<WorkflowRun | null>();
  const recent = records.find((r) => r.id === flow.run);
  const completed = records.find((r) => r.finishedAt)?.id;
  useEffect(() => {
    if (showingRun || !saved) return;
    let stale = false;
    void execute({ action: 'workflowHistory', id: saved.id }).then((result) => {
      if (!stale) setHistory(Array.isArray(result) ? result : []);
    });
    return () => {
      stale = true;
    };
  }, [page, saved?.id, completed]);
  useEffect(() => {
    if (!flow.run || !saved || recent) return;
    let stale = false;
    void execute({ action: 'workflowRun', id: saved.id, runId: flow.run }).then((data) => {
      if (!stale) setArchive((data as WorkflowRun) ?? null);
    });
    return () => {
      stale = true;
    };
  }, [flow.run, saved?.id, !!recent]);
  const run = recent ?? archive;
  if (!recent && archive) records.push(archive);
  const active = records.find((r) => !r.finishedAt);
  const [draft, setDraft] = useState<Workflow | undefined>(() =>
    flow.create ? newDraft(snap, flow.template, t) : undefined,
  );
  const [focus, setFocus] = useState(flow.node);
  const [pinned, setPinned] = useState<{ node: number; attempt: number }>();
  const [outputKey, setOutputKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [confirm, setConfirm] = useState<'delete' | 'discard'>();
  const [changed, setChanged] = useState(false);
  const [height, setHeight] = useState<number>();
  const model = draft ?? run ?? saved;
  const editor = useGraphHistory(draft, focus ?? 0, !!confirm || busy, (value, node, dirty) => {
    setIssue('');
    setDraft(value);
    setFocus(node);
    setChanged(dirty);
    setDirty(dirty);
  });
  async function guard(action: () => void) {
    if (await context.allowDiscard()) action();
  }
  if (flow.run && !recent && saved && archive === undefined)
    return <section className="wf-empty">{t('Loading…')}</section>;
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
  const waiting = new Set<number>();
  results?.forEach((step, i) => {
    if (
      step.status === 'running' &&
      step.runId &&
      scripts.some((s) => s.id === step.script && s.runId === step.runId && s.status === 'waiting')
    )
      waiting.add(i);
  });
  const primary =
    results?.findIndex(
      (s) => s.status === 'failed' || s.status === 'running' || s.status === 'retrying',
    ) ?? -1;
  const fallback =
    waiting.values().next().value ??
    (approval >= 0
      ? approval
      : primary >= 0
        ? primary
        : run?.finishedAt && !draft
          ? steps.length - 1
          : 0);
  const index = focus !== undefined && steps[focus] ? focus : fallback;
  const attempt = pinned?.node === index ? pinned.attempt : undefined;
  function inspect(node: number, attempt?: number) {
    void guard(() => {
      setFocus(node);
      setPinned(attempt ? { node, attempt } : undefined);
      // Selecting a timed attempt always returns to its Output tab.
      setOutputKey((k) => k + 1);
    });
  }
  const step = steps[index],
    result = results?.[index];
  const script = (id: string) => scripts.find((s) => s.id === id);
  const names = steps.map(
    (s, i) =>
      results?.[i].name ??
      script(s.script)?.name ??
      t(s.script ? 'Script not found' : 'Choose a script'),
  );
  const missing = saved?.steps.some((s) => !script(s.script));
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
    editor.record(patch.name !== undefined);
    setDirty(true);
    setChanged(true);
    setDraft({ ...draft, ...patch });
  }
  function change(patch: Partial<WorkflowStep>) {
    update({ steps: steps.map((s, i) => (i === index ? { ...s, ...patch } : s)) });
  }
  function applyTemplate(key: string) {
    // Leave nodes unbound. The user must choose what each one runs.
    const first = newStep('', 0);
    const steps =
      key === 'join'
        ? [first, newStep('', 0), { ...newStep('', 0), after: [1, 2] }]
        : key === 'approval'
          ? [first, { ...newStep('', 1), confirm: true }]
          : [first, newStep('', 1), newStep('', 2)];
    update({ steps });
    setFocus(0);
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
    editor.reset();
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
        editor.reset();
        setDraft(undefined);
        setChanged(false);
        select({ plan: id, node: index });
      }
    } catch (e) {
      setIssue(describe(e, t));
    }
  }
  async function start() {
    if (!saved || !(await context.allowDiscard())) return;
    setBusy(true);
    try {
      await startWorkflow(saved);
    } finally {
      setBusy(false);
    }
  }
  const canAdd = steps.length < stepLimit && !!scripts.length;
  const prompt = issue || (!draft && missing ? t('Script not found') : '');
  const current = script(step.script);
  const openRun = (id: string) => {
    setPage('Graph');
    setFocus(undefined);
    select({ plan: flow.plan, run: id });
  };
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
              onBlur={editor.finishNaming}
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
                  onClick={() =>
                    guard(() => {
                      editor.reset();
                      setPage('Graph');
                      setDraft(saved);
                      setFocus(Math.min(index, saved.steps.length - 1));
                      setIssue('');
                    })
                  }
                >
                  {t('Edit')}
                </button>
                <button
                  className="wf-delete"
                  title={t('Delete')}
                  aria-label={t('Delete')}
                  disabled={busy || !!active}
                  onClick={() => guard(() => setConfirm('delete'))}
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
                <button className="primary wf-start" disabled={busy || missing} onClick={start}>
                  ▶ {t('Run workflow')}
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
                ? t(
                    'Stored workflow history will be deleted. Scripts and their logs will stay in the library.',
                  )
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
      {!draft && (saved || run) && (
        <nav className="wf-tabs" aria-label={t('Workflows')}>
          {(['Graph', 'Timeline', 'Statistics', 'History'] as const)
            .filter((item) => item === 'Graph' || (item === 'Timeline' ? !!run : !!saved))
            .map((item) => (
              <button
                key={item}
                data-view={item}
                className={page === item ? 'active' : ''}
                onClick={() => {
                  if (page === item) return;
                  if (showingRun && (item === 'Graph' || item === 'Timeline')) setPage(item);
                  else void guard(() => setPage(item));
                }}
              >
                {t(item)}
              </button>
            ))}
        </nav>
      )}
      {!showingRun && saved && !draft ? (
        history ? (
          <Runs
            workflow
            history={history}
            showHistory={page === 'History'}
            language={snap.preferences.language}
            t={t}
            selected=""
            select={() => {}}
            open={openRun}
            log={null}
          />
        ) : (
          <section className="wf-empty">{t('Loading…')}</section>
        )
      ) : (
        <div className="wf-workspace" inert={!!confirm || busy}>
          <div className="wf-row wf-bar">
            {draft ? (
              <>
                {flow.create &&
                  !flow.template &&
                  steps.length === 1 &&
                  step.script === scripts[0]?.id &&
                  !step.confirm &&
                  !step.retries && (
                    <select
                      className="wf-template"
                      aria-label={t('Start from a template')}
                      value=""
                      onChange={(e) => applyTemplate(e.target.value)}
                    >
                      <option disabled value="">
                        {t('Start from a template')}
                      </option>
                      <option value="sequence">{t('Three steps in sequence')}</option>
                      <option value="join">{t('Parallel branches and join')}</option>
                      <option value="approval">{t('Check and approve')}</option>
                    </select>
                  )}
                {flow.template && (
                  <small className="muted">{t('The new workflow uses the same scripts.')}</small>
                )}
                <span className="wf-undo-group">
                  <button
                    className="wf-undo"
                    title={t('Undo') + ' · Ctrl+Z'}
                    aria-label={t('Undo')}
                    disabled={!editor.canUndo}
                    onClick={editor.undo}
                  >
                    <Glyph name="undo" size={16} />
                  </button>
                  <button
                    className="wf-redo"
                    title={t('Redo') + ' · Ctrl+Shift+Z'}
                    aria-label={t('Redo')}
                    disabled={!editor.canRedo}
                    onClick={editor.redo}
                  >
                    <Glyph name="redo" size={16} />
                  </button>
                </span>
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
                    aria-label={t('Workflow history')}
                    value={run?.id ?? ''}
                    onChange={(e) => {
                      const id = e.target.value;
                      void guard(() =>
                        select({
                          plan: flow.plan,
                          run: id || undefined,
                          ...(id && page === 'Timeline' ? { timeline: true } : {}),
                        }),
                      );
                    }}
                  >
                    {saved && <option value="">{t('Definition')}</option>}
                    <optgroup label={t('Workflow history')}>
                      {records.map((r) => (
                        <option key={r.id} value={r.id}>
                          {t('Started')} ·{' '}
                          {new Date(r.startedAt).toLocaleString(snap.preferences.language)} ·{' '}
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
                    onClick={() =>
                      guard(() => {
                        setFocus(undefined);
                        void submit({ action: 'approveStep', id: run.id, step: approval + 1 });
                      })
                    }
                  >
                    {t('Approve')} #{approval + 1} · {names[approval]}
                  </button>
                )}
              </>
            )}
          </div>
          {page === 'Timeline' && run && !draft ? (
            <Timeline
              {...{ run, scripts, t, clock, waiting }}
              selected={index}
              pinned={attempt}
              select={inspect}
            />
          ) : (
            <WorkflowGraph
              waiting={waiting}
              t={t}
              steps={steps}
              names={names}
              results={results}
              selected={index}
              select={(node) => {
                if (draft || node === index) setFocus(node);
                else
                  void guard(() => {
                    setPinned(undefined);
                    setFocus(node);
                  });
              }}
              connect={draft ? connect : undefined}
            />
          )}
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
            className={'wf-inspector' + (draft ? ' editing' : ' script-pane')}
            onClickCapture={() => {
              if (!draft) setFocus(index);
            }}
            onKeyDownCapture={() => {
              if (!draft) setFocus(index);
            }}
            style={height ? { flexBasis: height } : undefined}
          >
            {draft && (
              <div className="wf-row wf-caption">
                <strong title={names[index]}>
                  #{index + 1} · {names[index]}
                </strong>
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
            )}
            {draft ? (
              <div className="wf-fields">
                <div className="wf-row">
                  <label className="wf-script">
                    {t('Script')}
                    <select
                      value={step.script}
                      onChange={(e) => change({ script: e.target.value })}
                    >
                      {!script(step.script) && (
                        <option disabled value={step.script}>
                          {t(step.script ? 'Script not found' : 'Choose a script')}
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
            ) : current ? (
              <ScriptPane
                key={reset + ':' + index + ':' + current.id + ':' + outputKey}
                {...context}
                pinned={attempt}
                setPinned={(value) =>
                  setPinned(value ? { node: index, attempt: value } : undefined)
                }
                current={current}
                node={index + 1}
                step={result}
              />
            ) : (
              <div className="wf-empty">{t('Script not found')}</div>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
