import React, { useEffect, useRef, useState } from 'react';
import { stats, elapsed, distribution, durationTrend, type RunSummary } from '../core/model.ts';
import type { T } from './i18n.ts';
import './runs.css';

import type { WorkflowSummary } from '../core/workflow.ts';
type Run = RunSummary & Partial<WorkflowSummary>;
const scriptMeasures = [
  'Run duration',
  'Output size',
  'CPU time',
  'Peak RAM',
  'Input wait',
] as const;
const workflowMeasures = [
  'Run duration',
  'Active time',
  'Approval wait',
  'Retry delay',
  'Peak parallelism',
  'Output size',
  'Nodes',
  'Retries',
] as const;
type Measure = (typeof scriptMeasures)[number] | (typeof workflowMeasures)[number];
const value = (run: Run, m: Measure) => {
  switch (m) {
    case 'Active time':
      return run.activeMs;
    case 'Approval wait':
      return run.approvalMs;
    case 'Retry delay':
      return run.retryMs;
    case 'Peak parallelism':
      return run.peakParallel;
    case 'Nodes':
      return run.nodes;
    case 'Retries':
      return run.retries;
    case 'Run duration':
      return elapsed(run);
    case 'Output size':
      return run.outputBytes;
    case 'CPU time':
      return run.cpuMs;
    case 'Peak RAM':
      return run.peakRssBytes;
    case 'Input wait':
      return run.waitMs;
  }
};
export function duration(ms: number) {
  if (ms < 1000) return Math.round(ms) + ' ms';
  if (ms < 60000) return (ms / 1000).toFixed(2) + ' s';
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + 'm ' + String(seconds % 60).padStart(2, '0') + 's';
}
function bytes(n: number) {
  if (n < 1024) return +n.toFixed(1) + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KiB';
  return (n / 1048576).toFixed(1) + ' MiB';
}
function format(m: Measure, n: number | null | undefined) {
  if (n == null) return '—';
  if (m === 'Nodes' || m === 'Retries' || m === 'Peak parallelism') return String(+n.toFixed(1));
  return m === 'Peak RAM' || m === 'Output size' ? bytes(n) : duration(n);
}

type Props = {
  t: T;
  history: Run[];
  showHistory: boolean;
  selected: string;
  select: (id: string) => void;
  open: (id: string) => void;
  log: React.ReactNode;
  language: string;
  workflow?: boolean;
};
const code = (r: Run) => (r.exitCode == null ? '—' : String(r.exitCode));

export function Runs({
  t,
  history,
  showHistory,
  selected,
  select,
  open,
  log,
  language,
  workflow = false,
}: Props) {
  const measures = workflow ? workflowMeasures : scriptMeasures;
  const outcomeLabel = (row: Run) =>
    workflow ? row.succeeded + '/' + row.nodes + ' ' + t('Nodes') : t('exit') + ' ' + code(row);
  const [days, setDays] = useState(0),
    [outcome, setOutcome] = useState(''),
    [exit, setExit] = useState('');
  const [metric, setMetric] = useState<Measure>('Run duration');
  const [hover, setHover] = useState('');
  const [offset, setOffset] = useState(0);
  const [baseline, setBaseline] = useState(''),
    [target, setTarget] = useState('');
  const pane = useRef<HTMLElement>(null);
  useEffect(() => {
    const view = pane.current;
    if (!view) return;
    if (showHistory && selected)
      view.querySelector('.history-row.chosen')?.scrollIntoView({ block: 'start' });
    else view.scrollTop = 0;
  }, [selected, showHistory]);
  if (!history.length)
    return (
      <section className="scroll insights">
        <div className="no-records">
          <h2>{showHistory ? t('Run history') : t('Execution statistics')}</h2>
          <p>
            {workflow
              ? t('Run this workflow to collect statistics.')
              : t('Run this script to collect statistics.')}
          </p>
        </div>
      </section>
    );
  const cutoff = days ? Date.now() - days * 86400000 : 0;
  const filtered = history.filter(
    (r) =>
      r.finishedAt >= cutoff && (!outcome || r.status === outcome) && (!exit || code(r) === exit),
  );
  const summary = stats(filtered);
  const series = distribution(filtered.map((r) => value(r, metric)));
  const start = Math.min(offset, Math.max(0, Math.floor((filtered.length - 1) / 30) * 30));
  const recent = filtered.slice(start, start + 30).reverse();
  const max = Math.max(1, series?.max ?? 0);
  const cursor = recent.find((r) => r.id === hover) ?? recent.at(-1);
  const trend = durationTrend(filtered);
  const codes = [...new Set(history.map(code))];
  const formatDate = new Intl.DateTimeFormat(language, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const label = (run: Run) => formatDate.format(run.startedAt);
  const compare = filtered.find((r) => r.id === target) ?? filtered[0];
  const reference =
    filtered.find((r) => r.id === baseline && r !== compare) ??
    filtered.find((r) => r !== compare)!;
  const limits = days !== 0 || !!outcome || !!exit;
  const reset = () => {
    setOffset(0);
    select('');
    setOutcome('');
    setDays(0);
    setExit('');
  };
  function delta(m: Measure) {
    const from = value(reference, m),
      to = value(compare, m);
    if (from == null || to == null) return '—';
    return (to > from ? '+' : to < from ? '−' : '') + format(m, Math.abs(to - from));
  }
  return (
    <section ref={pane} className="scroll insights">
      <div
        className="run-filters"
        onChange={() => {
          select('');
          setOffset(0);
        }}
      >
        <select
          aria-label={t('Period')}
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
        >
          <option value="0">{t('All time')}</option>
          <option value="1">{t('Last 24 hours')}</option>
          <option value="7">{t('Last 7 days')}</option>
          <option value="30">{t('Last 30 days')}</option>
        </select>
        <select
          aria-label={t('Status')}
          value={outcome}
          onChange={(e) => setOutcome(e.target.value)}
        >
          <option value="">{t('All statuses')}</option>
          {(['success', 'failed', 'cancelled'] as const).map((s) => (
            <option key={s} value={s}>
              {t(s)}
            </option>
          ))}
        </select>
        {!workflow && (
          <select
            aria-label={t('Exit code')}
            value={exit}
            onChange={(e) => setExit(e.target.value)}
          >
            <option value="">{t('All exit codes')}</option>
            {codes.map((c) => (
              <option key={c} value={c}>
                {t('Exit code')} {c}
              </option>
            ))}
          </select>
        )}
        {limits && (
          <button className="reset" onClick={reset}>
            {t('Reset')}
          </button>
        )}
        <span className="muted">
          {summary.count} / {history.length}
        </span>
      </div>
      {!filtered.length ? (
        <p className="no-records">{t('No matching runs.')}</p>
      ) : showHistory ? (
        <div className="runs-list">
          {filtered.map((r) => (
            <React.Fragment key={r.id}>
              <button
                className={'history-row ' + (selected === r.id ? 'chosen' : '')}
                aria-expanded={workflow ? undefined : selected === r.id}
                onClick={() => (workflow ? open(r.id) : select(selected === r.id ? '' : r.id))}
              >
                <span className={'dot ' + r.status} />
                <span>{label(r)}</span>
                <span className="muted">{t(r.status)}</span>
                <strong>{duration(elapsed(r))}</strong>
                <small>{bytes(r.outputBytes)}</small>
                <small>
                  {outcomeLabel(r)}
                  {workflow && ' ↗'}
                </small>
              </button>
              {!workflow && selected === r.id && (
                <div className="past-details">
                  <div className="run-extras">
                    {measures.slice(2).map((m) => (
                      <span key={m}>
                        {t(m)} <b>{format(m, value(r, m))}</b>
                      </span>
                    ))}
                  </div>
                  <div className="past-console">{log}</div>
                </div>
              )}
            </React.Fragment>
          ))}
        </div>
      ) : (
        <>
          <div className="metrics">
            {[
              [t('Runs'), summary.count],
              [t('Success'), +(summary.success * 100).toFixed(1) + '%'],
              [t('Median'), format(metric, series?.median)],
              ['P95', format(metric, series?.p95)],
            ].map(([key, v]) => (
              <div key={key} className="metric">
                <small>{key}</small>
                <strong>{v}</strong>
              </div>
            ))}
          </div>
          <div className="run-card">
            <div className="chart-head">
              <select
                aria-label={t('Metric')}
                value={metric}
                onChange={(e) => setMetric(e.target.value as Measure)}
              >
                {measures.map((m) => (
                  <option key={m} value={m}>
                    {t(m)}
                  </option>
                ))}
              </select>
              <div className="legend">
                {(['success', 'failed', 'cancelled'] as const).map((s, i) => (
                  <span key={s}>
                    <i className={'dot ' + s} />
                    {t(s)}{' '}
                    <b>
                      {
                        [
                          summary.count - summary.failed - summary.cancelled,
                          summary.failed,
                          summary.cancelled,
                        ][i]
                      }
                    </b>
                  </span>
                ))}
              </div>
            </div>
            {filtered.length > 30 && (
              <div className="chart-pages">
                <button
                  disabled={start + 30 >= filtered.length}
                  onClick={() => setOffset(start + 30)}
                >
                  {t('Older')}
                </button>
                <span>
                  {filtered.length - start - recent.length + 1}–{filtered.length - start} /{' '}
                  {filtered.length}
                </span>
                <button disabled={!start} onClick={() => setOffset(start - 30)}>
                  {t('Newer')}
                </button>
              </div>
            )}
            {recent.some((r) => value(r, metric) != null) ? (
              <>
                <div className="plot" onMouseLeave={() => setHover('')}>
                  <div className="scale">
                    <span>{format(metric, max)}</span>
                    <span>{max > 1 ? format(metric, max / 2) : ''}</span>
                    <span>0</span>
                  </div>
                  <div className="plot-bars">
                    {recent.map((r) => {
                      const v = value(r, metric);
                      const caption = [
                        label(r),
                        t(r.status),
                        format(metric, v),
                        outcomeLabel(r),
                      ].join(' · ');
                      return (
                        <button
                          key={r.id}
                          className={'bar-slot ' + (cursor?.id === r.id ? 'highlight' : '')}
                          title={caption}
                          aria-label={caption}
                          onMouseEnter={() => setHover(r.id)}
                          onFocus={() => setHover(r.id)}
                          onClick={() => open(r.id)}
                        >
                          <span
                            className={'bar ' + (v == null ? 'unmeasured' : r.status)}
                            style={{ height: Math.max(2, (100 * (v ?? 0)) / max) + '%' }}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>
                {cursor && (
                  <div className="readout">
                    <span>
                      {t('Samples')} · {series?.count ?? 0} / {filtered.length}
                    </span>
                    <button onClick={() => open(cursor.id)}>
                      <i className={'dot ' + cursor.status} />
                      {label(cursor)} <b>{format(metric, value(cursor, metric))}</b> ↗
                    </button>
                  </div>
                )}
              </>
            ) : (
              <p className="no-records">{t('No samples for these runs.')}</p>
            )}
            <div className="run-extras">
              {[
                [t('Mean'), format(metric, series?.average)],
                [t('Minimum'), format(metric, series?.min)],
                [t('Maximum'), format(metric, series?.max)],
                [t('Total output'), bytes(summary.outputBytes)],
              ].map(([k, v]) => (
                <span key={k}>
                  {k} <b>{v}</b>
                </span>
              ))}
            </div>
          </div>
          {trend && metric === 'Run duration' && (
            <div className={'trend ' + (trend.regression ? 'regression' : '')}>
              <strong>
                {trend.regression ? t('Slowdown') : t('Duration trend')} ·{' '}
                {trend.change > 0 ? '+' : ''}
                {+(trend.change * 100).toFixed(1)}%
              </strong>
              <span>
                {t('Latest success vs median of previous five')} ({duration(trend.baseline)})
              </span>
            </div>
          )}
          {filtered.length > 1 && (
            <div className="compare">
              <h2>{t('Compare runs')}</h2>
              <div className="compare-picks">
                {[reference, compare].map((r, index) => (
                  <label key={index}>
                    {index ? t('Compare') : t('Baseline')}
                    <select
                      value={r.id}
                      onChange={(e) => {
                        const next = e.target.value;
                        if (index === 0) {
                          if (next === compare.id) setTarget(reference.id);
                          setBaseline(next);
                        } else {
                          if (next === reference.id) setBaseline(compare.id);
                          setTarget(next);
                        }
                      }}
                    >
                      {filtered.map((item, i) => (
                        <option key={item.id} value={item.id}>
                          #{filtered.length - i} · {label(item)} · {t(item.status)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <div className="compare-table">
                <table>
                  <thead>
                    <tr>
                      <th>{t('Metric')}</th>
                      <th>{t('Baseline')}</th>
                      <th>{t('Compare')}</th>
                      <th>Δ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {measures.map((m) => (
                      <tr key={m} data-picked={m === metric}>
                        <td>{t(m)}</td>
                        <td>{format(m, value(reference, m))}</td>
                        <td>{format(m, value(compare, m))}</td>
                        <td>{delta(m)}</td>
                      </tr>
                    ))}
                    {!workflow && (
                      <tr>
                        <td>{t('Exit code')}</td>
                        <td>{code(reference)}</td>
                        <td>{code(compare)}</td>
                        <td>—</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {filtered.length === 1 && (
            <div className="run-extras single-run">
              <span>{outcomeLabel(filtered[0])}</span>
              {measures
                .filter((m) => m !== 'Nodes' && m !== 'Run duration' && m !== 'Output size')
                .map((m) => (
                  <span key={m}>
                    {t(m)} <b>{format(m, value(filtered[0], m))}</b>
                  </span>
                ))}
            </div>
          )}
          <p className="muted sample-note">
            {workflow
              ? t(
                  'Concurrent steps count once for each phase. Active time, approval waits and retry delays may overlap.',
                )
              : t(
                  'CPU and RAM are sampled for the launched process. Input wait is estimated on Linux. A dash means no sample.',
                )}
          </p>
        </>
      )}
    </section>
  );
}
