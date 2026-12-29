import React, { useEffect, useState } from 'react';
import type { FolderFile } from '../core/folder.ts';
import type { ExportTarget, Snapshot } from '../core/model.ts';
import { Glyph, useModal } from './Dialogs.tsx';
import { FlowIcon, ScriptIcon } from './WorkflowList.tsx';
import type { Execute, T } from './i18n.ts';

export function FolderDialog({
  snap,
  t,
  execute,
  error,
  target,
  dirty,
  close,
}: {
  snap: Snapshot;
  t: T;
  execute: Execute;
  error: string;
  target?: ExportTarget;
  dirty: boolean;
  close: (notice?: string) => void;
}) {
  const ref = useModal();
  const [file, setFile] = useState<FolderFile>();
  const [category, setCategory] = useState('');
  const [busy, setBusy] = useState(false);
  const groups = Array.from(
    new Set([...snap.scripts, ...snap.workflows].map((r) => r.category ?? '').filter(Boolean)),
  );
  const exporting = target !== undefined;
  useEffect(() => {
    let live = true;
    if (!dirty)
      void execute(target ? { action: 'folderData', target } : { action: 'readFolder' }).then(
        (value) => {
          if (!live) return;
          if (value === false) return close();
          if (!value) return;
          const bundle = value as FolderFile;
          const base =
            bundle.scope === 'folder'
              ? bundle.name
              : bundle.scope === 'workflow'
                ? bundle.items.find((row) => row.kind === 'workflow')?.category || bundle.name
                : (bundle.items[0]?.category ?? '');
          let group = base;
          if (bundle.scope === 'folder' || bundle.scope === 'workflow') {
            for (let i = 2; groups.some((g) => g.toLowerCase() === group.toLowerCase()); i++) {
              const suffix = ' (' + i + ')';
              group = base.slice(0, 512 - suffix.length) + suffix;
            }
          }
          setCategory(group);
          setFile(bundle);
        },
      );
    return () => {
      live = false;
    };
  }, [target, dirty]);
  async function confirm() {
    if (!file || busy || dirty) return;
    setBusy(true);
    try {
      if (target) {
        if (await execute({ action: 'exportFolder', target, preview: file })) close(t('Exported'));
      } else {
        const count = await execute({
          action: 'importFolder',
          folder: file,
          category: category.trim(),
        });
        if (typeof count === 'number') close(t('Imported') + ' · ' + count);
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className="dialog popover folder-dialog"
      aria-labelledby="folder-title"
      onCancel={(e) => (busy ? e.preventDefault() : close())}
    >
      <header>
        <Glyph name={exporting ? 'export' : 'import'} size={20} />
        <h2 id="folder-title">{exporting ? t('Export') : t('Import from file')}</h2>
        <button className="bare" disabled={busy} onClick={() => close()} aria-label={t('Close')}>
          <Glyph name="close" />
        </button>
      </header>
      {dirty ? (
        <p>{t('Save or discard changes first.')}</p>
      ) : file ? (
        <>
          <strong>
            {file.name} · {file.items.length}
          </strong>
          <div className="transfer-list">
            {file.profiles?.map((p) => (
              <details key={'profile:' + p.id}>
                <summary>
                  <Glyph name="settings" size={16} />
                  <span>{p.name}</span>
                  <small>{t('Environment profile')}</small>
                </summary>
                <pre>{JSON.stringify(p, null, 2)}</pre>
              </details>
            ))}
            {file.items.map((row) => (
              <details key={row.kind + ':' + row.id}>
                <summary>
                  {row.kind === 'workflow' ? <FlowIcon /> : <ScriptIcon />}
                  <span>
                    {row.name}
                    {row.kind === 'script' && row.path && (
                      <small className="linked-path">{row.path}</small>
                    )}
                  </span>
                  <small>
                    {row.kind === 'workflow'
                      ? t('Workflow')
                      : row.dependency
                        ? t('Dependency')
                        : row.shell}
                  </small>
                </summary>
                <pre>{JSON.stringify(row, null, 2)}</pre>
              </details>
            ))}
          </div>
          {file.profiles?.some((p) => p.secretKeys.length > 0) && (
            <p className="muted">
              {t('Only secret names are included. Set their values after import.')}
            </p>
          )}
          {!exporting && file.scope !== 'library' && (
            <label>
              {t('Destination folder')}
              <input
                value={category}
                list="existing-folders"
                maxLength={512}
                placeholder={t('Library root')}
                onChange={(e) => setCategory(e.target.value)}
              />
              <datalist id="existing-folders">
                {groups.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </label>
          )}
          <p className="muted">
            {exporting
              ? t('Check code and arguments for secrets. Linked files are included by path only.')
              : t(
                  'Review the contents before importing. New copies are added without running anything. Linked files keep their paths.',
                )}
          </p>
        </>
      ) : (
        !error && <p>{t('Loading…')}</p>
      )}
      {error && <div role="alert">{error}</div>}
      <div className="dialog-actions">
        <button className="cancel" disabled={busy} onClick={() => close()}>
          {t('Close')}
        </button>
        <button
          className="primary folder-confirm"
          disabled={busy || dirty || !file}
          onClick={confirm}
        >
          {exporting ? t('Export') : t('Import')}
        </button>
      </div>
    </dialog>
  );
}
