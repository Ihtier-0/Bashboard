import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initialOutput,
  mergeOutput,
  records,
  sourceLabels,
  splitOutput,
  locations,
  plain,
} from '../../packages/ui/logs.ts';
import { searchRecords, pageFor, pageRanges, type Query } from '../../packages/ui/log-search.ts';

test('links preserve local path offsets and exclude terminal hyperlinks and remote locations', () => {
  const text = 'at "C:\\build output\\first.ts:8:5" and ./src/app.ts:91 (main.js:7)';
  const links = locations(text);
  assert.deepEqual(
    links.map((l) => [l.path, l.line]),
    [
      ['C:\\build output\\first.ts', 8],
      ['./src/app.ts', 91],
      ['main.js', 7],
    ],
  );
  assert.deepEqual(
    links.map((l) => text.slice(l.start, l.end)),
    ['C:\\build output\\first.ts:8:5', './src/app.ts:91', 'main.js:7'],
  );
  assert.deepEqual(
    locations('https://example.org/a.js //shared/f.txt \\\\server\\a.js file:///tmp/a.ts'),
    [],
  );
  assert.equal(plain('\x1b]8;;https://example.org\x07Label\x1b]8;;\x1b\\'), 'Label');
});

test('combined output reassembles partial lines and JSON despite intervening writes', () => {
  const stream = [
    { id: 'a', text: '\x1b[3' },
    { id: 'b', text: 'INFO begin\r\n{"level":"ERR' },
    { id: 'a', text: '3mWARNING foo\x1b[0m\r' },
    { id: 'b', text: 'OR","n":3}\n\nB' },
    { id: 'a', text: '\nA' },
  ];
  assert.deepEqual(records(stream), [
    { id: 'b', text: 'INFO begin' },
    { id: 'b', text: '{"level":"ERROR","n":3}' },
    { id: 'b', text: '' },
    { id: 'a', text: 'WARNING foo' },
    { id: 'b', text: 'B' },
    { id: 'a', text: 'A' },
  ]);
  assert.equal(records(stream, 'ERROR').length, 1);
  assert.deepEqual(records(stream, 'JSON'), records(stream, 'ERROR'));
  assert.equal(records(stream, 'WARN')[0].text, 'WARNING foo');
  assert.deepEqual(splitOutput('\r'), { lines: [], rest: '\r' });
  assert.deepEqual(splitOutput('foo\rbar\r\n'), { lines: ['foo', 'bar'], rest: '' });
  const cleared = mergeOutput(stream, { id: 'a', text: '' }, true, 500);
  assert.ok(records(cleared).every((r) => r.id === 'b'));
});

test('quiet scripts keep a share of the combined window and duplicate names have stable labels', () => {
  const input = [
    { id: 'a', text: 'a'.repeat(100) },
    { id: 'b', text: 'b'.repeat(200) },
    { id: 'c', text: 'see' },
  ];
  const result = initialOutput(input, 23);
  assert.deepEqual(
    result.map((e) => e.text.length),
    [10, 10, 3],
  );
  const names = sourceLabels([
    { id: 'a', name: 'Run' },
    { id: 'b', name: 'Run' },
    { id: 'c', name: 'One\nline' },
  ]);
  assert.notEqual(names.get('a'), names.get('b'));
  assert.equal(names.get('c'), 'One line');
});

const search = (lines: string[], pattern: string, options: Partial<Query> = {}) =>
  searchRecords({ lines, pattern, regex: false, sensitive: false, pretty: false, ...options });
test('search differentiates literal, case, formatted JSON and regex matches', () => {
  const plain = search(['foo.txt FOO.TXT fooatxt [foo]'], 'foo.txt');
  assert(typeof plain !== 'string');
  assert.deepEqual([...plain.hits], [0, 0, 7, 0, 8, 15]);
  for (const token of ['[]', '.*', '($)', '^?', '{3}', 'a\\b', 'é', '😀']) {
    const found = search([token], token);
    assert(typeof found !== 'string');
    assert.deepEqual([...found.hits], [0, 0, token.length]);
  }
  const exact = search(['Aa', 'aa'], 'Aa', { sensitive: true });
  assert(typeof exact !== 'string');
  assert.deepEqual([...exact.rows], [0]);
  const json = search(['{"msg":"fail"}', 'FAIL'], '"msg": "fail"', { pretty: true });
  assert(typeof json !== 'string');
  assert.deepEqual([...json.rows], [0]);
  assert.equal(search(['abc'], '[', { regex: true }), 'invalid');
  const anchors = search(['🟢 OK', 'pid 7'], '^|$', { regex: true });
  assert(typeof anchors !== 'string');
  assert.equal(anchors.hits.length, 12);
  assert.equal(search(['a'.repeat(150001)], 'a'), 'broad');
});
test('search navigates all pages, retains match order in filtered mode and bounds decorations', () => {
  const lines = Array.from({ length: 810 }, (_, i) => (i % 400 === 0 ? 'task ' + i : 'other'));
  const result = search(lines, 'task \\d+', { regex: true });
  assert(typeof result !== 'string');
  assert.deepEqual([...result.rows], [0, 400, 800]);
  assert.deepEqual(
    [0, 1, 2].map((i) => pageFor(result, i, false, 810)),
    [2, 1, 0],
  );
  assert.equal(pageFor(result, 0, true, 810), 0);
  assert.deepEqual(pageRanges(result, false, 210, 510, 1).get(400), [
    { start: 0, end: 8, current: true },
  ]);
  assert.deepEqual(pageRanges(result, true, 0, 3, 1).get(1), [{ start: 0, end: 8, current: true }]);
  const dense = search(['a'.repeat(10000)], 'a');
  assert(typeof dense !== 'string');
  const marks = pageRanges(dense, false, 0, 1, 9999).get(0)!;
  assert.equal(marks.length, 2001);
  assert.equal(marks.at(-1)?.current, true);
});
