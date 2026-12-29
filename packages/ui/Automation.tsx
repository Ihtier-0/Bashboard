import React, { useState } from 'react';
import { Glyph, useModal } from './Dialogs.tsx';
import type { Snapshot, RuleTarget, Schedule, Rule, TriggerResult } from '../core/model.ts';
import type { Execute, T } from './i18n.ts';

export const matchesTarget = (a: RuleTarget, b: RuleTarget) =>
  'workflow' in a ? 'workflow' in b && a.workflow === b.workflow : 'id' in b && a.id === b.id;
export function ruleName(snap: Snapshot, target: RuleTarget) {
  return 'workflow' in target
    ? snap.workflows.find((w) => w.id === target.workflow)?.name
    : snap.scripts.find((s) => s.id === target.id)?.name;
}

const week = [1, 2, 3, 4, 5, 6, 0];
const weekdays = week.slice(0, 5);
const short = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const long = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;
const tabs = {
  daily: 'Schedule',
  interval: 'Interval',
  file: 'Watch',
  webhook: 'Webhook',
} as const;

export function ruleSummary(rule: Rule, t: T) {
  const s = rule.schedule;
  if (rule.paused) return t('Paused');
  switch (s.kind) {
    case 'weekly':
      return (
        week
          .filter((d) => s.days.includes(d))
          .map((d) => t(short[d]))
          .join(' ') +
        ' · ' +
        s.time
      );
    case 'daily':
      return t('Daily') + ' · ' + s.time;
    case 'interval':
      return s.minutes + ' ' + t('min');
    case 'webhook':
      return t('Webhook');
    case 'folder':
      return t('Folder changes');
    case 'file':
      return t('File change');
  }
}

function RuleStatus({
  rule,
  zone,
  language,
  t,
  pause,
}: {
  rule: Rule;
  zone?: string;
  language: string;
  t: T;
  pause?: () => void;
}) {
  const when = (value: number) => {
    try {
      return new Date(value).toLocaleString(language, {
        timeZone: zone,
        dateStyle: 'medium',
        timeStyle: 'short',
      });
    } catch {
      return new Date(value).toISOString();
    }
  };
  const describe = (result: TriggerResult) =>
    t(
      result === 'started'
        ? 'Started automatically'
        : result === 'skipped'
          ? 'Skipped'
          : 'Could not start. Check the run settings.',
    );
  const s = rule.schedule;
  return (
    <div className="trigger-status">
      <div>
        <strong>
          {rule.paused ? t('Paused') : t('Current rule') + ' · ' + ruleSummary(rule, t)}
        </strong>
        {!rule.paused && s.kind !== 'webhook' && (
          <button className="pause-rule" disabled={!pause} onClick={pause}>
            {t('Pause')}
          </button>
        )}
      </div>
      {rule.issue && (
        <small role="alert">
          {t(
            rule.issue === 'limit'
              ? 'Choose a smaller folder. The limit is 128 folders and 5000 entries.'
              : 'Choose an accessible local folder without symbolic links.',
          )}
        </small>
      )}
      {rule.nextAt ? (
        <small>
          {t('Next run')} · {when(rule.nextAt)}
        </small>
      ) : (
        !rule.paused && (s.kind === 'folder' || s.kind === 'file') && <small>{s.path}</small>
      )}
      {rule.lastAt && rule.result && (
        <small>
          {when(rule.lastAt)} · {describe(rule.result)}
        </small>
      )}
      {rule.recent && rule.recent.length > 1 && (
        <details className="trigger-recent">
          <summary>
            {t('Earlier triggers')} · {rule.recent.length - 1}
          </summary>
          {rule.recent.slice(1).map((event, i) => (
            <small key={i}>
              {when(event.at)} · {describe(event.result)}
            </small>
          ))}
        </details>
      )}
    </div>
  );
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
  const initial = original?.schedule;
  const [issued, setIssued] = useState<{ token: string; url: string; revision: string }>();
  const [kind, setKind] = useState<keyof typeof tabs>(
    initial?.kind === 'weekly'
      ? 'daily'
      : initial?.kind === 'folder'
        ? 'file'
        : (initial?.kind ?? 'daily'),
  );
  const [days, setDays] = useState(initial?.kind === 'weekly' ? initial.days : week);
  const [time, setTime] = useState(
    initial?.kind === 'daily' || initial?.kind === 'weekly' ? initial.time : '09:00',
  );
  const [minutes, setMinutes] = useState(
    initial?.kind === 'interval' ? String(initial.minutes) : '30',
  );
  const [folder, setFolder] = useState(initial?.kind === 'folder');
  const [filePath, setFilePath] = useState(initial?.kind === 'file' ? initial.path : '');
  const [directory, setDirectory] = useState(initial?.kind === 'folder' ? initial.path : '');
  const [patterns, setPatterns] = useState(
    initial?.kind === 'folder' ? initial.patterns.join(', ') : '*',
  );
  const [recursive, setRecursive] = useState(initial?.kind === 'folder' && initial.recursive);
  const [busy, setBusy] = useState(false);
  const changed = original?.revision !== active?.revision;
  const name = ruleName(snap, target);
  const path = folder ? directory : filePath;
  const masks = patterns.split(',').map((p) => p.trim());
  const invalidMask =
    masks.length > 12 || masks.some((p) => !p || p.length > 100 || /[\x00-\x1f/\\:]/.test(p));
  const valid =
    kind === 'daily'
      ? !!time && days.length > 0
      : kind === 'interval'
        ? Number.isInteger(+minutes) && +minutes >= 1 && +minutes <= 10080
        : kind === 'webhook' || (!!path && (!folder || !invalidMask));
  function schedule(): Schedule {
    switch (kind) {
      case 'daily':
        return days.length === 7 ? { kind, time } : { kind: 'weekly', days, time };
      case 'interval':
        return { kind, minutes: +minutes };
      case 'file':
        return folder ? { kind: 'folder', path, patterns: masks, recursive } : { kind, path };
      case 'webhook':
        return { kind };
    }
  }
  async function apply(value: Schedule | null | 'pause') {
    if (busy || changed) return;
    setBusy(true);
    try {
      if (value === 'pause') {
        if (
          original &&
          (await execute({ action: 'pauseRule', target, previous: original.revision }))
        )
          close();
        return;
      }
      const result = await execute({
        action: 'automation',
        target,
        previous: original?.revision,
        schedule: value,
      });
      if (result && value?.kind === 'webhook') setIssued(result as NonNullable<typeof issued>);
      else if (result) close();
    } finally {
      setBusy(false);
    }
  }
  async function browse() {
    setBusy(true);
    try {
      const picked = await execute({ action: folder ? 'pickDirectory' : 'pickFile' });
      if (typeof picked === 'string') (folder ? setDirectory : setFilePath)(picked);
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="dialog popover automation"
      aria-labelledby="auto-title"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <div>
          <small>{t('Automatic run')}</small>
          <h2 id="auto-title">{name ?? t('Item no longer exists')}</h2>
        </div>
        <button className="bare" disabled={busy} onClick={close} aria-label={t('Close')}>
          <Glyph name="close" />
        </button>
      </header>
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
            {(Object.keys(tabs) as (keyof typeof tabs)[]).map((item) => (
              <button
                key={item}
                className={'trigger-' + item}
                aria-pressed={kind === item}
                onClick={() => setKind(item)}
              >
                {t(tabs[item])}
              </button>
            ))}
          </div>
          {kind === 'daily' ? (
            <div className="trigger-clock">
              <label>
                {t('Local time on the Agent host')}{' '}
                {snap.timeZone && <small>{snap.timeZone}</small>}
                <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
              </label>
              <div className="trigger-days" role="group" aria-label={t('Days of the week')}>
                {week.map((d) => (
                  <button
                    key={d}
                    data-day={d}
                    title={t(long[d])}
                    aria-label={t(long[d])}
                    aria-pressed={days.includes(d)}
                    onClick={() =>
                      setDays(days.includes(d) ? days.filter((n) => n !== d) : [...days, d])
                    }
                  >
                    {t(short[d])}
                  </button>
                ))}
              </div>
              <div className="day-presets">
                <button className="all-days" onClick={() => setDays(week)}>
                  {t('Daily')}
                </button>
                <button className="weekdays" onClick={() => setDays(weekdays)}>
                  {t('Weekdays')}
                </button>
              </div>
              {!days.length && (
                <small role="alert">{t('Choose at least one valid weekday.')}</small>
              )}
            </div>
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
              {original && !(original.paused && original.schedule.kind === 'webhook') && (
                <p className="muted">{t('Enabling this webhook replaces the current rule.')}</p>
              )}
            </>
          ) : (
            <>
              <div className="trigger-source">
                <button aria-pressed={!folder} onClick={() => setFolder(false)}>
                  {t('File change')}
                </button>
                <button
                  aria-pressed={folder}
                  className="watch-folder"
                  onClick={() => setFolder(true)}
                >
                  {t('Folder changes')}
                </button>
              </div>
              <div className="field-row">
                <input
                  readOnly
                  aria-label={t(folder ? 'Choose folder' : 'File to watch')}
                  title={path}
                  value={path}
                  placeholder={t(folder ? 'Choose folder' : 'Choose file')}
                />
                <button className="watch-browse" disabled={busy} onClick={browse}>
                  {t('Browse')}
                </button>
              </div>
              {folder && (
                <>
                  <label>
                    {t('File names, separated by commas')}
                    <input
                      className="watch-patterns"
                      maxLength={1220}
                      value={patterns}
                      aria-invalid={invalidMask}
                      placeholder="*.ts, *.tsx"
                      onChange={(e) => setPatterns(e.target.value)}
                    />
                    <small>{t('Use * for any text and ? for one character.')}</small>
                    {invalidMask && (
                      <small role="alert">
                        {t('Enter 1 to 12 file name patterns without paths.')}
                      </small>
                    )}
                  </label>
                  <label className="watch-recursive">
                    <input
                      type="checkbox"
                      checked={recursive}
                      onChange={(e) => setRecursive(e.target.checked)}
                    />
                    {t('Include subfolders')}
                  </label>
                  <small className="muted">
                    {t(
                      'Watches creation, edits and deletion. Skips links, hidden entries and common build folders.',
                    )}
                  </small>
                </>
              )}
            </>
          )}
          {active && (
            <RuleStatus
              rule={active}
              zone={snap.timeZone}
              language={snap.preferences.language}
              t={t}
              pause={busy || changed ? undefined : () => void apply('pause')}
            />
          )}
          <small className="muted">
            {kind === 'file'
              ? t('Watch trusted files only. Exclude files written by this run.')
              : t(
                  'The Agent stays running after you close both clients. Runs use defaults and skip busy scripts. Missed runs are not replayed.',
                )}
          </small>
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
                {t(original.url ? 'Disable' : 'Remove rule')}
              </button>
            )}
            <button className="cancel" disabled={busy} onClick={close}>
              {t('Cancel')}
            </button>
            <button
              className="primary save-rule"
              disabled={!valid || busy || changed || !name}
              onClick={() => apply(schedule())}
            >
              {original?.paused && original.schedule.kind === 'webhook' && kind === 'webhook'
                ? t('Enable')
                : original && kind === 'webhook'
                  ? original.url
                    ? t('New address and token')
                    : t('Replace rule')
                  : original?.paused
                    ? t('Resume')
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
