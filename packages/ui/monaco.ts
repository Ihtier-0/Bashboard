import type { Appearance } from './theme.ts';
import { editor } from 'monaco-editor/esm/vs/editor/editor.api.js';
import 'monaco-editor/esm/vs/basic-languages/shell/shell.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/powershell/powershell.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/bat/bat.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js';
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController.js';
import 'monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching.js';
declare const WORKER_CODE: string;
const url = URL.createObjectURL(new Blob([WORKER_CODE], { type: 'text/javascript' }));
self.MonacoEnvironment = { getWorker: () => new Worker(url) };
// Monaco shares its theme across the editors in one webview.
let current: Appearance | undefined;
function applyTheme(next: Appearance) {
  if (current === next) return;
  const base = next.light
    ? next.highContrast
      ? 'hc-light'
      : 'vs'
    : next.highContrast
      ? 'hc-black'
      : 'vs-dark';
  if (next.editor) {
    editor.defineTheme('bashboard-vscode', { base, inherit: true, rules: [], colors: next.editor });
    editor.setTheme('bashboard-vscode');
  } else editor.setTheme(base);
  current = next;
}
window.createBashboardEditor = (element, value, onChange) => {
  const instance = editor.create(element, {
    value,
    editContext: false,
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: 13,
    scrollBeyondLastLine: false,
    wordWrap: 'on',
    glyphMargin: false,
    lineNumbersMinChars: 3,
    folding: false,
    renderLineHighlight: 'line',
    tabSize: 2,
    padding: { top: 8 },
    fixedOverflowWidgets: true,
    ariaLabel: document.documentElement.lang === 'ru' ? 'Текст скрипта' : 'Script source',
  });
  const model = instance.getModel()!;
  const change = instance.onDidChangeModelContent(() => onChange(instance.getValue()));
  return {
    update(text, lang, appearance, readOnly) {
      if (text !== instance.getValue()) instance.setValue(text);
      if (lang !== model.getLanguageId()) editor.setModelLanguage(model, lang);
      applyTheme(appearance);
      instance.updateOptions({ readOnly });
    },
    dispose() {
      change.dispose();
      instance.dispose();
      model.dispose();
    },
  };
};

window.createLogDiff = (mount, before, after, appearance) => {
  applyTheme(appearance);
  const original = editor.createModel(before, 'plaintext'),
    modified = editor.createModel(after, 'plaintext');
  const diff = editor.createDiffEditor(mount, {
    automaticLayout: true,
    readOnly: true,
    originalEditable: false,
    ignoreTrimWhitespace: false,
    renderSideBySide: mount.clientWidth >= 650,
    wordWrap: 'on',
    maxComputationTime: 2000,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    renderOverviewRuler: false,
  });
  diff.setModel({ original, modified });
  return () => {
    diff.dispose();
    original.dispose();
    modified.dispose();
  };
};
