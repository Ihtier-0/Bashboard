import { readFile } from 'node:fs/promises';
import { extendedExamples } from './extended-examples.mjs';

// This module runs only at build time for the test edition.
export async function examples() {
  const scripts = [];
  const workflows = [];
  const add = (id, name, category, shell, source, options = {}) =>
    scripts.push({
      id: 'demo-' + id,
      name,
      category,
      shell,
      source: source.trimEnd() + '\n',
      ...options,
    });
  const groups = JSON.parse(await readFile('tests/scripts.json', 'utf8'));
  for (const row of groups) {
    for (const entry of row.scripts ?? [row]) {
      const source = (await readFile('tests/' + entry.path, 'utf8')).replaceAll('\r\n', '\n');
      add(
        entry.path.split('/').pop().split('.')[0],
        entry.name,
        row.scripts ? row.name : /^[12]\./.test(entry.name) ? 'Test' : '',
        'bash',
        source,
        { legacy: true },
      );
    }
  }

  add(
    'terminal',
    'Interactive terminal · PTY',
    'Test',
    'node',
    `const {stdin, stdout} = process;
if (!stdin.isTTY || !stdout.isTTY) {
  console.error('Enable Interactive terminal (PTY) in Edit.');
  process.exit(1);
}
const readline = require('node:readline');
const colors = ['Mint', 'Sky', 'Coral'];
let choice = 0;
function draw() {
  const size = stdout.columns + 'x' + stdout.rows;
  stdout.write('\\r\\x1b[2K' + size + '  ' +
    colors.map((color, i) => i === choice ? '\\x1b[7m '+color+' \\x1b[0m' : ' '+color+' ').join(' '));
}
console.log('Choose a color with the arrow keys. Press Enter to confirm.');
readline.emitKeypressEvents(stdin);
stdin.setRawMode(true);
stdout.on('resize', draw);
stdin.on('keypress', (_, key) => {
  if (key.ctrl && key.name === 'c') {
    stdin.setRawMode(false);
    process.exit(130);
  }
  if (key.name === 'return' || key.name === 'enter') {
    stdin.setRawMode(false);
    stdin.pause();
    stdout.off('resize', draw);
    console.log('\\r\\nSelected: ' + colors[choice]);
    return;
  }
  if (['left', 'up'].includes(key.name)) choice = (choice+2)%3;
  if (['right', 'down'].includes(key.name)) choice = (choice+1)%3;
  draw();
});
draw();`,
    { pty: true },
  );

  add(
    'port-check',
    'TCP · Child process',
    'Monitoring',
    'node',
    `const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', \`
  const server = require('node:net').createServer(socket => socket.end());
  server.once('error', () => {
    console.error('Port 43127 is unavailable. Try again after freeing the port.');
    process.exit(1);
  });
  server.listen(43127, '127.0.0.1', () => {
    console.log('Listening on 127.0.0.1:43127. Child PID ' + process.pid);
    console.log('Open Processes, expand Process tree, then press Enter here to finish.');
  });
  setTimeout(() => process.exit(0), 90000).unref();
\`], { stdio: ['ignore', 'inherit', 'inherit'] });
process.stdin.once('data', () => child.kill());
child.on('exit', code => process.exit(code || 0));`,
    { portCheck: { protocol: 'TCP', port: 43127, graceSeconds: 5 } },
  );

  const shells = 'Shells';
  add(
    'sh',
    'sh · Arguments',
    shells,
    'sh',
    `#!/bin/sh
printf 'INFO argument = <%s>\\n' "$1"`,
    { args: ['one value with spaces'] },
  );
  add(
    'zsh',
    'Zsh · Array',
    shells,
    'zsh',
    `colors=(mint sky coral)
for color in "$colors[@]"; do print -r -- "INFO $color"; done`,
  );
  add(
    'wsl',
    'WSL · Linux environment',
    shells,
    'wsl',
    `#!/usr/bin/env bash
printf 'INFO Kernel %s\\n' "$(uname -sr)"
printf 'INFO Working directory %s\\n' "$PWD"`,
  );
  add(
    'ps',
    'Windows PowerShell · Table',
    shells,
    'powershell',
    `1..3 | ForEach-Object { [pscustomobject]@{ Number = $_; Square = $_ * $_ } } | Format-Table`,
  );
  add(
    'pwsh',
    'PowerShell 7 · JSON',
    shells,
    'pwsh',
    `@{ level='INFO'; runtime=$PSVersionTable.PSVersion.ToString(); example='Bashboard' } | ConvertTo-Json -Compress`,
  );
  add('cmd', 'CMD · Windows', shells, 'cmd', '@echo off\r\necho INFO Hello from CMD\r\nver');
  const code = 'Runtimes';
  add(
    'python',
    'Python · Environment',
    code,
    'python',
    `import os
print("INFO Hello, " + os.environ["DEMO_NAME"])`,
    { env: { DEMO_NAME: 'Bashboard' } },
  );
  add(
    'python3',
    'Python 3 · Summary',
    code,
    'python3',
    `import json, statistics
values = [2, 4, 6, 8]
print(json.dumps({"level":"INFO","mean":statistics.mean(values),"values":values}))`,
  );
  add(
    'node',
    'Node.js · Log levels',
    code,
    'node',
    `console.log('INFO Starting the log example');
console.warn('WARN This warning is intentional');
console.log(JSON.stringify({level:'ERROR', message:'Example only', exitCode:0}));`,
  );
  add(
    'inputs',
    'Run form · All field types',
    'Run parameters',
    'node',
    `const [name,count,format,dry,folder]=process.argv.slice(2);
const demo={name,count:Number(count),dry:dry==='true',folder,tokenProvided:Boolean(process.env.BASHBOARD_PARAM_TOKEN)};
console.log(format==='json'?JSON.stringify(demo):Object.entries(demo).map(([k,v])=>k+' = '+v).join('\\n'));`,
    {
      parameters: [
        {
          key: 'name',
          type: 'string',
          target: 'arg',
          required: true,
          label: 'Name',
          defaultValue: 'Ada Lovelace',
        },
        {
          key: 'count',
          type: 'number',
          target: 'arg',
          required: true,
          label: 'Copies',
          min: 1,
          max: 10,
          defaultValue: '2',
        },
        {
          key: 'format',
          type: 'select',
          target: 'arg',
          required: true,
          label: 'Format',
          choices: ['text', 'json'],
          defaultValue: 'json',
        },
        {
          key: 'dry',
          type: 'boolean',
          target: 'arg',
          required: false,
          label: 'Dry run',
          defaultValue: 'true',
        },
        { key: 'folder', type: 'path', target: 'arg', required: false, label: 'File or folder' },
        { key: 'token', type: 'secret', target: 'env', required: false, label: 'Demo token' },
      ],
    },
  );
  const files = 'Project files';
  add(
    'file',
    'Node.js · External file',
    files,
    'node',
    `import {basename} from 'node:path';
console.log('INFO Running', basename(process.argv[1]), 'in', process.cwd());`,
    { file: 'hello.mjs' },
  );
  add(
    'direct',
    'Direct · Executable file',
    files,
    'direct',
    '#!/bin/sh\necho "INFO Direct execution"',
    {
      file: 'direct.sh',
      winFile: 'direct.cmd',
      winSource: '@echo off\r\necho INFO Direct execution\r\n',
    },
  );
  add('bat', 'BAT · Windows file', files, 'cmd', '@echo off\r\necho INFO Batch file in %CD%', {
    file: 'hello.bat',
  });
  add(
    'npm',
    'npm · Local script',
    files,
    'npm',
    JSON.stringify(
      { name: 'bashboard-sample', private: true, scripts: { hello: 'node hello.mjs' } },
      null,
      2,
    ),
    { file: 'package.json', args: ['hello'] },
  );
  add('make', 'Make · Local target', files, 'make', 'hello:\n\t@echo INFO Hello from Make', {
    file: 'Makefile',
    args: ['hello'],
  });
  add(
    'task',
    'VS Code · Process task',
    files,
    'task',
    JSON.stringify(
      {
        version: '2.0.0',
        tasks: [{ type: 'process', label: 'Greet', command: 'node', args: ['hello.mjs'] }],
      },
      null,
      2,
    ),
    { file: '.vscode/tasks.json', args: ['node', 'hello.mjs'], projectCwd: true },
  );
  const part = (id, name, src) => add(id, name, 'Workflow steps · Node.js', 'node', src);
  part('fetch', 'Prepare data', `console.log(JSON.stringify({items:3, currency:'EUR'}));`);
  part('check', 'Validate sample', `setTimeout(()=>console.log('checks passed'),450);`);
  part(
    'join',
    'Show dependency outputs',
    `const inputs=Object.entries(process.env).filter(([key])=>/^BASHBOARD_STEP_\\d+$/.test(key));
console.log(JSON.stringify({level:'INFO',inputs:Object.fromEntries(inputs)}));`,
  );
  part(
    'retry',
    'Retry · Fails on first attempt',
    `const attempt=Number(process.env.BASHBOARD_ATTEMPT || 1);
console.log('Attempt',attempt);
if (attempt===1) {console.error('WARN Simulated failure for the retry example');process.exitCode=2;}
else console.log('INFO Recovered');`,
  );
  part(
    'fail',
    'Failure · Intentional exit 7',
    `console.error('ERROR Intentional failure for the branch example');process.exitCode=7;`,
  );
  part(
    'finish',
    'Finish · Dry run',
    `console.log('INFO Dry run complete. No changes were made.');`,
  );

  const step = (script, after = [], options = {}) => ({
    script: 'demo-' + script,
    after,
    retries: 0,
    confirm: false,
    passOutput: false,
    ...options,
  });
  part(
    'ask',
    'Enter a name · stdin',
    `const readline = require('node:readline');
const lines = readline.createInterface({ input: process.stdin });
process.stderr.write('Type your name here and press Enter: ');
lines.question('', answer => {
  lines.close();
  process.stdin.destroy();
  console.log('Hello, ' + answer.trim() + '!');
});`,
  );
  const flow = (id, name, steps, failFast = true, category) =>
    workflows.push({ id: 'demo-flow-' + id, revision: 1, name, steps, failFast, category });
  flow('sequence', '01 · Sequential', [step('fetch'), step('check', [1]), step('finish', [2])]);
  flow('parallel', '02 · Parallel branches + results', [
    step('fetch'),
    step('check'),
    step('join', [1, 2], { passOutput: true }),
  ]);
  flow('retry', '03 · Retry and recover', [step('retry', [], { retries: 1 }), step('finish', [1])]);
  flow('approval', '04 · Manual approval', [step('check'), step('finish', [1], { confirm: true })]);
  flow('fail', '05 · Fail fast (expected failure)', [
    step('fail'),
    step('check'),
    step('finish', [1, 2]),
  ]);
  flow(
    'continue',
    '06 · Independent branches (expected failure)',
    [step('fail'), step('check'), step('fetch', [1]), step('finish', [2])],
    false,
  );
  flow('stdin', '07 · Interactive input (stdin)', [
    step('fetch'),
    step('ask', [1]),
    step('join', [2], { passOutput: true }),
  ]);
  flow('form', '08 · Run with parameters', [
    step('inputs'),
    step('join', [1], { passOutput: true }),
  ]);
  flow('terminal', '09 · Interactive terminal (PTY)', [
    step('check'),
    step('terminal', [1]),
    step('finish', [2]),
  ]);
  const category = 'Folder runs';
  add(
    'target',
    'Choose a target',
    category,
    'node',
    "console.log('Preview for ' + process.argv[2]);",
    {
      parameters: [
        {
          key: 'target',
          label: 'Target',
          type: 'select',
          target: 'arg',
          required: true,
          choices: ['Local', 'Staging'],
          defaultValue: 'Local',
        },
      ],
    },
  );
  add(
    'context',
    'Runtime details',
    category,
    'node',
    "console.log('Node',process.version,process.platform,process.arch);",
  );
  workflows.push({
    id: 'demo-flow-folder',
    revision: 1,
    category,
    name: '10 · Review a preview',
    failFast: true,
    steps: [step('target'), step('join', [1], { passOutput: true, confirm: true })],
  });
  flow('timeline', '11 · Timeline and retries', [
    step('check'),
    step('retry', [], { retries: 1 }),
    step('join', [1, 2], { confirm: true, passOutput: true }),
    step('finish', [3]),
  ]);
  const profiles = extendedExamples({ add, part, step, flow });
  return { scripts, workflows, profiles };
}
