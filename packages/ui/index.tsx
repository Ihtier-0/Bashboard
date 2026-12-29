import { RunForm } from './Parameters.tsx';
import { Upgrade } from './Upgrade.tsx';
import { ScriptPane } from './ScriptPane.tsx';
import { Console } from './Console.tsx';
import { Logo, DeleteDialog } from './Dialogs.tsx';
import type { Workflow, StepInput } from '../core/workflow.ts';
import { DiscoveryDialog } from './Discovery.tsx';
import type { Discovery } from '../core/model.ts';
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { AutomationDialog, ruleName } from './Automation.tsx';
import type { RuleTarget } from '../core/model.ts';
import './automation.css';
import { FolderDialog } from './FolderDialog.tsx';
import { CategoryActions } from './CategoryActions.tsx';
import { Processes } from './Processes.tsx';
import { Workflows } from './Workflows.tsx';
import { Settings } from './Dialogs.tsx';
import { Profiles } from './Profiles.tsx';
import './profiles.css';
import { Library } from './Library.tsx';
import type { Destination, LibraryDialog, FlowSelection } from './navigation.ts';
import './sidebar.css';
import { ScriptForm } from './ScriptForm.tsx';
import { useAppearance } from './theme.ts';
import { translate, describe } from './i18n.ts';
import { applyChange, definition, updateTaskLog } from '../core/model.ts';
import type {
  AgentUpdate,
  DeletePrompt,
  Change,
  Request,
  Reply,
  Snapshot,
  Script,
  ScriptView,
} from '../core/model.ts';
declare global {
  interface Window {
    bashboard?: {
      onDelete: (fn: (prompt: DeletePrompt) => void) => () => void;
      decide: (token: string, choice: boolean) => void;
      request: (r: Request) => Promise<Reply>;
      subscribe: (fn: (s: Change) => void) => () => void;
    };
  }
}
declare const acquireVsCodeApi: () => { postMessage: (v: unknown) => void };
const api = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
const sidebar = !!api && document.body.dataset.view === 'sidebar';
let messageId = 0;
const pending = new Map<number, (r: Reply) => void>();
const subscribers = new Set<(s: Change) => void>();
window.addEventListener('message', (e) => {
  const m = e.data;
  if (m?.change) subscribers.forEach((fn) => fn(m.change));
  if (typeof m?.id === 'number' && m.reply) {
    pending.get(m.id)?.(m.reply);
    pending.delete(m.id);
  }
});
function request(r: Request): Promise<Reply> {
  if (window.bashboard) return window.bashboard.request(r);
  return new Promise((resolve) => {
    if (!api) {
      resolve({ ok: false, error: 'No host connected' });
      return;
    }
    const id = ++messageId;
    pending.set(id, resolve);
    api.postMessage({ id, request: r });
    setTimeout(() => {
      if (pending.delete(id)) resolve({ ok: false, error: 'Host request timed out' });
    }, 60000);
  });
}
const isRunning = (s: ScriptView) => s.status === 'running' || s.status === 'waiting';
const empty = (): Script => ({
  id: '',
  name: '',
  path: '',
  args: [],
  cwd: '',
  shell: 'bash',
  category: '',
  env: {},
});
function subscribe(listener: (change: Change) => void) {
  if (window.bashboard) return window.bashboard.subscribe(listener);
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}
function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null),
    [selected, setSelected] = useState(''),
    [dirtyId, setDirtyId] = useState(''),
    [reset, setReset] = useState(0),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [draft, setDraft] = useState<Script | null>(null),
    [clock, setClock] = useState(Date.now()),
    [width, setWidth] = useState(300);
  const [launch, setLaunch] = useState<{
    script: Script;
    action: 'run' | 'copy' | 'restart';
    runId?: string;
  }>();
  const [update, setUpdate] = useState<AgentUpdate>();
  const [retrying, setRetrying] = useState(false);
  const [deletion, setDeletion] = useState<DeletePrompt | null>(null);
  const [external, setExternal] = useState(false);
  const [sideFlow, setSideFlow] = useState<string>();
  const [flow, setFlow] = useState<FlowSelection>();
  const [flowDirty, setFlowDirty] = useState(false);
  const [dialog, setDialog] = useState<LibraryDialog>();
  const [manageProfiles, setManageProfiles] = useState(false);
  const [selectedRule, setSelectedRule] = useState<RuleTarget>();
  const [initialSource, setInitialSource] = useState('');
  const [destination, setDestination] = useState<Destination>();
  useEffect(() => {
    if (window.bashboard) return window.bashboard.onDelete(setDeletion);
    const receive = (e: MessageEvent) => {
      if (sidebar && e.data?.selected) {
        setSideFlow(e.data.selected.workflow);
        setSelected(e.data.selected.script ?? '');
      }
      if (!sidebar && typeof e.data?.libraryVisible === 'boolean')
        setExternal(e.data.libraryVisible);
      if (e.data?.deletion) setDeletion(e.data.deletion);
      if (!sidebar && e.data?.destination) setDestination(e.data.destination);
    };
    window.addEventListener('message', receive);
    api?.postMessage({ ready: true });
    return () => window.removeEventListener('message', receive);
  }, []);
  function decide(choice: boolean) {
    if (!deletion) return;
    const token = deletion.token;
    if (window.bashboard) window.bashboard.decide(token, choice);
    else api?.postMessage({ decision: { token, choice } });
    setDeletion(null);
  }
  const pref = snap?.preferences ?? { theme: 'system', language: update?.language ?? 'en' };
  const t = translate(pref.language);
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [scanning, setScanning] = useState(false);
  async function discover() {
    if (scanning) return;
    setScanning(true);
    try {
      const result = await execute({ action: 'discover' });
      if (result) setDiscovery(result as Discovery);
    } finally {
      setScanning(false);
    }
  }
  const appearance = useAppearance(snap?.preferences ?? update?.review?.themes);
  useEffect(() => {
    document.documentElement.lang = pref.language;
  }, [pref.language]);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(''), 2500);
    return () => clearTimeout(timeout);
  }, [notice]);
  useEffect(() => {
    const onChange = (change: Change) => {
      if (change.kind === 'disconnected') setUpdate(change.update);
      if (change.kind === 'output')
        setUpdate((previous) =>
          previous?.review
            ? { ...previous, review: updateTaskLog(previous.review, change) }
            : previous,
        );
      if (change.kind === 'snapshot') {
        setUpdate(undefined);
        setError('');
      }
      setSnap((value) => applyChange(value, change));
    };
    const unsub = subscribe(onChange);
    void execute({ action: 'snapshot' });
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, []);
  async function execute(r: Request) {
    setError('');
    const reply = await request(r);
    if (!reply.ok) {
      setError(describe(reply.error, t));
      return;
    }
    if (reply.value && typeof reply.value === 'object' && 'scripts' in reply.value)
      setSnap((previous) => previous ?? (reply.value as Snapshot));
    return reply.value === undefined &&
      (r.action === 'open' || r.action === 'openDraft' || r.action === 'copy')
      ? true
      : reply.value;
  }
  const scripts = snap?.scripts || [],
    current = scripts.find((s) => s.id === selected) || scripts[0];
  useEffect(() => {
    if (!sidebar && snap)
      api?.postMessage({
        selected: flow ? { workflow: flow.plan ?? flow.run ?? '' } : { script: current?.id ?? '' },
      });
  }, [current?.id, flow, !!snap]);
  const dirty = !!dirtyId;
  const [forms, setForms] = useState<{
    plan: Workflow;
    queue: { step: number; script: Script }[];
    inputs: StepInput[];
  }>();
  function resetPane() {
    setDirtyId('');
    setReset((n) => n + 1);
  }
  async function startWorkflow(plan: Workflow, inputs?: StepInput[]) {
    if (!inputs) {
      const queue = plan.steps.flatMap((step, i) => {
        const script = scripts.find((s) => s.id === step.script);
        return script?.parameters?.length ? [{ step: i + 1, script: definition(script) }] : [];
      });
      if (queue.length) {
        setForms({ plan, queue, inputs: [] });
        return;
      }
    }
    const run = await execute({
      action: 'runWorkflow',
      id: plan.id,
      revision: plan.revision,
      inputs,
    });
    if (typeof run === 'string') {
      setForms(undefined);
      setFlow((prev) => (prev?.plan === plan.id ? { plan: plan.id, run } : prev));
    }
  }
  async function allowDiscard() {
    return !(dirty || flowDirty) || !!(await execute({ action: 'discard' }));
  }
  async function choose(s: ScriptView) {
    if (!(await allowDiscard())) return false;
    setFlow(undefined);
    setFlowDirty(false);
    setSelected(s.id);
    resetPane();
    return true;
  }
  async function edit(s?: ScriptView, project?: string, template?: string) {
    if (dirty || flowDirty) {
      if (!(await allowDiscard())) return;
      if (flowDirty) setFlow(undefined);
      setFlowDirty(false);
      resetPane();
    }
    setError('');
    const base = template ? scripts.find((r) => r.id === template) : undefined;
    if (template && !base) return setError(t('Script not found'));
    if (base) {
      const source = await execute({ action: 'readSource', id: base.id });
      if (typeof source !== 'string') return;
      const copy = definition(base);
      setInitialSource(source);
      setDraft({
        ...copy,
        id: '',
        name: copy.name + ' ' + t('(copy)'),
        path: '',
        profile: undefined,
        sendEnv: undefined,
        destination: undefined,
        favorite: false,
        env: Object.fromEntries(Object.entries(copy.env).filter(([, v]) => v !== '[hidden]')),
      });
    } else {
      setInitialSource('');
      setDraft(s ? definition(s) : { ...empty(), project });
    }
  }
  async function command(
    action: 'run' | 'stop' | 'clear' | 'copy' | 'open' | 'delete',
    id = current?.id,
    checkedDraft = false,
  ) {
    if (!id) return;
    if (
      (action === 'delete' || action === 'open' || action === 'run') &&
      !checkedDraft &&
      id === dirtyId
    ) {
      if (!(await allowDiscard())) return;
      resetPane();
    }
    const selectedScript = scripts.find((s) => s.id === id);
    if (action === 'run' && flow && selectedScript) {
      setFlow(undefined);
      setSelected(id);
    }
    if ((action === 'run' || action === 'copy') && selectedScript?.parameters?.length) {
      setError('');
      setLaunch({ script: definition(selectedScript), action });
      return;
    }
    if (action === 'run') {
      resetPane();
    }
    const result = await execute({ action, id });
    if (action === 'delete') setDeletion(null);
    if (action === 'copy' && result)
      setNotice(
        t(
          selectedScript?.pty && selectedScript.destination
            ? 'Copied a non-interactive command. Run in Bashboard for PTY input.'
            : 'Copied',
        ),
      );
  }
  async function navigate(target: Destination) {
    if (sidebar) {
      api?.postMessage({ destination: target });
      return;
    }
    if (target.view === 'automation') {
      setError('');
      setSelectedRule(target.target);
      return;
    }
    if (target.view === 'workflow') {
      if (target.flow.template && !snap?.workflows.some((w) => w.id === target.flow.template))
        return setError(t('Workflow changed. Reopen it and try again.'));
      if (
        flowDirty &&
        flow?.plan === target.flow.plan &&
        !target.start &&
        !target.flow.run &&
        !target.flow.create
      )
        return;
      if (!(await allowDiscard())) return;
      resetPane();
      setError('');
      setFlowDirty(false);
      const next = target.flow;
      const plan = snap?.workflows.find((w) => w.id === next.plan);
      const latest =
        plan &&
        snap?.workflowRuns.find(
          (r) =>
            r.workflowId === plan.id &&
            (!r.finishedAt || r.revision === undefined || r.revision === plan.revision),
        );
      setFlow({ ...next, run: next.run ?? latest?.id });
      if (target.start && plan && (!latest || latest.finishedAt)) {
        await startWorkflow(plan);
      }
      return;
    }
    if ('id' in target) {
      const script = scripts.find((s) => s.id === target.id);
      if (!script) return setError(t('Script not found'));
      if (target.view === 'edit') return edit(script);
      if (target.view === 'output' || target.view === 'run') {
        if (
          !(await choose(script)) ||
          target.view === 'output' ||
          isRunning(script) ||
          script.workflowRunId
        )
          return;
      }
      return command(target.view, script.id, target.view === 'run');
    }
    switch (target.view) {
      case 'add':
        return edit(undefined, target.project, target.template);
      case 'discover':
        return discover();
      case 'dashboard':
        return;
      default:
        setDialog(target);
    }
  }
  useEffect(() => {
    if (!destination || !snap) return;
    setDestination(undefined);
    // Keep an open form or confirmation intact when the sidebar reveals its tab.
    if (!document.querySelector('dialog[open]')) void navigate(destination);
  }, [destination, snap]);
  async function reconnect() {
    setRetrying(true);
    if (!update?.review) setUpdate(undefined);
    try {
      await execute({ action: 'reconnect' });
    } finally {
      setRetrying(false);
    }
  }
  if (!snap && update?.review)
    return (
      <Upgrade
        review={update.review}
        t={t}
        retrying={retrying}
        reconnect={reconnect}
        stop={(token) => request({ action: 'stopForUpgrade', token })}
        output={(task) => (
          <Console
            key={task.id}
            t={t}
            tools={<strong>{task.name}</strong>}
            appearance={appearance}
            log={task.log}
          />
        )}
      />
    );
  if (!snap) {
    const message =
      update?.reason === 'busy'
        ? t(
            'Scripts or workflows are still active in the previous version. Wait for them to finish or stop them there, then reconnect.',
          )
        : update?.reason === 'waiting'
          ? t(
              'Close older Bashboard windows and extensions. The old Agent exits after five idle minutes. Bashboard will reconnect automatically.',
            )
          : update?.reason === 'newer'
            ? t('A newer Agent is running. Update Bashboard and reconnect.')
            : error;
    return (
      <main className="welcome connecting">
        <Logo big />
        <h1>
          {update?.reason === 'busy'
            ? t('Agent update paused')
            : update?.reason === 'waiting'
              ? t('Waiting for the previous Agent')
              : 'Bashboard'}
        </h1>
        {message ? (
          <>
            <p role={update?.reason === 'waiting' ? 'status' : 'alert'}>{message}</p>
            <button className="primary" disabled={retrying} onClick={reconnect}>
              {t('Reconnect')}
            </button>
          </>
        ) : (
          <p role="status">{t('Connecting to local agent…')}</p>
        )}
      </main>
    );
  }
  const close = () => setDialog(undefined);
  const context = {
    snap,
    t,
    execute,
    clock,
    appearance,
    request,
    subscribe,
    setError,
    setNotice,
    setDirtyId,
    allowDiscard,
    command,
    edit,
  };
  return (
    <main
      className={external ? 'app external-library' : 'app'}
      style={{ '--sidebar': width + 'px' } as React.CSSProperties}
    >
      {!external && (
        <Library
          {...{
            snap,
            current: flow || sideFlow !== undefined ? undefined : current,
            selectedFlow: sidebar ? sideFlow : (flow?.plan ?? flow?.run),
            t,
            clock,
            execute,
            sidebar,
            navigate,
            stop: (id) => command('stop', id),
            scanning,
          }}
        />
      )}
      {dialog?.view === 'settings' && (
        <Settings
          prefs={snap.preferences}
          rules={
            snap.rules?.length ? (
              <details className="settings-rules">
                <summary>
                  {t('Automatic runs')} · {snap.rules.length}
                </summary>
                {snap.rules.map((rule) => (
                  <button
                    type="button"
                    key={rule.revision}
                    onClick={() => {
                      setError('');
                      setSelectedRule(rule.target);
                    }}
                  >
                    {ruleName(snap, rule.target) ?? t('Item no longer exists')}
                    <small>
                      {rule.schedule.kind === 'daily'
                        ? rule.schedule.time
                        : rule.schedule.kind === 'interval'
                          ? rule.schedule.minutes + ' ' + t('min')
                          : rule.schedule.kind === 'webhook'
                            ? t('Webhook')
                            : t('File change')}
                    </small>
                  </button>
                ))}
              </details>
            ) : undefined
          }
          {...{ t, execute, close }}
          openProfiles={() => {
            setError('');
            setManageProfiles(true);
          }}
        />
      )}
      {selectedRule && (
        <AutomationDialog
          target={selectedRule}
          {...{ snap, t, execute, error }}
          close={() => {
            setSelectedRule(undefined);
            setError('');
          }}
        />
      )}
      {manageProfiles && (
        <Profiles
          {...{ snap, t, execute, error }}
          close={() => {
            setManageProfiles(false);
            setError('');
          }}
        />
      )}
      {dialog?.view === 'transfer' && (
        <FolderDialog
          {...{ snap, t, execute, error }}
          dirty={dirty || flowDirty}
          target={dialog.target}
          close={(message) => {
            close();
            setError('');
            if (message) setNotice(message);
          }}
        />
      )}
      {dialog?.view === 'category' && (
        <CategoryActions
          category={dialog.category}
          scope={dialog.scope}
          snap={snap}
          onExport={() => setDialog({ view: 'transfer', target: { category: dialog.category } })}
          {...{ execute, t, error, close }}
          dirty={dirty || flowDirty}
        />
      )}
      {dialog?.view === 'processes' && !launch && (
        <Processes
          {...{ snap, t, execute, clock, choose, close }}
          restart={(s) => {
            if (!s.runId) return;
            if (s.parameters?.length) {
              setError('');
              setLaunch({ action: 'restart', script: definition(s), runId: s.runId });
            } else void execute({ action: 'restart', id: s.id, runId: s.runId });
          }}
        />
      )}
      {!external && !sidebar && (
        <div
          role="separator"
          aria-orientation="vertical"
          className="splitter"
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              setWidth(Math.min(window.innerWidth - 380, Math.max(240, e.clientX)));
          }}
        />
      )}
      {deletion && <DeleteDialog key={deletion.token} prompt={deletion} t={t} decide={decide} />}
      {discovery && (
        <DiscoveryDialog
          report={discovery}
          t={t}
          execute={execute}
          error={error}
          close={(count) => {
            setDiscovery(null);
            setError('');
            if (typeof count === 'number') setNotice(t('Imported') + ' · ' + count);
          }}
        />
      )}
      {sidebar ? (
        error && (
          <div className="error" role="alert">
            {error}
            <button onClick={() => setError('')}>×</button>
          </div>
        )
      ) : (
        <article className={flow ? 'flow-page' : undefined}>
          {error && !draft && !launch && !forms && (
            <div role="alert" className="error">
              {error}
              <button onClick={() => setError('')}>×</button>
            </div>
          )}
          {notice && (
            <div className="notice" role="status">
              {notice}
            </div>
          )}
          {flow ? (
            <Workflows
              key={JSON.stringify(flow)}
              {...{ flow, snap, t, execute, clock }}
              setDirty={setFlowDirty}
              select={(next) => {
                setFlow(next);
                setFlowDirty(false);
                setError('');
              }}
              context={context}
              reset={reset}
              startWorkflow={startWorkflow}
            />
          ) : current ? (
            <ScriptPane key={current.id + ':' + reset} {...context} current={current} />
          ) : (
            <div className="welcome">
              <Logo big />
              <h1>{t('Your scripts, in one place.')}</h1>
              <p className="muted">
                {t('Run commands and see output, execution history and statistics.')}
              </p>
              <button className="primary" onClick={() => edit()}>
                {t('Add script')}
              </button>
            </div>
          )}
          {!flow && (
            <div className="config muted" title={snap.configPath}>
              {document.body.dataset.remote && document.body.dataset.remote + ' · '}
              {snap.configPath}
              {!snap.waitingDetection ? ' · ' + t('Manual stdin') : ''}
            </div>
          )}
        </article>
      )}
      {forms && (
        <RunForm
          key={forms.queue[0].step}
          script={forms.queue[0].script}
          action="run"
          {...{ t, execute, error }}
          close={() => {
            setForms(undefined);
            setError('');
          }}
          group={{
            title: forms.plan.name + ' · #' + forms.queue[0].step,
            button: t(forms.queue.length === 1 ? 'Run workflow' : 'Next'),
            submit: async (values) => {
              const [head, ...queue] = forms.queue;
              const inputs = [...forms.inputs, { step: head.step, previous: head.script, values }];
              if (queue.length) setForms({ ...forms, queue, inputs });
              else await startWorkflow(forms.plan, inputs);
            },
          }}
        />
      )}
      {launch && (
        <RunForm
          {...launch}
          {...{ t, execute, error }}
          close={(done) => {
            if (done && launch.action === 'copy')
              setNotice(
                t(
                  launch.script.pty && launch.script.destination
                    ? 'Copied a non-interactive command. Run in Bashboard for PTY input.'
                    : 'Copied',
                ),
              );
            if (done && launch.action === 'run') {
              resetPane();
            }
            setLaunch(undefined);
            setError('');
          }}
        />
      )}
      {draft && (
        <ScriptForm
          {...{ snap, initialSource }}
          platform={snap.platform}
          initial={draft}
          {...{ t, appearance, execute, error }}
          close={(id) => {
            setDraft(null);
            setError('');
            if (id) {
              if (!flow || id !== draft.id) {
                setFlow(undefined);
                setFlowDirty(false);
                setSelected(id);
              }
              resetPane();
            }
          }}
        />
      )}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
