import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { layout, nodeWidth, nodeHeight } from './workflow-layout.ts';
import { duration } from './Runs.tsx';
import { Glyph } from './Dialogs.tsx';
import type { WorkflowStep, StepRun } from '../core/workflow.ts';
import type { T } from './i18n.ts';

interface Props {
  t: T;
  steps: WorkflowStep[];
  results?: StepRun[];
  waiting: Set<number>;
  names: string[];
  selected: number;
  select: (index: number) => void;
  connect?: (from: number, to: number) => void;
}
export function WorkflowGraph({
  t,
  steps,
  results,
  names,
  selected,
  select,
  connect,
  waiting,
}: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 300 });
  const [zoom, setZoom] = useState<number>();
  const [link, setLink] = useState<number>();
  const pan = useRef<{ x: number; y: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const el = box.current!;
    const observer = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => setLink(undefined), [steps.length, !!connect]);
  const wide = layout(steps, false);
  const vertical = size.w < 540 && wide.width > size.w && size.h > size.w * 0.65;
  const graph = vertical ? layout(steps, true) : wide;
  const scale =
    zoom ?? Math.max(0.75, Math.min(1, (size.w - 4) / graph.width, (size.h - 4) / graph.height));
  useEffect(() => {
    const el = box.current!;
    const { x, y } = graph.nodes[selected];
    const left = (x + nodeWidth / 2) * scale,
      top = (y + nodeHeight / 2) * scale;
    if (
      left - (nodeWidth * scale) / 2 < el.scrollLeft ||
      left + (nodeWidth * scale) / 2 > el.scrollLeft + el.clientWidth
    )
      el.scrollLeft = left - el.clientWidth / 2;
    if (
      top - (nodeHeight * scale) / 2 < el.scrollTop ||
      top + (nodeHeight * scale) / 2 > el.scrollTop + el.clientHeight
    )
      el.scrollTop = top - el.clientHeight / 2;
  }, [selected, steps.length, scale, vertical, graph.nodes[selected].x, graph.nodes[selected].y]);
  function pick(index: number) {
    if (connect && link !== undefined) {
      if (index > link) connect(link, index);
      setLink(undefined);
    } else select(index);
  }
  return (
    <div
      className="wf-board"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setLink(undefined);
      }}
    >
      <div
        className="wf-canvas"
        ref={box}
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as Element).closest('button')) return;
          setLink(undefined);
          const el = e.currentTarget;
          pan.current = { x: e.clientX + el.scrollLeft, y: e.clientY + el.scrollTop };
          el.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (pan.current && e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.scrollLeft = pan.current.x - e.clientX;
            e.currentTarget.scrollTop = pan.current.y - e.clientY;
          }
        }}
        onLostPointerCapture={() => {
          pan.current = undefined;
        }}
      >
        <div
          className="wf-space"
          style={{ width: graph.width * scale, height: graph.height * scale }}
        >
          <div
            className="wf-scene"
            style={{ width: graph.width, height: graph.height, transform: 'scale(' + scale + ')' }}
          >
            <svg width={graph.width} height={graph.height} aria-hidden="true">
              <defs>
                {['base', 'active', 'ok', 'bad'].map((tone) => (
                  <marker
                    key={tone}
                    id={'wf-tip-' + tone}
                    className={'wf-arrow ' + tone}
                    orient="auto"
                    markerWidth="7"
                    markerHeight="8"
                    refX="5"
                    refY="4"
                    markerUnits="userSpaceOnUse"
                  >
                    <path d="M0 0 L7 4 L0 8 Z" />
                  </marker>
                ))}
              </defs>
              {graph.edges.map(({ from, to, path }) => {
                const status = results?.[from].status;
                const tone =
                  status === 'failed'
                    ? 'bad'
                    : status === 'success'
                      ? 'ok'
                      : from === selected || to === selected
                        ? 'active'
                        : 'base';
                return (
                  <path
                    className={'wf-edge ' + tone}
                    key={from + '-' + to}
                    d={path}
                    markerEnd={'url(#wf-tip-' + tone + ')'}
                  />
                );
              })}
            </svg>
            {steps.map((step, i) => {
              const node = graph.nodes[i],
                run = results?.[i];
              const options = [
                step.confirm ? t('Require approval') : '',
                step.retries ? '↻ ' + step.retries : '',
                step.passOutput ? 'stdout' : '',
              ].filter(Boolean);
              const info = run
                ? (waiting.has(i)
                    ? t('waiting')
                    : run.status === 'approval'
                      ? t('Approval needed')
                      : t(run.status)) +
                  (run.result ? ' · ' + duration(run.result.finishedAt - run.result.startedAt) : '')
                : options.join(' · ') ||
                  (step.after.length
                    ? t('After') + ' ' + step.after.map((n) => '#' + n).join(', ')
                    : t('Start'));
              return (
                <div
                  key={i}
                  style={{ width: nodeWidth, height: nodeHeight, left: node.x, top: node.y }}
                  className={'wf-position' + (vertical ? ' vertical' : '')}
                >
                  <button
                    type="button"
                    className={
                      'wf-node ' +
                      (waiting.has(i) ? 'waiting' : (run?.status ?? '')) +
                      (link !== undefined && i > link ? ' linkable' : '')
                    }
                    aria-pressed={i === selected}
                    title={names[i] + ' · ' + info}
                    onClick={() => pick(i)}
                    data-step={i + 1}
                    onDragOver={(e) => {
                      if (link !== undefined && i > link) e.preventDefault();
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (link !== undefined) pick(i);
                    }}
                  >
                    <span className="wf-number">{String(i + 1).padStart(2, '0')}</span>
                    <span className="wf-label">
                      <b>{names[i]}</b>
                      <span className="wf-sub">
                        <i />
                        <span>{info}</span>
                      </span>
                    </span>
                  </button>
                  {connect && i < steps.length - 1 && (
                    <button
                      className="wf-port"
                      aria-label={t('Connect nodes') + ' ' + (i + 1)}
                      title={t('Connect nodes')}
                      aria-pressed={link === i}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = 'link';
                        e.dataTransfer.setData('text/plain', String(i + 1));
                        setLink(i);
                      }}
                      onDragEnd={() => setLink(undefined)}
                      onClick={() => setLink(link === i ? undefined : i)}
                    >
                      <Glyph name="plus" size={14} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {link !== undefined && (
        <div className="wf-link-hint" role="status">
          {t('Select a later node to add or remove a link.')}
        </div>
      )}
      <div className="wf-zoom">
        <button
          title={t('Zoom out')}
          disabled={scale <= 0.45}
          onClick={() => setZoom(Math.max(0.45, scale - 0.15))}
        >
          −
        </button>
        <button title={t('Fit graph')} onClick={() => setZoom(undefined)}>
          {Math.round(scale * 100)}%
        </button>
        <button
          title={t('Zoom in')}
          disabled={scale >= 1.6}
          onClick={() => setZoom(Math.min(1.6, scale + 0.15))}
        >
          +
        </button>
      </div>
    </div>
  );
}
