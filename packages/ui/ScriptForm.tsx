import { ParameterEditor, NumberArrows } from './Parameters.tsx';
import { Glyph } from './Dialogs.tsx';
import { Profiles } from './Profiles.tsx';
import { TemplateSelect } from './Templates.tsx';
import type { Snapshot } from '../core/model.ts';
import { definitions, environmentOnly } from '../core/parameters.ts';
import type { Appearance } from './theme.ts';
import React, { useEffect, useRef, useState } from 'react';
import { Editor } from './Editor.tsx';
import {
  joinArgs,
  splitArgs,
  type Script,
  isRemoteShell,
  supportsPortCheck,
  portOptions,
} from '../core/model.ts';
import { describe, type Execute, type T } from './i18n.ts';
interface Props {
  initial: Script;
  initialSource?: string;
  snap: Snapshot;
  platform: string;
  appearance: Appearance;
  t: T;
  execute: Execute;
  error: string;
  close: (id?: string) => void;
}
const shells = [
  'bash',
  'sh',
  'zsh',
  'wsl',
  'ssh-sh',
  'docker-sh',
  'pwsh',
  'powershell',
  'cmd',
  'python',
  'python3',
  'node',
  'direct',
];
export function ScriptForm({
  initial,
  initialSource = '',
  snap,
  appearance,
  t,
  execute,
  error,
  close,
  platform,
}: Props) {
  const [profiles, setProfiles] = useState(false);
  const [draft, setDraft] = useState(initial),
    [args, setArgs] = useState(joinArgs(initial.args)),
    [env, setEnv] = useState(JSON.stringify(initial.env, null, 2));
  const [body, setBody] = useState(initialSource),
    [original, setOriginal] = useState<string | null>(null),
    [loaded, setLoaded] = useState(initial.path);
  const [busy, setBusy] = useState(!!initial.id),
    [issue, setIssue] = useState('');
  const ref = useRef<HTMLDialogElement>(null);
  const localShell = useRef(initial.shell === 'bash' ? 'bash' : 'sh');
  if (draft.shell === 'bash' || draft.shell === 'sh') localShell.current = draft.shell;
  const patch = (change: Partial<Script>) =>
    setDraft((d) => ({
      ...d,
      ...change,
      ...(change.shell && !supportsPortCheck(change.shell) ? { portCheck: undefined } : {}),
    }));
  const check = draft.portCheck;
  useEffect(() => {
    ref.current?.showModal();
    if (initial.id)
      void execute({ action: 'readSource', id: initial.id }).then((result) => {
        if (typeof result === 'string') {
          setBody(result);
          setOriginal(result);
        }
        setBusy(false);
      });
  }, []);
  const dirty = body !== (original ?? '');
  const changed =
    dirty ||
    args !== joinArgs(initial.args) ||
    env !== JSON.stringify(initial.env, null, 2) ||
    JSON.stringify(draft) !== JSON.stringify(initial);
  async function cancel() {
    if (!changed || (await execute({ action: 'discard' }))) close();
  }
  async function load(path: string) {
    if (busy) return;
    setIssue('');
    if (path === loaded) return true;
    setBusy(true);
    try {
      const result = path ? await execute({ action: 'readDraft', path }) : null;
      if (result === undefined) return false;
      if (typeof result === 'string') {
        if (dirty && !(await execute({ action: 'discard' }))) {
          patch({ path: loaded });
          return false;
        }
        setBody(result);
        setOriginal(result);
      } else setOriginal(null);
      setLoaded(path);
      patch({ path });
      return true;
    } finally {
      setBusy(false);
    }
  }
  async function browse() {
    const file = await execute({ action: 'pickFile' });
    if (typeof file !== 'string') return;
    if (await load(file)) {
      const name = file
        .split(/[\\/]/)
        .pop()!
        .replace(/\.[^.]+$/, '');
      if (!draft.name.trim()) patch({ name });
      if (!initial.id && draft.shell === 'bash') {
        const ext = file.split('.').pop()!.toLowerCase();
        const shell: Record<string, string> = {
          ps1: platform === 'win32' ? 'powershell' : 'pwsh',
          cmd: 'cmd',
          bat: 'cmd',
          js: 'node',
          mjs: 'node',
          cjs: 'node',
          py: 'python',
        };
        if (shell[ext]) patch({ shell: shell[ext] });
      }
    }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setIssue('');
    if (busy) return;
    const path = draft.path.trim();
    if (path !== loaded) {
      await load(path);
      return;
    }
    if (!path && !body.trim()) {
      setIssue(t('Specify a file path or type the script content.'));
      return;
    }
    try {
      const variables = JSON.parse(env || '{}');
      if (
        !variables ||
        typeof variables !== 'object' ||
        Array.isArray(variables) ||
        Object.values(variables).some((v) => typeof v !== 'string')
      )
        throw new Error(t('Enter an object with string values.'));
      const script = { ...draft, path, args: splitArgs(args), env: variables };
      portOptions(script);
      const parameters = definitions(
        draft.parameters?.map((f) => ({
          ...f,
          target: environmentOnly(script) ? 'env' : f.target,
          ...(f.type === 'select'
            ? { choices: f.choices?.map((choice) => choice.trim()).filter(Boolean) }
            : {}),
        })),
        script,
      );
      if (parameters.length) script.parameters = parameters;
      else delete script.parameters;
      setBusy(true);
      const id = await execute({
        action: 'save',
        script,
        previous: initial.id ? initial : undefined,
        content:
          dirty || (original === null && (!initial.id || path !== initial.path))
            ? { value: body, original }
            : undefined,
      });
      if (typeof id === 'string') close(id);
    } catch (e) {
      setIssue(describe(e, t));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="dialog script-form"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        void cancel();
      }}
    >
      <form onSubmit={submit}>
        <header>
          <h2>{initial.id ? t('Edit script') : t('New script')}</h2>
          <button type="button" aria-label={t('Close')} onClick={cancel}>
            ×
          </button>
        </header>
        {(issue || error) && (
          <div className="error" role="alert">
            {issue || error}
          </div>
        )}
        {!initial.id && !draft.path && !initialSource && (
          <TemplateSelect
            t={t}
            available={!body.trim()}
            apply={(shell, code) => {
              patch({
                shell,
                destination: undefined,
                sendEnv: undefined,
                pty: isRemoteShell(shell) || undefined,
              });
              setBody(code);
            }}
          />
        )}
        <div className="pair">
          <label>
            {t('Name')}
            <input
              name="name"
              required
              autoFocus
              value={draft.name}
              onChange={(e) => patch({ name: e.target.value })}
            />
          </label>
          <label>
            {t('Category')}
            <input value={draft.category} onChange={(e) => patch({ category: e.target.value })} />
          </label>
        </div>
        <label>
          {t('File (optional)')}
          <div className="field-row">
            <input
              name="path"
              value={draft.path}
              placeholder={t('Leave blank to store in SQLite')}
              onChange={(e) => patch({ path: e.target.value })}
              onBlur={(e) => {
                if (!e.relatedTarget?.closest('.path-browse')) void load(draft.path.trim());
              }}
            />
            <button className="path-browse" type="button" disabled={busy} onClick={browse}>
              {t('Browse')}
            </button>
          </div>
        </label>
        <div className="pair">
          <label>
            {t('Interpreter')}
            <input
              name="shell"
              list="shells"
              required
              value={draft.shell}
              onChange={(e) =>
                patch({
                  shell: e.target.value,
                  destination: undefined,
                  sendEnv: undefined,
                  ...(isRemoteShell(e.target.value) && !isRemoteShell(draft.shell)
                    ? { pty: true }
                    : {}),
                })
              }
            />
            <datalist id="shells">
              {shells.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </label>
          <label>
            {t('Arguments')}
            <input
              name="args"
              value={args}
              placeholder={'--name "Jane Doe"'}
              onChange={(e) => setArgs(e.target.value)}
            />
          </label>
        </div>
        {(['sh', 'bash'].includes(draft.shell) || isRemoteShell(draft.shell)) && (
          <div className="pair">
            <label>
              {t('Run on')}
              <select
                name="transport"
                value={isRemoteShell(draft.shell) ? draft.shell : 'local'}
                onChange={(e) =>
                  patch({
                    shell: e.target.value === 'local' ? localShell.current : e.target.value,
                    ...(e.target.value !== 'local' && !isRemoteShell(draft.shell)
                      ? { pty: true }
                      : {}),
                    destination: undefined,
                    sendEnv: undefined,
                  })
                }
              >
                <option value="local">{t('Agent host')}</option>
                <option value="ssh-sh">SSH · sh</option>
                <option value="docker-sh">Docker · sh</option>
              </select>
            </label>
            {isRemoteShell(draft.shell) && (
              <label>
                {draft.shell === 'ssh-sh' ? t('SSH host alias') : t('Running container')}
                <input
                  name="destination"
                  required
                  maxLength={255}
                  value={draft.destination ?? ''}
                  placeholder={draft.shell === 'ssh-sh' ? 'user@host' : 'my-container'}
                  onChange={(e) => patch({ destination: e.target.value, sendEnv: undefined })}
                />
              </label>
            )}
          </div>
        )}
        <label className="pty-option">
          <input
            type="checkbox"
            name="pty"
            checked={!!draft.pty}
            onChange={(e) => patch({ pty: e.target.checked || undefined })}
          />
          <span>
            <strong>{t('Interactive terminal')} (PTY)</strong>
            <small>
              {draft.pty
                ? t(
                    'Keys go directly to the program. Output and errors share a log. The program may echo your input.',
                  )
                : t('Pipes send one line at a time and detect waiting for input on Linux.')}
            </small>
          </span>
        </label>
        {isRemoteShell(draft.shell) && (
          <>
            <small className="muted">
              {draft.pty
                ? t(
                    'The target needs sh, stty, head and base64. Stop disconnects the client and may leave remote processes running.',
                  )
                : t(
                    'The local client sends this script to sh over stdin. Interactive input is unavailable. Stop disconnects the client and may leave remote processes running.',
                  )}
            </small>
            <label className="forward-env">
              <input
                type="checkbox"
                checked={!!draft.sendEnv}
                onChange={(e) => patch({ sendEnv: e.target.checked || undefined })}
              />
              {t('Send configured variables, including secrets and workflow outputs')}
            </label>
          </>
        )}
        <label>
          {isRemoteShell(draft.shell) ? t('Local working directory') : t('Working directory')}
          <div className="field-row">
            <input
              value={draft.cwd}
              placeholder={t('Default folder')}
              onChange={(e) => patch({ cwd: e.target.value })}
            />
            <button
              type="button"
              onClick={async () => {
                const cwd = await execute({ action: 'pickDirectory' });
                if (typeof cwd === 'string') patch({ cwd });
              }}
            >
              {t('Browse')}
            </button>
          </div>
        </label>
        <ParameterEditor script={draft} change={(parameters) => patch({ parameters })} t={t} />
        {supportsPortCheck(draft.shell) && (
          <details className="scope-editor port-editor" open={!!initial.portCheck}>
            <summary>
              {t('Port check')}
              {check ? ' · ' + check.protocol + ' ' + (check.port || '…') : ''}
            </summary>
            <label className="port-toggle">
              <input
                type="checkbox"
                name="checkPort"
                checked={!!check}
                onChange={(e) =>
                  patch({
                    portCheck: e.target.checked
                      ? { protocol: 'TCP', port: 3000, graceSeconds: 15 }
                      : undefined,
                  })
                }
              />
              {t('Check a port in Processes')}
            </label>
            {check && (
              <>
                <div className="port-fields">
                  <div>
                    <label htmlFor="protocol">{t('Protocol')}</label>
                    <div className="setting-field">
                      <select
                        id="protocol"
                        name="protocol"
                        value={check.protocol}
                        onChange={(e) =>
                          patch({
                            portCheck: {
                              ...check,
                              protocol: e.target.value === 'UDP' ? 'UDP' : 'TCP',
                            },
                          })
                        }
                      >
                        <option>TCP</option>
                        <option>UDP</option>
                      </select>
                      <span className="field-arrows language-arrow" aria-hidden="true">
                        <Glyph name="down" size={16} />
                      </span>
                    </div>
                  </div>
                  {(
                    [
                      ['port', 'checkPortNumber', t('Port'), 1, 65535],
                      ['graceSeconds', 'graceSeconds', t('Startup grace (s)'), 0, 600],
                    ] as const
                  ).map(([field, name, label, min, max]) => {
                    const value = Number.isFinite(check[field]) ? String(check[field]) : '';
                    const change = (v: string) =>
                      patch({ portCheck: { ...check, [field]: v === '' ? NaN : Number(v) } });
                    return (
                      <div key={field}>
                        <label htmlFor={name}>{label}</label>
                        <div className="setting-field">
                          <input
                            id={name}
                            name={name}
                            type="number"
                            min={min}
                            max={max}
                            step={1}
                            required
                            value={value}
                            onChange={(e) => change(e.target.value)}
                          />
                          <NumberArrows {...{ t, label, min, max, value, change }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
                <small>
                  {t(
                    'Checks whether this process or a child owns the port on the Agent host. Sends no network requests. A missing port does not stop the run.',
                  )}
                </small>
              </>
            )}
          </details>
        )}
        <details className="scope-editor" open={!!initial.project || !!initial.profile}>
          <summary>{t('Project and environment')}</summary>
          <label>
            {t('Project folder')}
            <div className="field-row">
              <input
                name="project"
                placeholder={t('Global')}
                value={draft.project ?? ''}
                onChange={(e) => patch({ project: e.target.value || undefined })}
              />
              <button
                type="button"
                onClick={async () => {
                  const project = await execute({ action: 'pickDirectory' });
                  if (typeof project === 'string') patch({ project });
                }}
              >
                {t('Browse')}
              </button>
              {draft.project && (
                <button type="button" onClick={() => patch({ project: undefined })}>
                  {t('Global')}
                </button>
              )}
            </div>
          </label>
          {document.body.classList.contains('vscode') && (
            <button
              type="button"
              className="bare"
              onClick={async () => {
                const project = await execute({ action: 'pickWorkspace' });
                if (typeof project === 'string') patch({ project });
              }}
            >
              {t('Use workspace folder')}
            </button>
          )}
          <label>
            {t('Environment profile')}
            <div className="field-row">
              <select
                name="profile"
                value={draft.profile ?? ''}
                onChange={(e) => patch({ profile: e.target.value || undefined })}
              >
                <option value="">{t('No profile')}</option>
                {draft.profile && !snap.profiles?.some((p) => p.id === draft.profile) && (
                  <option value={draft.profile} disabled>
                    {t('Environment profile not found.')}
                  </option>
                )}
                {snap.profiles?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.missing.length ? ' · ' + t('Input required') : ''}
                  </option>
                ))}
              </select>
              <button type="button" className="manage-profiles" onClick={() => setProfiles(true)}>
                {t('Manage')}
              </button>
            </div>
          </label>
          <label>
            {t('Use JSON for environment variables. Reference secrets with ${env:NAME}.')}
            <textarea rows={3} value={env} onChange={(e) => setEnv(e.target.value)} />
          </label>
        </details>
        <div className="field-row editor-header">
          <strong>{t('Content')}</strong>
          <span className="muted">{!draft.path ? t('Stored in SQLite') : ''}</span>
          <span className="spacer" />
          <button
            type="button"
            disabled={busy || original === null}
            onClick={async () => {
              if (changed && !(await execute({ action: 'discard' }))) return;
              const opened = await execute(
                loaded ? { action: 'openDraft', path: loaded } : { action: 'open', id: initial.id },
              );
              if (opened) close();
            }}
          >
            {t('Open file')}
          </button>
        </div>
        <Editor
          appearance={appearance}
          shell={draft.shell}
          path={draft.path}
          readOnly={busy}
          value={body}
          onChange={setBody}
        />
        <div className="dialog-actions">
          <button type="button" onClick={cancel}>
            {t('Cancel')}
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {t('Save script')}
          </button>
        </div>
      </form>
      {profiles && (
        <Profiles
          {...{ snap, t, execute, error }}
          close={(id) => {
            setProfiles(false);
            if (id) patch({ profile: id });
          }}
        />
      )}
    </dialog>
  );
}
