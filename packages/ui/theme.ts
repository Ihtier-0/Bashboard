import { useLayoutEffect, useMemo, useState } from 'react';
import type { ITheme } from '@xterm/xterm';
import type { Preferences } from '../core/model.ts';

export const isVSCode = 'acquireVsCodeApi' in window;
type Themes = Pick<Preferences, 'theme' | 'vscodeTheme'>;
export const themeKey = (prefs: Themes) =>
  isVSCode && prefs.vscodeTheme !== undefined ? 'vscodeTheme' : 'theme';

export interface Appearance {
  light: boolean;
  terminal: ITheme;
  editor?: Record<string, string>;
  highContrast?: boolean;
}

// VS Code also sends translucent workbench colors as rgba(). Monaco expects hex.
function monacoColor(value: string) {
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return value;
  const rgb = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
  if (!rgb) return;
  const channels = rgb.slice(1, 4).map(Number);
  if (rgb[4]) channels.push(Math.round(Number(rgb[4]) * 255));
  return '#' + channels.map((n) => n.toString(16).padStart(2, '0')).join('');
}

// Canvas terminals and Monaco do not inherit webview CSS variables.
function editorPalette() {
  const style = getComputedStyle(document.body);
  const get = (name: string) => style.getPropertyValue('--vscode-' + name.replace('.', '-')).trim();
  const colors: Record<string, string> = {};
  for (const token of [
    'editor.background',
    'editor.foreground',
    'editor.selectionBackground',
    'editor.inactiveSelectionBackground',
    'editor.lineHighlightBackground',
    'editor.lineHighlightBorder',
    'editorCursor.foreground',
    'editorGutter.background',
    'editorLineNumber.foreground',
    'editorLineNumber.activeForeground',
    'editorWhitespace.foreground',
    'editorWidget.background',
    'editorWidget.foreground',
    'input.background',
    'input.foreground',
    'focusBorder',
  ]) {
    const color = monacoColor(get(token));
    if (color) colors[token] = color;
  }
  const terminal: ITheme = {
    background: get('terminal.background') || get('editor.background') || undefined,
    foreground: get('terminal.foreground') || get('editor.foreground') || undefined,
    selectionBackground:
      get('terminal.selectionBackground') || get('editor.selectionBackground') || undefined,
    cursor:
      get('terminalCursor.foreground') ||
      get('terminal.foreground') ||
      get('editor.foreground') ||
      undefined,
    cursorAccent:
      get('terminalCursor.background') ||
      get('terminal.background') ||
      get('editor.background') ||
      undefined,
  };
  for (const name of [
    'black',
    'red',
    'green',
    'yellow',
    'blue',
    'magenta',
    'cyan',
    'white',
    'brightBlack',
    'brightRed',
    'brightGreen',
    'brightYellow',
    'brightBlue',
    'brightMagenta',
    'brightCyan',
    'brightWhite',
  ] as const) {
    const color = get('terminal.ansi' + name[0].toUpperCase() + name.slice(1));
    if (color) terminal[name] = color;
  }
  const classes = document.body.classList;
  return {
    light: classes.contains('vscode-light') || classes.contains('vscode-high-contrast-light'),
    highContrast:
      classes.contains('vscode-high-contrast') || classes.contains('vscode-high-contrast-light'),
    terminal,
    editor: colors,
  };
}

export function useAppearance(prefs: Themes | undefined): Appearance {
  const mode = prefs?.[themeKey(prefs)] ?? 'system';
  const [revision, setRevision] = useState(0);
  const follow = isVSCode && mode === 'system';
  const appearance = useMemo(() => {
    if (follow) return editorPalette();
    const light =
      mode === 'light' ||
      (mode === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
    return {
      light,
      terminal: light
        ? {
            background: '#f8fafc',
            foreground: '#19242c',
            cursor: '#166b58',
            cursorAccent: '#f8fafc',
          }
        : { background: '#10141b', foreground: '#d9e2ef' },
    };
  }, [mode, follow, revision]);

  useLayoutEffect(() => {
    document.body.dataset.theme = appearance.light ? 'light' : 'dark';
    document.body.dataset.follow = follow ? 'vscode' : 'false';
  }, [appearance.light, follow]);

  useLayoutEffect(() => {
    if (mode !== 'system') return;
    const update = () => setRevision((n) => n + 1);
    if (follow) {
      // Switching between two dark themes may change only the color variables.
      const observer = new MutationObserver(update);
      observer.observe(document.documentElement, { attributeFilter: ['style'] });
      observer.observe(document.body, { attributeFilter: ['class', 'data-vscode-theme-id'] });
      return () => observer.disconnect();
    }
    const media = matchMedia('(prefers-color-scheme: light)');
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [mode, follow]);
  return appearance;
}
