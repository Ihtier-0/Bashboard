import React, { useState } from 'react';
import { Glyph, useModal } from './Dialogs.tsx';
import type { Profile, Snapshot } from '../core/model.ts';
import type { Execute, T } from './i18n.ts';
import { sensitive } from '../core/parameters.ts';

type Variable = { key: string; value: string; secret: boolean; stored?: string };
function rows(p: Profile): Variable[] {
  return [
    ...Object.entries(p.env).map(([key, value]) => ({ key, value, secret: false })),
    ...p.secretKeys.map((key) => ({
      key,
      value: '',
      secret: true,
      stored: p.missing.includes(key) ? undefined : key,
    })),
  ];
}
export function Profiles({
  snap,
  t,
  execute,
  error,
  close,
}: {
  snap: Snapshot;
  t: T;
  execute: Execute;
  error: string;
  close: (picked?: string) => void;
}) {
  const ref = useModal();
  const list = snap.profiles ?? [];
  const [editing, setEditing] = useState<Profile>();
  const [data, setData] = useState<Variable[]>([]);
  const [name, setName] = useState('');
  const [issue, setIssue] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showError, setShowError] = useState(false);
  const active = editing?.id ? snap.scripts.filter((s) => s.profile === editing.id) : [];
  const changed =
    editing && (editing.name !== name || JSON.stringify(rows(editing)) !== JSON.stringify(data));
  function open(p: Profile) {
    setEditing(p);
    setName(p.name);
    setData(rows(p));
    setIssue('');
    setShowError(false);
    setConfirm(false);
  }
  function back() {
    setEditing(undefined);
    setData([]);
    setName('');
    setIssue('');
    setShowError(false);
    setConfirm(false);
  }
  async function cancel(exit: boolean) {
    if (saving) return;
    if (changed && !(await execute({ action: 'discard' }))) return;
    if (exit) close();
    else back();
  }
  async function save() {
    if (!editing || saving) return;
    const keys = data.map((row) => row.key.trim().toUpperCase());
    if (!name.trim() || keys.some((k) => !k) || new Set(keys).size !== keys.length)
      return setIssue(t('Check the profile name and variable names.'));
    const secrets = data.filter((r) => r.secret);
    if (secrets.some((r) => !r.value && r.key.trim() !== r.stored))
      return setIssue(t('Enter a secret between 1 and 1024 characters.'));
    const vars = (rows: Variable[]) => Object.fromEntries(rows.map((r) => [r.key.trim(), r.value]));
    setIssue('');
    setSaving(true);
    setShowError(true);
    try {
      const id = await execute({
        action: 'saveProfile',
        id: editing.id || undefined,
        revision: editing.revision || undefined,
        profile: {
          name,
          env: vars(data.filter((r) => !r.secret)),
          secretKeys: secrets.map((r) => r.key.trim()),
        },
        secrets: vars(secrets.filter((r) => r.value)),
      });
      if (typeof id === 'string') close(id);
    } finally {
      setSaving(false);
    }
  }
  async function remove() {
    if (!editing || saving) return;
    setIssue('');
    setShowError(true);
    setSaving(true);
    try {
      if (await execute({ action: 'deleteProfile', id: editing.id, revision: editing.revision }))
        back();
    } finally {
      setSaving(false);
    }
  }
  const update = (i: number, patch: Partial<Variable>) =>
    setData((d) => d.map((v, j) => (i === j ? { ...v, ...patch } : v)));
  return (
    <dialog
      className="dialog popover profiles"
      ref={ref}
      aria-labelledby="profile-title"
      onCancel={(e) => {
        e.preventDefault();
        if (confirm) setConfirm(false);
        else void cancel(!editing);
      }}
    >
      <header>
        {editing && (
          <button
            type="button"
            className="back-profile"
            onClick={() => cancel(false)}
            disabled={saving}
          >
            {t('Back')}
          </button>
        )}
        <h2 id="profile-title">
          {editing
            ? editing.id
              ? t('Edit profile')
              : t('New profile')
            : t('Environment profiles')}
        </h2>
        <button type="button" aria-label={t('Close')} className="bare" onClick={() => cancel(true)}>
          <Glyph name="close" />
        </button>
      </header>
      {(issue || (showError && error)) && <div role="alert">{issue || error}</div>}
      {editing ? (
        <>
          <label>
            {t('Name')}
            <input
              className="profile-name"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="profile-fields">
            {data.map((r, i) => (
              <div className="profile-field" key={i}>
                <input
                  aria-label={t('Key')}
                  className="variable-name"
                  value={r.key}
                  maxLength={128}
                  placeholder={r.secret ? 'API_TOKEN' : 'NODE_ENV'}
                  onChange={(e) => {
                    const key = e.target.value;
                    update(i, { key, secret: r.secret || sensitive.test(key) });
                  }}
                />
                <input
                  aria-label={r.secret ? t('Secret') : t('Value')}
                  className="variable-value"
                  autoComplete="off"
                  type={r.secret ? 'password' : 'text'}
                  value={r.value}
                  maxLength={r.secret ? 1024 : 8192}
                  placeholder={
                    r.secret
                      ? r.stored && r.stored === r.key
                        ? t('Saved · leave blank to keep')
                        : t('Required')
                      : t('Value')
                  }
                  onChange={(e) => update(i, { value: e.target.value })}
                />
                <button
                  type="button"
                  className="bare"
                  aria-label={t('Remove variable')}
                  onClick={() => setData(data.filter((_, j) => j !== i))}
                >
                  <Glyph name="close" size={16} />
                </button>
              </div>
            ))}
            <div className="profile-add">
              {[false, true].map((secret) => (
                <button
                  type="button"
                  className={secret ? 'add-secret' : 'add-var'}
                  key={String(secret)}
                  onClick={() => setData([...data, { key: '', value: '', secret }])}
                >
                  <Glyph name="plus" size={15} />
                  {secret ? t('Secret') : t('Variable')}
                </button>
              ))}
            </div>
          </div>
          <p className="muted">
            {t(
              'Secrets stay in the system keychain on this host. Script variables override profile values.',
            )}
          </p>
          {!!active.length && (
            <p className="muted">
              {t('Used by')} · {active.map((s) => s.name).join(', ')}
            </p>
          )}
          {confirm ? (
            <>
              <p>{t('Delete this profile and its saved secrets?')}</p>
              <div className="dialog-actions">
                <button type="button" disabled={saving} onClick={() => setConfirm(false)}>
                  {t('Cancel')}
                </button>
                <button type="button" className="danger" disabled={saving} onClick={remove}>
                  {t('Delete')}
                </button>
              </div>
            </>
          ) : (
            <div className="dialog-actions">
              {editing.id && (
                <button
                  type="button"
                  className="danger"
                  onClick={() => setConfirm(true)}
                  disabled={saving || !!active.length}
                >
                  {t('Delete')}
                </button>
              )}
              <button
                type="button"
                className="primary save-profile"
                disabled={saving || !name.trim()}
                onClick={save}
              >
                {t('Save')}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="muted">
            {t(
              'Choose a profile in the script editor to share variables across scripts and workflow nodes.',
            )}
          </p>
          {!!list.length && (
            <div className="profile-list">
              {list.map((p) => (
                <button type="button" key={p.id} onClick={() => open(p)}>
                  <strong>{p.name}</strong>
                  <small>
                    {p.missing.length
                      ? t('Input required') + ' · ' + p.missing.join(', ')
                      : t('Variables') +
                        ' · ' +
                        Object.keys(p.env).length +
                        '   /   ' +
                        t('Secrets') +
                        ' · ' +
                        p.secretKeys.length}
                  </small>
                  <Glyph name="down" size={15} />
                </button>
              ))}
            </div>
          )}
          <div className="dialog-actions">
            <button type="button" className="cancel" onClick={() => close()}>
              {t('Close')}
            </button>
            <button
              type="button"
              className="primary new-profile"
              onClick={() =>
                open({ id: '', name: '', env: {}, secretKeys: [], missing: [], revision: 0 })
              }
            >
              {t('New profile')}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
