import React, { useState } from 'react';
import type { Reply, UpgradeReview, UpgradeTask } from '../core/model.ts';
import { Logo } from './Dialogs.tsx';
import { describe, type T } from './i18n.ts';

interface Props {
  t: T;
  review: UpgradeReview;
  output: (task: UpgradeTask) => React.ReactNode;
  stop: (token: string) => Promise<Reply>;
  reconnect: () => void;
  retrying: boolean;
}

export function Upgrade({ t, review, output, stop, reconnect, retrying }: Props) {
  const { token, tasks } = review;
  const [selected, select] = useState('');
  const [confirmed, confirm] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const taskKey = (task: UpgradeTask, i: number) => JSON.stringify([task.id, task.workflow, i]);
  const current = tasks.find((task, i) => taskKey(task, i) === selected) ?? tasks[0];
  const asking = !!confirmed && confirmed === token;
  const changed = !!confirmed && !asking;
  const status = (task: UpgradeTask) => t(task.status === 'stopping' ? 'Stopping' : task.status);
  async function submit() {
    setError('');
    if (!asking) {
      confirm(token);
      return;
    }
    confirm(undefined);
    setStopping(true);
    try {
      const result = await stop(token);
      if (!result.ok) setError(describe(result.error, t));
    } finally {
      setStopping(false);
    }
  }
  return (
    <main className="upgrade">
      <header>
        <Logo />
        <div>
          <h1>{t('Tasks in the previous version')}</h1>
          <p>
            {t(
              'Review the output before stopping tasks. If you wait, Bashboard will update automatically when they finish.',
            )}
          </p>
        </div>
      </header>
      <section className="upgrade-review">
        <div className="upgrade-list" aria-label={t('Scripts')}>
          {tasks.map((task, i) => (
            <button
              key={taskKey(task, i)}
              aria-pressed={current === task}
              onClick={() => select(taskKey(task, i))}
            >
              <span className={'dot ' + (task.status === 'running' ? 'running' : 'waiting')} />
              <span>
                <strong>{task.name}</strong>
                {task.workflow && <small>{task.workflow}</small>}
                <small>
                  {status(task)}
                  {task.pid ? ' · PID ' + task.pid : ''}
                </small>
              </span>
            </button>
          ))}
        </div>
        <div className="upgrade-output">
          {current.log ? (
            output(current)
          ) : (
            <div className="welcome">
              <strong>{current.name}</strong>
              <p>{current.status === 'approval' ? t('Approval needed') : t('No output yet.')}</p>
            </div>
          )}
        </div>
      </section>
      <div className="upgrade-actions">
        <p role={error || changed ? 'alert' : 'status'}>
          {error ||
            (changed
              ? t('The task list changed. Review it again.')
              : asking
                ? t('Stop all listed scripts and workflows? Unfinished work may be lost.')
                : stopping
                  ? t('Stopping') + '…'
                  : t('The update will keep your run history.'))}
        </p>
        <div>
          {asking ? (
            <button onClick={() => confirm(undefined)}>{t('Cancel')}</button>
          ) : (
            <button onClick={reconnect} disabled={retrying || stopping}>
              {t('Reconnect')}
            </button>
          )}
          <button
            className={asking ? 'danger' : 'upgrade-stop'}
            disabled={!token || retrying || stopping}
            onClick={submit}
          >
            {asking ? t('Confirm stop') : t('Stop and update')}
          </button>
        </div>
      </div>
    </main>
  );
}
