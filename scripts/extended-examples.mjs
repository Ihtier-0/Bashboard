// Test-only fixtures. Every command is self-contained and runs on the Agent host.
export function extendedExamples({ add, part, step, flow }) {
  const local = (id, name, category, source, options) =>
    add(id, name, category, 'node', source, options);

  for (const [id, label] of [
    ['ssh', 'SSH'],
    ['docker', 'Docker'],
  ]) {
    const destination = 'bashboard-example.invalid';
    const category = 'Remote · Set destination first';
    const note =
      '# Edit this script and set a trusted ' +
      (id === 'ssh' ? 'SSH host alias' : 'running container name') +
      ' before running.\n';
    add(
      id,
      label + ' · System information',
      category,
      id + '-sh',
      note +
        `printf 'System: '
uname -s
printf 'Working directory: '
pwd`,
      { destination },
    );
    add(
      id + '-pty',
      label + ' · Interactive terminal',
      category,
      id + '-sh',
      note +
        `printf 'Type a nickname and press Enter: '
IFS= read -r name || exit 1
printf 'Hello, %s!\\n' "$name"`,
      { destination, pty: true },
    );
  }

  const schedules = [
    ['Daily · 09:00', { kind: 'daily', time: '09:00' }],
    ['Weekdays · 17:00', { kind: 'weekly', time: '17:00', days: [1, 2, 3, 4, 5] }],
    ['Interval · 5 minutes', { kind: 'interval', minutes: 5 }],
    ['Webhook · Local POST', { kind: 'webhook' }],
    ['Watch file · input.txt', { kind: 'file', path: 'input.txt' }],
    [
      'Watch folder · JSON files',
      { kind: 'folder', path: 'inbox', patterns: ['*.json'], recursive: true },
    ],
  ];
  for (const [name, schedule] of schedules) {
    const hint =
      schedule.kind === 'webhook'
        ? 'Enable the webhook in Automatic run. Use the local URL and token shown there for an empty POST.'
        : schedule.kind === 'file'
          ? 'Enable Automatic run, then edit input.txt in the sample project.'
          : schedule.kind === 'folder'
            ? 'Enable Automatic run, then save a JSON file in the sample inbox.'
            : 'Manage the schedule in Automatic run. Times use the Agent host clock.';
    local(
      'auto-' + schedule.kind,
      name,
      'Automation',
      `console.log('INFO', new Date().toISOString(), ${JSON.stringify(name)});
console.log(${JSON.stringify(hint)});`,
      { schedule },
    );
  }

  const monitoring = 'Monitoring';
  local(
    'udp',
    'UDP · Loopback listener',
    monitoring,
    `const socket = require('node:dgram').createSocket('udp4');
socket.on('error', error => { console.error(error.message); process.exit(1); });
socket.bind(43128, '127.0.0.1', () => {
  console.log('Listening on UDP 127.0.0.1:43128 for 30 seconds. Check Processes.');
  setTimeout(() => socket.close(), 30000);
});`,
    { portCheck: { protocol: 'UDP', port: 43128, graceSeconds: 5 } },
  );
  local(
    'missing',
    'TCP · Missing port (expected)',
    monitoring,
    `console.log('No listener will start. Check port 43129 in Processes after 2 seconds.');
console.log('Press Stop to cancel or wait for the worker to finish.');
setTimeout(() => console.log('Done'), 20000);`,
    { portCheck: { protocol: 'TCP', port: 43129, graceSeconds: 2 } },
  );
  local(
    'load',
    'CPU and RAM · 20 seconds',
    monitoring,
    `const memory = Buffer.alloc(16 * 1024 * 1024, 1);
console.log('Check CPU and memory in Processes. Press Stop or wait 20 seconds.');
let ticks = 0;
const timer = setInterval(() => {
  const until = performance.now() + 15;
  while (performance.now() < until) memory[ticks] ^= 1;
  if (++ticks % 20 === 0) console.log('Elapsed', ticks / 20, 's');
  if (ticks >= 400) clearInterval(timer);
}, 50);`,
  );

  const logs = 'Log tools';
  local(
    'rotation',
    'Large log · History rotation',
    logs,
    `// Over 1.5 million characters. Search history for a retained row such as 15000.
const { once } = require('node:events');
async function print() {
  const row = '0123456789'.repeat(10);
  for (let i = 1; i <= 16000; i++) {
    if (!process.stdout.write('INFO row ' + i + ' ' + row + '\\n')) await once(process.stdout, 'drain');
  }
  console.log('Done. Compare Output and History. Search for row 15000.');
}
print();`,
  );
  local(
    'stream',
    'Live JSON · Search and filter',
    logs,
    `let row = 0;
const timer = setInterval(() => {
  const level = ['INFO', 'INFO', 'WARN', 'ERROR'][row % 4];
  console.log(JSON.stringify({ level, id: ++row, message: 'Example event', metrics: { ms: row * 5 } }));
  if (row === 30) clearInterval(timer);
}, 250);`,
  );
  local(
    'progress',
    'Progress bar · PTY',
    logs,
    `let n = 0;
const timer = setInterval(() => {
  process.stdout.write('\\r\\x1b[2K\\x1b[36m' + '█'.repeat(n) + '░'.repeat(25 - n) + '\\x1b[0m ' + n * 4 + '%');
  if (n++ === 25) { clearInterval(timer); console.log('\\nComplete'); }
}, 160);`,
    { pty: true },
  );
  local(
    'links',
    'Open a source line',
    logs,
    `// Click the path in Output to open this sample.
console.log('INFO Click the file location below.');
console.log('"' + __filename + ':2:1"');`,
    { file: 'location.cjs' },
  );

  local(
    'slow',
    'Duration trend · Run workflow 19',
    'Statistics',
    `// Workflow 19 passes the previous duration sample to the next run.
const last = Object.entries(process.env).find(([key]) => /^BASHBOARD_STEP_\\d+$/.test(key));
const n = last ? Number(last[1]) + 1 : 1;
const ms = [250,300,350,400,450,1900][n - 1];
console.error('Sample', n, 'of 6 ·', ms, 'ms. Run workflow 19 and open Statistics.');
setTimeout(() => console.log(n), ms);`,
  );

  const profiles = [
    {
      id: 'demo-profile-dev',
      name: 'Demo · Dev',
      env: { DEMO_STAGE: 'Dev', DEMO_REGION: 'local' },
      secretKeys: [],
    },
    {
      id: 'demo-profile-prod',
      name: 'Demo · Production',
      env: { DEMO_STAGE: 'Production', DEMO_REGION: 'preview' },
      secretKeys: [],
    },
    { id: 'demo-profile-secret', name: 'Demo · Keychain', env: {}, secretKeys: ['DEMO_TOKEN'] },
  ];
  for (const profile of profiles.slice(0, 2)) {
    local(
      'profile-' + profile.id.split('-').pop(),
      profile.env.DEMO_STAGE + ' · Preview only',
      'Profiles',
      `const { DEMO_STAGE, DEMO_REGION } = process.env;
console.log('Preview only', { environment: DEMO_STAGE, region: DEMO_REGION });`,
      { profile: profile.id },
    );
  }
  local(
    'profile-secret',
    'Keychain · Set DEMO_TOKEN first',
    'Profiles',
    `// Set a dummy value in the Demo · Keychain profile under Settings.
console.log('Demo token available:', Boolean(process.env.DEMO_TOKEN));`,
    { profile: 'demo-profile-secret' },
  );
  local(
    'validate',
    'Required fields · Validation and masking',
    'Run parameters',
    `const [label, copies] = process.argv.slice(2);
console.log({label, copies: Number(copies)});
// Only demonstrate redaction with the specified dummy value.
if (process.env.BASHBOARD_PARAM_TOKEN === 'demo-123') console.log('Dummy token:', process.env.BASHBOARD_PARAM_TOKEN);
else console.log('Try demo-123 to see [redacted] in the log.');`,
    {
      parameters: [
        { key: 'label', type: 'string', target: 'arg', required: true, label: 'Report name' },
        {
          key: 'copies',
          type: 'number',
          target: 'arg',
          required: true,
          min: 1,
          max: 5,
          label: 'Copies (1 to 5)',
        },
        {
          key: 'token',
          type: 'secret',
          target: 'env',
          required: true,
          label: 'Enter demo-123 (dummy value only)',
        },
      ],
    },
  );

  part(
    'ask-city',
    'Enter a city · stdin',
    `const lines = require('node:readline').createInterface({input:process.stdin});
lines.question('', answer => {
  lines.close();
  process.stdin.destroy();
  console.log('City: ' + answer.trim());
});
process.stderr.write('Type a city and press Enter: ');`,
  );
  part(
    'build',
    'Build · Preview artifact',
    `console.log(JSON.stringify({artifact:'sample-app.zip',stage:'Dev',dryRun:true}));`,
  );
  local(
    'environment',
    'Choose an environment',
    'Run parameters',
    `console.log(JSON.stringify({artifact:'sample-app.zip',stage:process.argv[2],dryRun:true}));`,
    {
      parameters: [
        {
          key: 'stage',
          type: 'select',
          target: 'arg',
          required: true,
          label: 'Preview environment',
          choices: ['Dev', 'Production'],
          defaultValue: 'Dev',
        },
      ],
    },
  );
  part(
    'deploy',
    'Deploy · Simulation only',
    `const plan = JSON.parse(process.env.BASHBOARD_STEP_1 || '{"artifact":"sample-app.zip","stage":"Dev","dryRun":true}');
if (!plan.dryRun || !['Dev', 'Production'].includes(plan.stage)) throw Error('Invalid preview');
console.log('Simulated deployment of', plan.artifact, 'to', plan.stage);
console.log('No files, services or environments were changed.');`,
  );
  part(
    'transform',
    'Calculate invoice total',
    `const data = JSON.parse(process.env.BASHBOARD_STEP_1 || '{"items":3,"currency":"EUR"}');
if (!Number.isInteger(data.items) || data.items < 1) throw Error('Expected a positive quantity');
console.log(JSON.stringify({...data, unitPrice:12, total:data.items * 12}));`,
  );
  part(
    'save-report',
    'Validate and save sample JSON',
    `const { mkdtempSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const report = JSON.parse(process.env.BASHBOARD_STEP_2 || '{"items":3,"unitPrice":12,"currency":"EUR","total":36}');
if (report.currency !== 'EUR' || report.items * report.unitPrice !== report.total) throw Error('Invalid total');
const folder = mkdtempSync(join(require('node:os').tmpdir(), 'bashboard-invoice-'));
const file = join(folder, 'invoice.json');
writeFileSync(file, JSON.stringify(report, null, 2), {flag:'wx',mode:0o600});
console.log('Saved', report.total, report.currency);
console.log('"' + file + ':1:1"');`,
  );

  const transfer = 'Import & export';
  local(
    'transfer-info',
    'Invoice · Transfer guide',
    transfer,
    `console.log('Export this folder and import the file again.');
console.log('Open the imported workflow. Its steps should refer to copies of the original scripts.');`,
  );
  const passed = { passOutput: true };
  flow('deploy', '12 · Build → Test → Deploy (dry run)', [
    step('build'),
    step('check', [1]),
    step('deploy', [1, 2], passed),
  ]);
  flow('parallel-input', '13 · Parallel inputs', [
    step('ask'),
    step('ask-city'),
    step('join', [1, 2], passed),
  ]);
  flow('exhausted', '14 · Retries exhausted (expected failure)', [
    step('fail', [], { retries: 2 }),
    step('finish', [1]),
  ]);
  flow('dag', '15 · Multiple forks and joins', [
    step('fetch'),
    step('build'),
    step('check', [1]),
    step('transform', [1], passed),
    step('context', [2]),
    step('join', [3, 4], passed),
    step('check', [5, 6]),
    step('finish', [7]),
  ]);
  flow('cancel', '16 · Stop both workers (20 s)', [
    step('load'),
    step('missing'),
    step('finish', [1, 2]),
  ]);
  flow(
    'pipeline',
    '17 · Invoice → JSON file',
    [step('fetch'), step('transform', [1], passed), step('save-report', [2], passed)],
    true,
    transfer,
  );
  flow('environment', '18 · Select environment and approve', [
    step('environment'),
    step('deploy', [1], { passOutput: true, confirm: true }),
  ]);
  flow(
    'slow',
    '19 · Measure a slowdown',
    Array.from({ length: 6 }, (_, i) => (i ? step('slow', [i], passed) : step('slow'))),
  );
  return profiles;
}
