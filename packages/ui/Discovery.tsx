import React, { useEffect, useRef, useState } from 'react';
import { joinArgs, type Discovery } from '../core/model.ts';
import type { Execute, T } from './i18n.ts';

interface Props {
  report: Discovery;
  t: T;
  execute: Execute;
  error: string;
  close: (count?: number) => void;
}
export function DiscoveryDialog({ report, t, execute, error, close }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(new Set<number>()),
    [query, setQuery] = useState(''),
    [type, setType] = useState(''),
    [saving, setSaving] = useState(false);
  const [category, setCategory] = useState(report.items[0]?.script.category ?? '');
  const [project, setProject] = useState(true);
  useEffect(() => ref.current?.showModal(), []);
  const types = [...new Set(report.items.map((o) => o.kind))];
  const shown = report.items
    .map((item, index) => ({ item, index }))
    .filter(
      ({ item }) =>
        (!type || type === item.kind) &&
        [item.script.name, item.relative, item.kind]
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase()),
    );
  function toggle(indices: number[], enabled: boolean) {
    const next = new Set(selected);
    for (const i of indices)
      if (enabled) next.add(i);
      else next.delete(i);
    setSelected(next);
  }
  async function save() {
    setSaving(true);
    const count = await execute({
      action: 'import',
      scripts: [...selected].map((i) => ({
        ...report.items[i].script,
        category: category.trim(),
        ...(project ? { project: report.folder } : {}),
      })),
    });
    setSaving(false);
    if (typeof count === 'number') close(count);
  }
  return (
    <dialog ref={ref} className="dialog discovery" onCancel={() => close()}>
      <header>
        <h2>{t('Discover scripts')}</h2>
        <button onClick={() => close()}>×</button>
      </header>
      <div className="muted path">{report.folder}</div>
      <p>{t('Review scripts before importing. Nothing runs during import.')}</p>
      {(report.truncated || report.skipped > 0) && (
        <p className="muted">
          {report.truncated ? t('Scan limit reached. Choose a smaller folder.') + ' ' : ''}
          {t('Skipped')} · {report.skipped}
        </p>
      )}
      {error && <div className="error">{error}</div>}
      <div className="field-row">
        <select value={type} aria-label={t('Type')} onChange={(e) => setType(e.target.value)}>
          <option value="">{t('All')}</option>
          {types.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <input
          placeholder={t('Find script…')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <label className="select-line">
        <input
          type="checkbox"
          disabled={!shown.length}
          checked={!!shown.length && shown.every(({ index }) => selected.has(index))}
          onChange={(e) =>
            toggle(
              shown.map((v) => v.index),
              e.target.checked,
            )
          }
        />
        {t('Select visible')} · {shown.length}
      </label>
      <div className="matches">
        {shown.map(({ item, index }) => (
          <label key={index} className="select-line">
            <input
              type="checkbox"
              checked={selected.has(index)}
              onChange={(e) => toggle([index], e.target.checked)}
            />
            <span>
              <strong>{item.script.name}</strong>
              <small>
                {item.relative} · {item.kind}
              </small>
              {item.kind === 'VS Code' && <code>{joinArgs(item.script.args)}</code>}
            </span>
          </label>
        ))}
        {!shown.length && <p className="muted">{t('No matching scripts.')}</p>}
      </div>
      <label>
        {t('Category')}
        <input value={category} onChange={(e) => setCategory(e.target.value)} />
      </label>
      <div className="dialog-actions">
        <label className="select-line">
          <input type="checkbox" checked={project} onChange={(e) => setProject(e.target.checked)} />
          {t('Use this folder as project')}
        </label>
        <button onClick={() => close()}>{t('Cancel')}</button>
        <button className="primary" disabled={!selected.size || saving} onClick={save}>
          {t('Import')} · {selected.size}
        </button>
      </div>
    </dialog>
  );
}
