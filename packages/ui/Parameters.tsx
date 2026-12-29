import React, { useEffect, useState } from 'react';
import { type Script, joinArgs } from '../core/model.ts';
import {
  envName,
  environmentOnly,
  initialValues,
  parameterLimit,
  parameterTypes,
  problem,
  type CommandPreview,
  type Parameter,
  type ParameterType,
  type Values,
} from '../core/parameters.ts';
import { useModal, Glyph } from './Dialogs.tsx';
import { describe, type Execute, type T } from './i18n.ts';
import './parameters.css';

const names = {
  string: 'Text',
  number: 'Number',
  boolean: 'Checkbox',
  select: 'Choice',
  path: 'Path',
  secret: 'Secret',
} as const;

export function ParameterEditor({
  script,
  change,
  t,
}: {
  script: Script;
  change: (fields: Parameter[]) => void;
  t: T;
}) {
  const [detail, setDetail] = useState(0);
  const fields = script.parameters ?? [];
  const restricted = environmentOnly(script);
  function patch(index: number, delta: Partial<Parameter>) {
    change(fields.map((f, i) => (i === index ? { ...f, ...delta } : f)));
  }
  function move(index: number, to: number) {
    const next = fields.slice();
    next.splice(to, 0, ...next.splice(index, 1));
    change(next);
    setDetail(to);
  }
  function add() {
    let i = fields.length + 1;
    while (fields.some((f) => f.key.toLowerCase() === 'value' + i)) i++;
    change([
      ...fields,
      { key: 'value' + i, type: 'string', target: restricted ? 'env' : 'arg', required: true },
    ]);
    setDetail(fields.length);
  }
  return (
    <details className="param-editor">
      <summary>
        {t('Run parameters')}
        {fields.length ? ' · ' + fields.length : ''}
      </summary>
      <p className="muted">
        {restricted
          ? t('This runner accepts parameters through the environment only.')
          : t(
              'Arguments follow the fixed arguments in the order shown. Empty arguments keep their position.',
            )}
      </p>
      {fields.map((f, i) => {
        const fixed = restricted || f.type === 'secret';
        const open = i === detail;
        return (
          <section key={i} className="param-row">
            <div className="param-top">
              <button
                type="button"
                className="param-expand"
                aria-expanded={open}
                onClick={() => setDetail(open ? -1 : i)}
              >
                <span className="param-caret">
                  <Glyph name="down" size={15} />
                </span>
                <strong>
                  {i + 1} · {f.label || f.key || t('Name')}
                </strong>
                <small>{t(names[f.type])}</small>
              </button>
              <button
                type="button"
                disabled={!i}
                aria-label={t('Move up')}
                onClick={() => move(i, i - 1)}
              >
                <Glyph name="up" size={16} />
              </button>
              <button
                type="button"
                disabled={i === fields.length - 1}
                aria-label={t('Move down')}
                onClick={() => move(i, i + 1)}
              >
                <Glyph name="down" size={16} />
              </button>
              <button
                type="button"
                aria-label={t('Remove parameter')}
                onClick={() => {
                  change(fields.filter((_, n) => n !== i));
                  setDetail(Math.max(0, i - 1));
                }}
              >
                <Glyph name="delete" size={16} />
              </button>
            </div>
            {open && (
              <div className="param-grid">
                <label>
                  {t('Key')}
                  <input
                    className="param-key"
                    value={f.key}
                    autoComplete="off"
                    maxLength={48}
                    onChange={(e) => patch(i, { key: e.target.value })}
                  />
                </label>
                <label>
                  {t('Label')}
                  <input
                    value={f.label ?? ''}
                    maxLength={100}
                    placeholder={f.key}
                    onChange={(e) => patch(i, { label: e.target.value })}
                  />
                </label>
                <label>
                  {t('Type')}
                  <select
                    className="param-type"
                    value={f.type}
                    onChange={(e) => {
                      const type = e.target.value as ParameterType;
                      const next: Parameter = {
                        key: f.key,
                        label: f.label,
                        type,
                        target: type === 'secret' || restricted ? 'env' : f.target,
                        required: f.required,
                      };
                      if (type === 'select') next.choices = [];
                      change(fields.map((p, n) => (n === i ? next : p)));
                    }}
                  >
                    {parameterTypes.map((type) => (
                      <option key={type} value={type}>
                        {t(names[type])}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('Pass as')}
                  <select
                    disabled={fixed}
                    value={fixed ? 'env' : f.target}
                    onChange={(e) => patch(i, { target: e.target.value as Parameter['target'] })}
                  >
                    <option value="arg">{t('Argument')}</option>
                    <option value="env">{t('Environment variable')}</option>
                  </select>
                </label>
                {(fixed || f.target === 'env') && (
                  <code className="param-wide">{envName(f.key)}</code>
                )}
                {f.type === 'select' && (
                  <label className="param-wide">
                    {t('Choices, one per line')}
                    <textarea
                      value={f.choices?.join('\n') ?? ''}
                      onChange={(e) => patch(i, { choices: e.target.value.split('\n') })}
                    />
                  </label>
                )}
                {f.type === 'number' &&
                  (['min', 'max'] as const).map((bound) => (
                    <label key={bound}>
                      {bound === 'min' ? t('Minimum') : t('Maximum')}
                      <input
                        type="number"
                        step="any"
                        value={f[bound] ?? ''}
                        onChange={(e) =>
                          patch(i, {
                            [bound]: e.target.value === '' ? undefined : e.target.valueAsNumber,
                          })
                        }
                      />
                    </label>
                  ))}
                {f.type !== 'secret' && (
                  <label>
                    {t('Default value')}
                    {f.type === 'boolean' || f.type === 'select' ? (
                      <select
                        value={f.defaultValue ?? (f.type === 'boolean' ? 'false' : '')}
                        onChange={(e) => patch(i, { defaultValue: e.target.value })}
                      >
                        {f.type === 'boolean' ? (
                          <>
                            <option value="false">false</option>
                            <option value="true">true</option>
                          </>
                        ) : (
                          <>
                            <option value="">—</option>
                            {f.choices?.map((c, n) => (
                              <option key={n} value={c}>
                                {c}
                              </option>
                            ))}
                          </>
                        )}
                      </select>
                    ) : (
                      <input
                        className="param-default"
                        type={f.type === 'number' ? 'number' : 'text'}
                        step={f.type === 'number' ? 'any' : undefined}
                        value={f.defaultValue ?? ''}
                        onChange={(e) => patch(i, { defaultValue: e.target.value })}
                      />
                    )}
                  </label>
                )}
                {f.type !== 'boolean' && (
                  <label className="param-check">
                    <input
                      type="checkbox"
                      checked={f.required}
                      onChange={(e) => patch(i, { required: e.target.checked })}
                    />
                    {t('Required')}
                  </label>
                )}
                {f.type === 'secret' && (
                  <small className="muted param-wide">
                    {t('Entered for this run only. Never saved or copied.')}
                  </small>
                )}
              </div>
            )}
          </section>
        );
      })}
      <button
        className="param-add"
        disabled={fields.length >= parameterLimit}
        type="button"
        onClick={add}
      >
        <Glyph name="plus" size={16} />
        {t('Add parameter')}
      </button>
    </details>
  );
}

export function RunForm({
  group,
  runId,
  script,
  action,
  t,
  execute,
  close,
  error,
}: {
  script: Script;
  action: 'run' | 'copy' | 'restart';
  runId?: string;
  group?: {
    title: string;
    button: string;
    submit: (values: Values) => Promise<void>;
  };
  t: T;
  execute: Execute;
  close: (done?: boolean) => void;
  error: string;
}) {
  const ref = useModal();
  const all = script.parameters ?? [];
  const fields = all.filter((f) => action !== 'copy' || f.target === 'arg');
  const [values, setValues] = useState(() => initialValues(fields));
  const [preview, setPreview] = useState<CommandPreview>();
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  function set(key: string, value: string) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }
  useEffect(() => {
    let active = true;
    void execute({ action: 'preview', id: script.id, previous: script }).then((result) => {
      if (active && result) setPreview(result as CommandPreview);
    });
    ref.current?.querySelector<HTMLElement>('[data-param]')?.focus();
    return () => {
      active = false;
    };
  }, []);
  const args = fields.filter((f) => f.target === 'arg').map((f) => values[f.key]);
  const remoteTerminal = script.pty && script.destination && action !== 'copy';
  const showCommand = (cmd: CommandPreview) => {
    if (remoteTerminal) {
      const shell = ['sh', ...script.args, ...args];
      return script.shell === 'ssh-sh'
        ? joinArgs(['ssh', '-tt', ...cmd.args.slice(1, -1), joinArgs(shell)])
        : joinArgs(['docker', 'exec', '-it', '--', script.destination!, ...shell]);
    }
    const command =
      script.shell === 'ssh-sh'
        ? [...cmd.args.slice(0, -1), [cmd.args.at(-1), joinArgs(args)].filter(Boolean).join(' ')]
        : [...cmd.args, ...args];
    return (
      joinArgs([cmd.executable, ...command]) +
      (cmd.inputFile ? ' < ' + joinArgs([cmd.inputFile]) : '')
    );
  };
  async function browse(key: string, folder: boolean) {
    const selected = await execute({ action: folder ? 'pickDirectory' : 'pickFile' });
    if (typeof selected === 'string') set(key, selected);
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !preview) return;
    setSubmitted(true);
    const invalid = fields.find((f) => problem(f, values[f.key]));
    if (invalid) {
      ref.current?.querySelector<HTMLElement>('[data-param="' + invalid.key + '"]')?.focus();
      return;
    }
    setBusy(true);
    try {
      if (group) return await group.submit(values);
      const result = await execute({
        action,
        id: script.id,
        previous: script,
        values,
        ...(action === 'restart' ? { runId } : {}),
      });
      if (result) close(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="dialog popover run-form"
      ref={ref}
      aria-labelledby="run-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <div>
          <small className="eyebrow">
            {group?.title ??
              t(
                action === 'restart'
                  ? 'Restart'
                  : action === 'run'
                    ? 'Run parameters'
                    : 'Copy command',
              )}
          </small>
          <h2 id="run-title">{script.name}</h2>
        </div>
        <button className="bare" disabled={busy} onClick={() => close()} aria-label={t('Close')}>
          <Glyph name="close" />
        </button>
      </header>
      <form onSubmit={submit} autoComplete="off" noValidate>
        <div className={'run-fields' + (fields.length >= 4 ? ' paired' : '')}>
          {fields.map((f, i) => {
            const id = 'run-param-' + i;
            const value = values[f.key];
            const issue = submitted || value !== '' ? problem(f, value) : undefined;
            const label = f.label || f.key;
            const range = [
              f.min !== undefined ? '≥ ' + f.min : '',
              f.max !== undefined ? '≤ ' + f.max : '',
            ]
              .filter(Boolean)
              .join(' · ');
            const shared = {
              id,
              'data-param': f.key,
              'aria-required': f.required,
              'aria-invalid': !!issue,
              'aria-describedby': issue ? id + '-error' : undefined,
            };
            return (
              <div key={f.key} className={'run-field ' + (f.type === 'boolean' ? 'flag' : f.type)}>
                <label htmlFor={id}>
                  {label}
                  {f.required && f.type !== 'boolean' && <span className="param-star"> *</span>}
                  {range && <small className="muted">{range}</small>}
                </label>
                {f.type === 'boolean' ? (
                  <input
                    {...shared}
                    type="checkbox"
                    checked={value === 'true'}
                    onChange={(e) => set(f.key, String(e.target.checked))}
                  />
                ) : f.type === 'select' ? (
                  <div className="setting-field">
                    <select {...shared} value={value} onChange={(e) => set(f.key, e.target.value)}>
                      <option value="">—</option>
                      {f.choices?.map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                    <span className="field-arrows language-arrow">
                      <Glyph name="down" size={16} />
                    </span>
                  </div>
                ) : (
                  <div className={f.type === 'number' ? 'setting-field' : 'param-control'}>
                    <input
                      {...shared}
                      value={value}
                      type={
                        f.type === 'secret' ? 'password' : f.type === 'number' ? 'number' : 'text'
                      }
                      step={f.type === 'number' ? 'any' : undefined}
                      min={f.min}
                      max={f.max}
                      autoComplete={f.type === 'secret' ? 'new-password' : 'off'}
                      spellCheck={false}
                      onChange={(e) => set(f.key, e.target.value)}
                    />
                    {f.type === 'number' && (
                      <div className="field-arrows">
                        {[1, -1].map((delta) => (
                          <button
                            key={delta}
                            type="button"
                            aria-label={
                              t(delta === 1 ? 'Increase value' : 'Decrease value') + ' · ' + label
                            }
                            disabled={
                              !!value &&
                              (delta > 0
                                ? Number(value) >= (f.max ?? Infinity)
                                : Number(value) <= (f.min ?? -Infinity))
                            }
                            onClick={() => {
                              const candidate = value === '' ? (f.min ?? 0) : Number(value) + delta;
                              const next = Math.min(
                                f.max ?? Infinity,
                                Math.max(f.min ?? -Infinity, candidate),
                              );
                              if (Number.isFinite(next))
                                set(f.key, String(Number(next.toPrecision(14))));
                            }}
                          >
                            <Glyph name={delta === 1 ? 'up' : 'down'} size={14} />
                          </button>
                        ))}
                      </div>
                    )}
                    {f.type === 'path' && (
                      <>
                        <button
                          type="button"
                          aria-label={t('Choose file')}
                          title={t('Choose file')}
                          onClick={() => browse(f.key, false)}
                        >
                          <Glyph name="file" size={17} />
                        </button>
                        <button
                          type="button"
                          aria-label={t('Choose folder')}
                          title={t('Choose folder')}
                          onClick={() => browse(f.key, true)}
                        >
                          <Glyph name="folder" size={17} />
                        </button>
                      </>
                    )}
                  </div>
                )}
                {issue && (
                  <small className="param-error" id={id + '-error'} role="alert">
                    {describe(issue, t)}
                  </small>
                )}
                {f.type === 'secret' && (
                  <small className="muted">
                    {t('Entered for this run only. Never saved or copied.')}
                  </small>
                )}
              </div>
            );
          })}
          <div className="param-preview">
            <strong>{t('Command preview')}</strong>
            {preview && (
              <>
                <code dir="ltr">{showCommand(preview)}</code>
                {remoteTerminal && <small>PTY · {preview.inputFile}</small>}
                <small>
                  {t('Working directory')} · {preview.cwd}
                </small>
              </>
            )}
            {action !== 'copy'
              ? fields
                  .filter((f) => f.target === 'env')
                  .map((f) => (
                    <code key={f.key}>
                      {envName(f.key)}=
                      {f.type === 'secret' ? '••••••' : JSON.stringify(values[f.key])}
                    </code>
                  ))
              : all.some((f) => f.target === 'env') && (
                  <small>{t('Copied commands exclude environment variables.')}</small>
                )}
          </div>
        </div>
        {error && (
          <div className="param-error" role="alert">
            {error}
          </div>
        )}
        <div className="dialog-actions">
          <button className="cancel" type="button" disabled={busy} onClick={() => close()}>
            {t('Cancel')}
          </button>
          <button className="primary" type="submit" disabled={busy || !preview}>
            {group?.button ??
              t(action === 'restart' ? 'Restart' : action === 'copy' ? 'Copy command' : 'Run')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
