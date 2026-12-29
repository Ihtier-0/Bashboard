import React, { useState } from 'react';
import { Glyph, useModal } from './Dialogs.tsx';
import type { Snapshot, RuleTarget, Schedule } from '../core/model.ts';
import type { Execute, T } from './i18n.ts';

export const matchesTarget = (a: RuleTarget, b: RuleTarget) =>
  'workflow' in a ? 'workflow' in b && a.workflow === b.workflow : 'id' in b && a.id === b.id;
export function ruleName(snap: Snapshot, target: RuleTarget) {
  return 'workflow' in target
    ? snap.workflows.find((w) => w.id === target.workflow)?.name
    : snap.scripts.find((s) => s.id === target.id)?.name;
}

export function AutomationDialog({
  target,
  snap,
  t,
  execute,
  error,
  close,
}: {
  target: RuleTarget;
  snap: Snapshot;
  t: T;
  execute: Execute;
  error: string;
  close: () => void;
}) {
  const ref = useModal();
  const active = snap.rules?.find((r) => matchesTarget(r.target, target));
  const [original] = useState(active);
  const [issued, setIssued] = useState<{ token: string; url: string; revision: string }>();
  const [kind, setKind] = useState<Schedule['kind']>(active?.schedule.kind ?? 'daily');
  const [time, setTime] = useState(
    active?.schedule.kind === 'daily' ? active.schedule.time : '09:00',
  );
  const [minutes, setMinutes] = useState(
    active?.schedule.kind === 'interval' ? String(active.schedule.minutes) : '30',
  );
  const [path, setPath] = useState(active?.schedule.kind === 'file' ? active.schedule.path : '');
  const [busy, setBusy] = useState(false);
  const changed = original?.revision !== active?.revision;
  const name = ruleName(snap, target);
  const when = (value: number) => new Date(value).toLocaleString();
  const valid =
    kind === 'daily'
      ? !!time
      : kind === 'interval'
        ? Number.isInteger(+minutes) && +minutes >= 1 && +minutes <= 10080
        : kind === 'webhook' || !!path;
  async function apply(schedule: Schedule | null) {
    setBusy(true);
    try {
      const result = await execute({
        action: 'automation',
        target,
        previous: original?.revision,
        schedule,
      });
      if (result && schedule?.kind === 'webhook') setIssued(result as NonNullable<typeof issued>);
      else if (result) close();
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="dialog popover automation"
      aria-labelledby="auto-title"
      ref={ref}
      onCancel={close}
    >
      <header>
        <h2 id="auto-title">{t('Automatic run')}</h2>
        <button className="bare" onClick={close} aria-label={t('Close')}>
          <Glyph name="close" />
        </button>
      </header>
      <strong>{name ?? t('Item no longer exists')}</strong>
      {issued ? (
        <>
          <p>{t('Save the token now. It will only be shown once.')}</p>
          <label>
            POST
            <input readOnly onFocus={(e) => e.target.select()} value={issued.url} />
          </label>
          <label>
            Authorization
            <input
              className="hook-secret"
              autoComplete="off"
              readOnly
              onFocus={(e) => e.target.select()}
              value={'Bearer ' + issued.token}
            />
          </label>
          <div className="dialog-actions">
            <button className="primary hook-done" onClick={close}>
              {t('Done')}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="trigger-options">
            {(['daily', 'interval', 'file', 'webhook'] as const).map((item) => (
              <button
                key={item}
                className={'trigger-' + item}
                aria-pressed={kind === item}
                onClick={() => setKind(item)}
              >
                {item === 'daily'
                  ? t('Daily')
                  : item === 'interval'
                    ? t('Interval')
                    : item === 'webhook'
                      ? t('Webhook')
                      : t('File change')}
              </button>
            ))}
          </div>
          {kind === 'daily' ? (
            <label>
              {t('Local time on the Agent host')}
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            </label>
          ) : kind === 'interval' ? (
            <label>
              {t('Repeat every (minutes)')}
              <input
                type="number"
                min={1}
                max={10080}
                step={1}
                value={minutes}
                onChange={(e) => setMinutes(e.target.value)}
              />
            </label>
          ) : kind === 'webhook' ? (
            <>
              {original?.url && (
                <label>
                  POST
                  <input readOnly onFocus={(e) => e.target.select()} value={original.url} />
                </label>
              )}
              <p>
                {t(
                  'Send an empty POST with the Authorization header from the Agent host. The address and token expire when the Agent restarts. Never forward the port.',
                )}
              </p>
              {original && (
                <p className="muted">{t('Enabling this webhook replaces the current rule.')}</p>
              )}
            </>
          ) : (
            <label>
              {t('File to watch')}
              <div className="field-row">
                <input readOnly title={path} value={path} placeholder={t('Choose file')} />
                <button
                  onClick={async () => {
                    const file = await execute({ action: 'pickFile' });
                    if (typeof file === 'string') setPath(file);
                  }}
                >
                  {t('Browse')}
                </button>
              </div>
            </label>
          )}
          {active && (
            <div className="trigger-status">
              <small>
                {t('Enabled')} ·{' '}
                {active.nextAt
                  ? t('Next run') + ' ' + when(active.nextAt)
                  : active.schedule.kind === 'webhook'
                    ? t('Webhook')
                    : active.schedule.kind === 'file'
                      ? active.schedule.path
                      : ''}
              </small>
              {active.lastAt && (
                <small>
                  {when(active.lastAt)} ·{' '}
                  {active.result === 'started'
                    ? t('Started automatically')
                    : active.result === 'skipped'
                      ? t('Skipped')
                      : t('Could not start. Check the run settings.')}
                </small>
              )}
            </div>
          )}
          <p className="muted">
            {t(
              'The Agent stays running after you close both clients. Runs use defaults and skip busy scripts. Missed runs are not replayed.',
            )}
          </p>
          {kind === 'file' && (
            <p className="muted">
              {t('Only watch trusted files. Avoid files written by this run.')}
            </p>
          )}
          {(error || changed) && (
            <div role="alert">
              {changed ? t('Automation changed. Reopen it and try again.') : error}
            </div>
          )}
          <div className="dialog-actions">
            {original && (
              <button
                className="disable-rule"
                disabled={busy || changed}
                onClick={() => apply(null)}
              >
                {t('Disable')}
              </button>
            )}
            <button className="cancel" onClick={close}>
              {t('Cancel')}
            </button>
            <button
              className="primary save-rule"
              disabled={!valid || busy || changed || !name}
              onClick={() =>
                apply(
                  kind === 'webhook'
                    ? { kind }
                    : kind === 'file'
                      ? { kind, path }
                      : kind === 'daily'
                        ? { kind, time }
                        : { kind, minutes: +minutes },
                )
              }
            >
              {original && kind === 'webhook'
                ? original.url
                  ? t('New address and token')
                  : t('Replace rule')
                : original
                  ? t('Save')
                  : t('Enable')}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
