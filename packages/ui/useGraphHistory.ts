import { useEffect, useRef, useState } from 'react';
import type { Workflow } from '../core/workflow.ts';

type Frame = { draft: Workflow; index: number };
const limit = 100;

// Edits create immutable workflow definitions. Keep references and the selection together.
export function useGraphHistory(
  draft: Workflow | undefined,
  index: number,
  blocked: boolean,
  restore: (draft: Workflow, index: number, dirty: boolean) => void,
) {
  const [past, setPast] = useState<Frame[]>([]);
  const [future, setFuture] = useState<Frame[]>([]);
  const first = useRef<Workflow | undefined>(undefined);
  const naming = useRef(false);
  function reset() {
    first.current = undefined;
    naming.current = false;
    setPast([]);
    setFuture([]);
  }
  function record(nameChange: boolean) {
    if (!draft) return;
    first.current ??= draft;
    if (!nameChange || !naming.current) setPast([...past, { draft, index }].slice(-limit));
    naming.current = nameChange;
    setFuture([]);
  }
  function move(redo: boolean) {
    const stack = redo ? future : past;
    const frame = stack.at(-1);
    if (!draft || blocked || !frame) return;
    naming.current = false;
    const current = { draft, index };
    setPast(redo ? [...past, current] : past.slice(0, -1));
    setFuture(redo ? future.slice(0, -1) : [...future, current]);
    restore(frame.draft, frame.index, frame.draft !== first.current);
  }
  useEffect(() => {
    if (!draft || blocked) return;
    const handle = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        document.querySelector('dialog[open]')
      )
        return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('textarea,input:not([type=checkbox]),[contenteditable=true],.monaco-editor')
      )
        return;
      const z = event.code === 'KeyZ' || event.key.toLowerCase() === 'z';
      const y = event.code === 'KeyY' || event.key.toLowerCase() === 'y';
      if (!z && !y) return;
      event.preventDefault();
      event.stopPropagation();
      move(y || event.shiftKey);
    };
    window.addEventListener('keydown', handle, true);
    return () => window.removeEventListener('keydown', handle, true);
  });
  return {
    record,
    reset,
    finishNaming: () => {
      naming.current = false;
    },
    undo: () => move(false),
    redo: () => move(true),
    canUndo: !!past.length,
    canRedo: !!future.length,
  };
}
