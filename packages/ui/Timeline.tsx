import React, { useEffect, useRef, useState } from 'react';
import { stepIntervals, workflowTiming, type Interval } from '../core/timing.ts';
import type { WorkflowRun } from '../core/workflow.ts';
import type { ScriptView } from '../core/model.ts';
import type { T } from './i18n.ts';
import { duration } from './Runs.tsx';
import './timeline.css';

interface Props {
  run: WorkflowRun;
  scripts: ScriptView[];
  selected: number;
  pinned?: number;
  waiting: Set<number>;
  select: (node: number, attempt?: number) => void;
  clock: number;
  t: T;
}

export function Timeline({ run, scripts, selected, pinned, waiting, select, clock, t }: Props) {
  const [hover, setHover] = useState<{ node: number; index: number }>();
  const box = useRef<HTMLDivElement>(null);
  const rows = run.steps.map((step) =>
    stepIntervals(
      step,
      scripts.find((s) => s.id === step.script),
    ),
  );
  const now =
    run.finishedAt ??
    Math.max(
      clock,
      run.startedAt,
      ...rows.flatMap((row) => row.map((i) => i.finishedAt ?? i.startedAt)),
    );
  const total = Math.max(0, now - run.startedAt);
  const offset = (v: number) => Math.min(total, Math.max(0, v - run.startedAt));
  const length = (s: Interval) => Math.max(0, offset(s.finishedAt ?? now) - offset(s.startedAt));
  const stats = workflowTiming(run, now);
  const active = pinned ?? run.steps[selected].attempts;
  const describe = (s: Interval) => {
    const label =
      s.kind === 'attempt'
        ? t('Attempt') + ' ' + s.attempt + ' · ' + t(s.status ?? 'running')
        : t(s.kind === 'retry' ? 'Retry delay' : 'Approval wait');
    return (
      label +
      ' · ' +
      duration(length(s)) +
      ' · ' +
      t('Start offset') +
      ' +' +
      duration(offset(s.startedAt))
    );
  };
  const info = hover && rows[hover.node]?.[hover.index];
  const current = rows[selected].find((i) => i.kind === 'attempt' && i.attempt === active);
  useEffect(() => {
    const viewport = box.current;
    const row = viewport?.querySelector<HTMLElement>('.time-row.chosen');
    if (!viewport || !row) return;
    const top = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    const header = viewport.querySelector<HTMLElement>('.time-axis')!.offsetHeight;
    if (top < header || top + row.offsetHeight > viewport.clientHeight)
      viewport.scrollTop += top - (viewport.clientHeight + header - row.offsetHeight) / 2;
  }, [selected]);

  return (
    <section className="wf-timeline" aria-label={t('Workflow timeline')}>
      <div className="time-key">
        {stats ? (
          <>
            <span>
              <i className="time-active" />
              {t('Active time')} <b>{duration(stats.activeMs)}</b>
            </span>
            {rows.some((row) => row.some((i) => i.kind === 'approval')) && (
              <span>
                <i className="time-approval" />
                {t('Approval wait')} <b>{duration(stats.approvalMs)}</b>
              </span>
            )}
            {rows.some((row) => row.some((i) => i.kind === 'retry')) && (
              <span>
                <i className="time-retry" />
                {t('Retry delay')} <b>{duration(stats.retryMs)}</b>
              </span>
            )}
            <span className="time-peak">
              {t('In parallel')} <b>{stats.peakParallel}</b>
            </span>
          </>
        ) : (
          <span>{t('Partial timeline. Only retained attempts are shown.')}</span>
        )}
      </div>
      <div
        className="time-viewport"
        ref={box}
        onMouseLeave={() => setHover(undefined)}
        onBlur={() => setHover(undefined)}
      >
        <div className="time-grid">
          <div className="time-axis">
            <span>
              {t('Nodes')} · {run.steps.length}
            </span>
            <div>
              {[0, 1, 2, 3, 4].map((n) => (
                <span key={n}>{n ? duration((total * n) / 4) : '0'}</span>
              ))}
            </div>
          </div>
          {run.steps.map((step, node) => {
            const row = rows[node];
            const state = waiting.has(node) ? 'waiting' : step.status;
            const name = '#' + (node + 1) + ' · ' + step.name;
            const busy = row.reduce(
              (sum, item) => sum + (item.kind === 'attempt' ? length(item) : 0),
              0,
            );
            return (
              <div
                key={node}
                className={'time-row' + (node === selected ? ' chosen' : '')}
                data-node={node + 1}
              >
                <button
                  className="time-label"
                  onClick={() => select(node)}
                  aria-pressed={node === selected}
                  title={name + ' · ' + t(state)}
                >
                  <span className="time-number">{String(node + 1).padStart(2, '0')}</span>
                  <span>
                    <strong>{step.name}</strong>
                    <small>
                      <i className={'dot ' + state} />
                      {t(state)}
                      {busy > 0 ? ' · ' + duration(busy) : ''}
                    </small>
                  </span>
                </button>
                <div className="time-track">
                  {row.map((s, index) => {
                    const label = name + ' · ' + describe(s);
                    const chosen =
                      node === selected && s.kind === 'attempt' && s.attempt === active;
                    const state = s.kind === 'attempt' ? (s.status ?? 'running') : s.kind;
                    const view = () => setHover({ node, index });
                    return (
                      <button
                        key={index}
                        data-kind={s.kind}
                        data-attempt={s.kind === 'attempt' ? s.attempt : undefined}
                        className={'time-span time-' + state}
                        title={label}
                        aria-label={label}
                        aria-pressed={chosen}
                        style={{
                          left:
                            'min(calc(100% - 5px),' +
                            (100 * offset(s.startedAt)) / Math.max(1, total) +
                            '%)',
                          width: (100 * length(s)) / Math.max(1, total) + '%',
                        }}
                        onMouseEnter={view}
                        onMouseLeave={() => setHover(undefined)}
                        onFocus={view}
                        onClick={() => select(node, s.kind === 'attempt' ? s.attempt : undefined)}
                      >
                        {s.kind === 'attempt' && <small>#{s.attempt}</small>}
                        <span>
                          {s.kind === 'attempt'
                            ? '#' + s.attempt
                            : t(s.kind === 'approval' ? 'Approval wait' : 'Retry delay')}{' '}
                          · {duration(length(s))}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="time-readout">
        {info && hover
          ? '#' + (hover.node + 1) + ' · ' + describe(info)
          : current
            ? describe(current)
            : t('Select an attempt to open its output.')}
      </div>
    </section>
  );
}
