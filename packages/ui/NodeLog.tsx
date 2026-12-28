import React, { useEffect, useState } from 'react';
import { describe, type T } from './i18n.ts';
import type { ScriptView } from '../core/model.ts';
import type { StepRun } from '../core/workflow.ts';

export interface NodeViewer {
  readLog: (script: string, id: string) => Promise<string | undefined>;
  output: (text: string, live: ScriptView | undefined, tools: React.ReactNode) => React.ReactNode;
}
export function NodeLog({
  step,
  script,
  t,
  readLog,
  output,
}: NodeViewer & {
  step: StepRun;
  script?: ScriptView;
  t: T;
}) {
  const [pinned, setPinned] = useState<number>();
  const attempt = pinned ?? step.attempts;
  const id =
    attempt === step.attempts ? (step.result?.id ?? step.runId) : step.attemptIds?.[attempt - 1];
  const live = !!id && id === script?.runId && step.status === 'running';
  const [stored, setStored] = useState<{ id: string; text?: string }>();
  useEffect(() => {
    if (!id || live) return;
    let cancelled = false;
    readLog(step.script, id).then((text) => {
      if (!cancelled) setStored({ id, text });
    });
    return () => {
      cancelled = true;
    };
  }, [step.script, id, live]);
  const history = script?.history.find((r) => r.id === id);
  const summary = attempt === step.attempts ? step.result : history;
  const picker = step.attempts > 1 && step.attemptIds && (
    <select
      className="wf-attempt"
      aria-label={t('Attempts')}
      value={attempt}
      onChange={(e) => {
        const value = Number(e.target.value);
        setPinned(value === step.attempts ? undefined : value);
      }}
    >
      {step.attemptIds.map((_, i) => (
        <option key={i} value={i + 1}>
          {t('Attempt')} {i + 1} / {step.attempts}
        </option>
      ))}
    </select>
  );
  const tools = (
    <div className="wf-log-meta">
      <span>{t('Node log')}</span>
      {picker}
      {live ? (
        <span className="wf-live">{t('Live')}</span>
      ) : (
        summary && (
          <span>
            {t(summary.status)} · {t('exit')} {summary.exitCode ?? '—'}
          </span>
        )
      )}
    </div>
  );
  if (!id)
    return (
      <div className="wf-empty">
        {picker}
        {attempt < step.attempts
          ? t('The script could not start on this attempt.')
          : step.error
            ? describe(step.error, t)
            : step.status === 'approval'
              ? t('Approve this step to start it.')
              : step.status === 'skipped'
                ? t('This node was skipped.')
                : t('Waiting for this node to start…')}
      </div>
    );
  if (!live && stored?.id === id && stored.text === undefined)
    return (
      <div className="wf-empty">
        {picker}
        {t('This log is no longer available in run history.')}
      </div>
    );
  const text = live ? script!.log : stored?.id === id ? (stored.text ?? '') : t('Loading…');
  return <React.Fragment key={id}>{output(text, live ? script : undefined, tools)}</React.Fragment>;
}
