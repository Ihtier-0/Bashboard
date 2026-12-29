import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Engine } from '../../packages/core/engine.ts';
import {
  bind,
  definitions,
  initialValues,
  type Parameter,
} from '../../packages/core/parameters.ts';
import { definition, type Script } from '../../packages/core/model.ts';
import { validRequest } from '../../packages/agent/protocol.ts';

const fields: Parameter[] = [
  { key: 'message', type: 'string', target: 'arg', required: true, defaultValue: 'Hi' },
  {
    key: 'amount',
    type: 'number',
    target: 'arg',
    required: true,
    min: -3,
    max: 30,
    defaultValue: '1',
  },
  { key: 'dry', type: 'boolean', target: 'arg', required: false },
  {
    key: 'format',
    type: 'select',
    target: 'arg',
    required: true,
    choices: ['table', 'json'],
    defaultValue: 'json',
  },
  { key: 'folder', type: 'path', target: 'arg', required: false },
  { key: 'token', type: 'secret', target: 'env', required: true },
];
const script: Script = {
  id: 'a',
  shell: process.execPath,
  name: 'Form',
  args: ['static'],
  cwd: '',
  category: 'Batch',
  env: {},
  path: '',
  parameters: fields,
};
test('parameter schema rejects duplicate names, hidden defaults, collisions, invalid bounds and shell-bound arguments', () => {
  const validate = (...p: Parameter[]) => definitions(p, script);
  assert.deepEqual(validate(...fields), fields);
  for (const bad of [
    { ...fields[5], defaultValue: 'literal' },
    { ...fields[5], target: 'arg' as const },
    { ...fields[0], key: 'API_TOKEN' },
    { ...fields[0], key: 'bad=key' },
    { ...fields[3], choices: ['x', 'x'] },
    { ...fields[1], max: -5 },
    { ...fields[1], min: NaN },
  ])
    assert.throws(() => validate(bad));
  assert.throws(() => validate(fields[0], { ...fields[1], key: 'MESSAGE' }));
  assert.throws(() =>
    definitions([fields[1]], { ...script, env: { bashboard_param_amount: 'STATIC' } }),
  );
  for (const shell of ['npm', 'cmd', 'make', 'task', 'direct']) {
    const target = { ...script, shell, path: 'run.bat' };
    assert.throws(() => definitions([fields[0]], target), /environment/);
    assert.doesNotThrow(() => definitions([{ ...fields[0], target: 'env' }], target));
  }
  const defaults = initialValues(fields);
  for (const bad of [
    { amount: '-4' },
    { amount: 'Infinity' },
    { amount: '1e2' },
    { amount: '0x10' },
    { message: ' ' },
    { message: 'a\0b' },
    { format: 'xml' },
    { dry: 'yes' },
    { extra: 'value' },
    { token: '' },
  ] as Record<string, string>[])
    assert.throws(() => bind(script, { ...defaults, token: 'value', ...bad }));
  assert.ok(!validRequest({ action: 'run', id: 'a', values: { token: 'value' } }));
  assert.deepEqual(bind(script, { token: 'once' }).args, [
    'static',
    'Hi',
    '1',
    'false',
    'json',
    '',
  ]);
});

test('restart validates new values before stopping the selected run and forgets them on Stop all', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bashboard-restart-'));
  const e = new Engine(join(root, 'scripts.json'));
  const row = () => e.snapshot().scripts[0];
  const wait = async (check: () => boolean) => {
    const deadline = Date.now() + 10000;
    while (!check()) {
      assert.ok(Date.now() < deadline, row().log);
      await delay(20);
    }
  };
  try {
    e.save(script, {
      original: null,
      value:
        'console.log(process.argv[3],process.env.BASHBOARD_PARAM_TOKEN);setTimeout(()=>{},25000)',
    });
    const previous = definition(row());
    const runId = e.run('a', { token: 'old-key', message: 'original' });
    await wait(() => row().log.includes('original'));
    const req = {
      action: 'restart' as const,
      id: 'a',
      runId,
      previous,
      values: { message: 'replacement', token: 'new-key' },
    };
    assert.ok(validRequest(req));
    assert.ok(!validRequest({ ...req, previous: undefined }));
    assert.throws(() => e.request({ ...req, values: { token: '' } }), /Enter a value/);
    assert.throws(() => e.request({ ...req, previous: { ...previous, name: 'stale' } }), /changed/);
    assert.equal(row().runId, runId);
    assert.equal(e.request(req), true);
    await wait(() => row().log.includes('replacement'));
    assert.notEqual(row().runId, runId);
    assert.throws(() => e.request(req), /changed/);
    assert.match(row().log, /redacted/);
    assert.doesNotMatch(JSON.stringify(e.snapshot()), /old-key|new-key/);
    e.request({ ...req, runId: row().runId });
    e.stopAll();
    await wait(() => !e.busy);
    assert.equal(row().history.length, 2);
  } finally {
    e.stopAll();
    await wait(() => !e.busy);
    e.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
test('one-shot values keep argv boundaries, redact both streams and never persist or leak through snapshots and preview', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bashboard input '));
  const config = join(root, 'scripts.json');
  let e = new Engine(config);
  const token = 'sensitive-run-value';
  const text = 'two words & echo hi > injected.txt $(echo example) | "quote" %foo%';
  try {
    e.save(script, {
      original: null,
      value: `console.log(JSON.stringify(process.argv.slice(2)));
   const key=process.env.BASHBOARD_PARAM_TOKEN;
   process.stdout.write(key.slice(0,4));console.error(key);
   setTimeout(()=>console.log(key.slice(4)),50);`,
    });
    e.close();
    e = new Engine(config);
    const previous = definition(e.snapshot().scripts[0]);
    assert.deepEqual(previous.parameters, fields);
    const values = {
      message: text,
      folder: 'C:\\two words\\example.txt',
      token,
      amount: '2.5',
      dry: 'true',
      format: 'table',
    };
    assert.throws(() =>
      e.request({ action: 'run', id: 'a', previous, values: { ...values, amount: '32' } }),
    );
    assert.throws(() => e.request({ action: 'runSequence', scripts: ['a'] }), /defaults/);
    assert.throws(
      () =>
        e.request({
          action: 'category',
          operation: 'run',
          category: 'Batch',
          targets: [{ id: 'a' }],
        }),
      /defaults/,
    );
    assert.throws(
      () => e.request({ action: 'run', id: 'a', previous: { ...previous, name: 'stale' }, values }),
      /changed/,
    );
    assert.equal(e.busy, false);
    const preview = e.request({ action: 'preview', id: 'a', previous });
    const copy = String(e.request({ action: 'copy', id: 'a', previous, values }));
    assert.ok(!copy.includes(token) && !JSON.stringify(preview).includes(token));
    const parts: string[] = [];
    e.on('output', (_id, chunk) => parts.push(chunk));
    const runId = String(e.request({ action: 'run', id: 'a', previous, values }));
    assert.throws(() => e.request({ action: 'restart', id: 'a' }), /parameters/);
    const deadline = Date.now() + 10000;
    while (e.busy) {
      assert.ok(Date.now() < deadline);
      await delay(20);
    }
    const result = e.snapshot().scripts[0];
    assert.equal(result.status, 'success', result.log);
    const expected = ['static', text, '2.5', 'true', 'table', values.folder];
    assert.ok(result.log.includes(JSON.stringify(expected)), result.log);
    assert.ok(!existsSync(join(root, 'injected.txt')));
    assert.ok(!parts.join('').includes(token));
    assert.equal(result.log.match(/\[redacted\]/g)?.length, 2);
    assert.ok(!JSON.stringify(e.snapshot()).includes(token));
    assert.ok(!String(e.request({ action: 'runLog', id: 'a', runId })).includes(token));
    assert.ok(!readFileSync(config, 'utf8').includes(token));
    assert.ok(!readFileSync(config + '.sqlite').includes(Buffer.from(token)));
  } finally {
    e.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
