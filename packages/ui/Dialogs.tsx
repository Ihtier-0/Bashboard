import { historyLimit, validRetention } from '../core/model.ts';
import React, { useEffect, useRef, useState } from 'react';
import type { DeletePrompt, Preferences } from '../core/model.ts';
import type { Execute, T } from './i18n.ts';
import { isVSCode, themeKey } from './theme.ts';

declare const __TEST_EDITION__: boolean;
declare const __LOGO__: string;
export function Logo({ big = false }: { big?: boolean }) {
  // Built from the same local SVG as the packaged application icon.
  return (
    <span
      aria-hidden="true"
      className={'logo' + (big ? ' big' : '')}
      dangerouslySetInnerHTML={{ __html: __LOGO__ }}
    />
  );
}
export function Glyph({
  name,
  size = 18,
}: {
  name:
    | 'settings'
    | 'close'
    | 'delete'
    | 'plus'
    | 'import'
    | 'export'
    | 'undo'
    | 'redo'
    | 'check'
    | 'folder'
    | 'file'
    | 'up'
    | 'down'
    | 'dashboard';
  size?: number;
}) {
  const paths = {
    import: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
    export: 'M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5',
    dashboard: 'M3 4h18v16H3zM9 4v16M9 10h12',
    settings:
      'M9.6 3.8 10.1 2h3.8l.5 1.8 2.2 1.3 1.9-.5 1.9 3.3-1.4 1.4v2.6l1.4 1.4-1.9 3.3-1.9-.5-2.2 1.3-.5 1.8h-3.8l-.5-1.8-2.2-1.3-1.9.5-1.9-3.3L5 11.9V9.3L3.6 7.9l1.9-3.3 1.9.5Z',
    up: 'm6 15 6-6 6 6',
    down: 'm6 9 6 6 6-6',
    close: 'M6 6l12 12M6 18 18 6',
    delete: 'M4 6h16M9 6V3h6v3M6 6l1 14a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7',
    plus: 'M5 12h14M12 5v14',
    undo: 'M9 4 4 9l5 5M4 9h10a6 6 0 0 1 0 12h-2',
    redo: 'm15 4 5 5-5 5M20 9H10a6 6 0 0 0 0 12h2',
    check: 'm5 12 4 4L19 6',
    folder: 'M9 19H3V5h6l2 2h10v4m-3 7 3 3',
    file: 'M14 3H5v18h14V8zm0 0v5h5M9 12l-2 2 2 2m4-4 2 2-2 2',
  };
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <g transform={name === 'settings' ? 'translate(0 1.4)' : undefined}>
        <path d={paths[name]} />
        {name === 'settings' && <circle cx="12" cy="10.6" r="3.1" />}
      </g>
      {name === 'folder' && <circle cx="15" cy="15" r="4" />}
    </svg>
  );
}

export function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>('.cancel')?.focus();
    return () => dialog.close();
  }, []);
  return ref;
}
export function Settings({
  prefs,
  rules,
  openProfiles,
  t,
  execute,
  close,
}: {
  prefs: Preferences;
  rules?: React.ReactNode;
  openProfiles: () => void;
  t: T;
  execute: Execute;
  close: () => void;
}) {
  const { language } = prefs;
  const key = themeKey(prefs);
  const theme = prefs[key];
  const automatic = isVSCode ? 'VS Code' : t('System');
  // A partial number must never prune history while the user is still typing.
  const limitInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'failed'>('idle');
  const saving = status === 'saving';
  const retention = draft === null ? prefs.retention : Number(draft);
  const valid = validRetention(retention);
  const range = `${historyLimit.min}–${historyLimit.max}`;
  const hint = t('This only limits saved history. You can run a script as often as you like.');
  let note = t(
    'Runs to keep for each script and workflow ({range}). Older records are removed after the next run.',
  );
  if (!valid) note = t('Enter a whole number in the range {range}.');
  else if (status === 'failed') note = t('Could not save the history limit. Try again.');

  function changeLimit(value: string) {
    setDraft(value);
    setStatus('idle');
  }
  function stepLimit(step: number) {
    const input = limitInput.current!;
    input.stepUp(step);
    changeLimit(input.value);
  }
  async function done() {
    if (!valid || saving) return;
    if (retention !== prefs.retention) {
      setStatus('saving');
      const saved = await execute({ action: 'preferences', change: { retention } });
      if (!saved) {
        setStatus('failed');
        return;
      }
    }
    close();
  }
  const [examples, setExamples] = React.useState('');
  const ref = useModal();
  return (
    <dialog
      className="dialog popover settings"
      ref={ref}
      aria-labelledby="settings-title"
      onCancel={close}
    >
      <header>
        <h2 id="settings-title">{t('Settings')}</h2>
        <button className="bare" onClick={close} aria-label={t('Close')}>
          <Glyph name="close" />
        </button>
      </header>
      <div className="pref-line">
        <label htmlFor="language">{t('Language')}</label>
        <div className="setting-field">
          <select
            id="language"
            value={language}
            onChange={(e) =>
              execute({
                action: 'preferences',
                change: { language: e.target.value as typeof language },
              })
            }
          >
            <option value="en">English</option>
            <option value="ru">Русский</option>
          </select>
          <span className="field-arrows language-arrow" aria-hidden="true">
            <Glyph name="down" size={16} />
          </span>
        </div>
      </div>
      <fieldset>
        <legend>{t('Theme')}</legend>
        <div className="themes">
          {(['dark', 'light', 'system'] as const).map((mode) => (
            <button
              key={mode}
              className={'theme-option ' + (isVSCode && mode === 'system' ? 'vscode' : mode)}
              title={
                isVSCode && mode === 'system'
                  ? t('Use the colors of the current VS Code theme')
                  : undefined
              }
              aria-pressed={mode === theme}
              onClick={() => execute({ action: 'preferences', change: { [key]: mode } })}
            >
              <span className="preview" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span>
                {mode === 'system' ? automatic : t(mode === 'dark' ? 'Dark' : 'Light')}
                {theme === mode && <Glyph name="check" size={16} />}
              </span>
            </button>
          ))}
        </div>
      </fieldset>
      <div>
        <div className="pref-line">
          <label htmlFor="retention" title={hint}>
            {t('Run history limit')}
          </label>
          <div className="setting-field">
            <input
              ref={limitInput}
              id="retention"
              type="number"
              inputMode="numeric"
              min={historyLimit.min}
              max={historyLimit.max}
              step={1}
              required
              disabled={saving}
              value={draft ?? prefs.retention}
              title={hint}
              aria-describedby="retention-hint"
              aria-invalid={!valid}
              onChange={(e) => changeLimit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void done();
              }}
            />
            <div className="field-arrows">
              <button
                type="button"
                aria-label={t('Increase limit')}
                disabled={saving || retention === historyLimit.max}
                onClick={() => stepLimit(1)}
              >
                <Glyph name="up" size={16} />
              </button>
              <button
                type="button"
                aria-label={t('Decrease limit')}
                disabled={saving || retention === historyLimit.min}
                onClick={() => stepLimit(-1)}
              >
                <Glyph name="down" size={16} />
              </button>
            </div>
          </div>
        </div>
        <p
          id="retention-hint"
          className="muted limit-note"
          aria-live="polite"
          data-error={!valid || status === 'failed'}
        >
          {note.replace('{range}', range)}
        </p>
      </div>
      <fieldset className="alerts">
        <legend>{t('Notifications')}</legend>
        {(
          [
            ['notifyFailure', 'Failures'],
            ['notifySuccess', 'Completed runs'],
            ['notifyWaiting', 'Waiting for input (Linux)'],
            ['notifySlowdown', 'Slower runs'],
          ] as const
        ).map(([field, label]) => (
          <label key={field}>
            <input
              type="checkbox"
              name={field}
              checked={!!prefs[field]}
              onChange={(e) =>
                execute({ action: 'preferences', change: { [field]: e.target.checked } })
              }
            />
            {t(label)}
          </label>
        ))}
      </fieldset>
      {!isVSCode && (
        <label className="select-line">
          <input
            type="checkbox"
            name="closeToTray"
            checked={!!prefs.closeToTray}
            onChange={(e) =>
              execute({ action: 'preferences', change: { closeToTray: e.target.checked } })
            }
          />
          {t('Keep in system tray when closing')}
        </label>
      )}
      <button type="button" className="open-profiles" onClick={openProfiles}>
        {t('Environment profiles')}
        <span>›</span>
      </button>
      {rules}
      {__TEST_EDITION__ && (
        <div>
          <button
            type="button"
            disabled={examples === 'adding'}
            onClick={async () => {
              setExamples('adding');
              const result = await execute({ action: 'addExamples' });
              setExamples(typeof result === 'string' ? result : 'error');
            }}
          >
            {t('Add examples')}
          </button>
          <p className="muted limit-note" role="status">
            {t(
              examples === 'error'
                ? 'Could not add examples.'
                : examples === 'present'
                  ? 'All examples are already available.'
                  : examples === 'added'
                    ? 'Examples added.'
                    : 'Adds missing scripts and workflows without replacing your edits.',
            )}
          </p>
        </div>
      )}
      <div className="dialog-actions">
        <button className="primary" disabled={!valid || saving} onClick={done}>
          {t('Done')}
        </button>
      </div>
    </dialog>
  );
}

export function DeleteDialog({
  prompt,
  t,
  decide,
}: {
  prompt: DeletePrompt;
  t: T;
  decide: (choice: boolean) => void;
}) {
  const ref = useModal();
  return (
    <dialog
      ref={ref}
      className="dialog popover deletion"
      aria-labelledby="delete-title"
      aria-describedby="delete-description"
      onCancel={() => decide(false)}
    >
      <header>
        <span className="delete-symbol">
          <Glyph name="delete" size={21} />
        </span>
        <h2 id="delete-title">
          {prompt.running ? t('Stop and delete script?') : t('Delete script?')}
        </h2>
        <button className="bare" aria-label={t('Close')} onClick={() => decide(false)}>
          <Glyph name="close" />
        </button>
      </header>
      <div className="delete-file">
        <Glyph name="file" size={22} />
        <div>
          <strong>{prompt.name}</strong>
          <small>{prompt.path || t('Stored in SQLite')}</small>
        </div>
      </div>
      <p id="delete-description">
        {prompt.running && t('The running process will stop.') + ' '}
        {prompt.path
          ? t('The file will stay on disk.')
          : t('The stored code will be permanently deleted.')}
      </p>
      <div className="dialog-actions">
        <button className="cancel" autoFocus onClick={() => decide(false)}>
          {t('Cancel')}
        </button>
        <button className="danger" onClick={() => decide(true)}>
          {prompt.running ? t('Stop and delete') : t('Delete')}
        </button>
      </div>
    </dialog>
  );
}
