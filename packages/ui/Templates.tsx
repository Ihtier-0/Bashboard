import React from 'react';
import type { T } from './i18n.ts';

const interactiveRemote = 'printf "Name: "\nIFS= read -r name\nprintf "Hello, %s!\\n" "$name"\n';
// Each template opens as ordinary, unsaved inline code.
const templates = [
  [
    'bash',
    'Read a line',
    'set -eu\nprintf "Name: "\nIFS= read -r name\nprintf "Hello, %s!\\n" "$name"\n',
  ],
  [
    'pwsh',
    'List project files',
    "$ErrorActionPreference = 'Stop'\nGet-ChildItem -File | Select-Object Name, Length\n",
  ],
  [
    'python',
    'Read the environment',
    'import os\nfrom pathlib import Path\n\nprint("Directory", Path.cwd())\nprint("Environment", os.getenv("APP_ENV", "local"))\n',
  ],
  [
    'node',
    'Process workflow output',
    "const input = process.env.BASHBOARD_STEP_1 ?? '[]';\nconst data = JSON.parse(input);\nconsole.log(JSON.stringify({ count: Object.keys(data).length }));\n",
  ],
  ['cmd', 'List project files', '@echo off\r\ndir /b /a-d\r\n'],
  ['ssh-sh', 'Interactive terminal', interactiveRemote],
  ['docker-sh', 'Interactive terminal', interactiveRemote],
] as const;
export function TemplateSelect({
  t,
  available,
  apply,
}: {
  t: T;
  available: boolean;
  apply: (shell: string, code: string) => void;
}) {
  if (!available) return null;
  return (
    <select
      value=""
      className="template-select"
      aria-label={t('Start from a template')}
      onChange={(e) => {
        const item = templates[Number(e.target.value)];
        if (e.target.value && item) apply(item[0], item[2]);
      }}
    >
      <option value="">{t('Start from a template')}</option>
      {templates.map(([shell, title], i) => (
        <option value={i} key={shell}>
          {shell} · {t(title)}
        </option>
      ))}
    </select>
  );
}
