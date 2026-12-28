import type { Appearance } from './theme.ts';
import React, { useEffect, useRef, useState } from 'react';
interface Instance {
  update(text: string, language: string, appearance: Appearance, readOnly: boolean): void;
  dispose(): void;
}
declare global {
  interface Window {
    createLogDiff: (
      mount: HTMLElement,
      before: string,
      after: string,
      appearance: Appearance,
    ) => () => void;
    createBashboardEditor: (
      element: HTMLElement,
      value: string,
      onChange: (text: string) => void,
    ) => Instance;
  }
}
let loading: Promise<void> | undefined;
function load() {
  return (loading ??= new Promise<void>((resolve, reject) => {
    const bundle = document.querySelector<HTMLScriptElement>('script[data-editor]')!;
    const script = document.createElement('script');
    script.nonce = bundle.nonce;
    script.src = bundle.dataset.editor!;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Cannot load the local editor'));
    document.head.append(script);
  }));
}
function language(shell: string, path: string) {
  const ext = path.toLowerCase().split('.').pop();
  if (ext === 'ps1' || /^pwsh|powershell/i.test(shell)) return 'powershell';
  if (ext === 'bat' || ext === 'cmd' || /^cmd/i.test(shell)) return 'bat';
  if (ext === 'py' || /python/i.test(shell)) return 'python';
  if (ext === 'ts') return 'typescript';
  if (ext === 'js' || ext === 'cjs' || ext === 'mjs' || /node/i.test(shell)) return 'javascript';
  if (['npm', 'task', 'make'].includes(shell)) return 'plaintext';
  return 'shell';
}
interface Props {
  shell: string;
  path: string;
  value: string;
  appearance: Appearance;
  readOnly: boolean;
  onChange: (text: string) => void;
}
export function Editor(props: Props) {
  const mount = useRef<HTMLDivElement>(null),
    instance = useRef<Instance | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [failed, setFailed] = useState(false);
  const update = () => {
    const p = latest.current;
    instance.current?.update(p.value, language(p.shell, p.path), p.appearance, p.readOnly);
  };
  useEffect(() => {
    let active = true;
    load()
      .then(() => {
        if (!active) return;
        instance.current = window.createBashboardEditor(
          mount.current!,
          latest.current.value,
          (value) => latest.current.onChange(value),
        );
        update();
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      instance.current?.dispose();
      instance.current = null;
    };
  }, []);
  useEffect(update, [props.value, props.shell, props.path, props.appearance, props.readOnly]);
  if (failed)
    return (
      <textarea
        spellCheck={false}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        readOnly={props.readOnly}
      />
    );
  return <div className="code-editor" ref={mount} />;
}

export function LogDiff({
  before,
  after,
  appearance,
}: {
  before: string;
  after: string;
  appearance: Appearance;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true,
      dispose: (() => void) | undefined;
    void load()
      .then(() => {
        if (active) dispose = window.createLogDiff(ref.current!, before, after, appearance);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      dispose?.();
    };
  }, [before, after, appearance]);
  return failed ? (
    <div className="log-rows">
      <pre>{before}</pre>
      <hr />
      <pre>{after}</pre>
    </div>
  ) : (
    <div className="log-diff" ref={ref} />
  );
}
