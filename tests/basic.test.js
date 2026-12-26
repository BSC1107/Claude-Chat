'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseLine, stepOf, strip } = require('../lib/sessions');
const { zh } = require('../lib/commands');
const { riskOf } = require('../lib/policy');
const line = (o) => JSON.stringify(o);

test('讀出使用者訊息，去掉系統標籤、列出附圖', () => {
  const m = parseLine(
    line({
      type: 'user',
      timestamp: 'T',
      message: { content: [{ type: 'text', text: '你好<system-reminder>內部</system-reminder>' }, { type: 'image' }] },
    }),
  );
  assert.deepStrictEqual(m, [{ r: 'u', t: '你好\n［附圖 1 張］', ts: 'T', pics: 1 }]);
  assert.strictEqual(strip('<system-reminder>x</system-reminder>'), '');
});
test('忙的時候插進來說的話也讀得到；別的程式和背景通知不算', () => {
  const q = (x) => line({ type: 'attachment', uuid: 'A', timestamp: 'T', attachment: { type: 'queued_command', source_uuid: 'S', ...x } });
  const human = { commandMode: 'prompt', origin: { kind: 'human' } };
  assert.deepStrictEqual(parseLine(q({ ...human, prompt: '等一下' })), [{ r: 'u', t: '等一下', ts: 'T', id: 'S' }]);
  assert.deepStrictEqual(parseLine(q({ ...human, prompt: [{ type: 'text', text: '看圖' }, { type: 'image' }] })), [
    { r: 'u', t: '看圖\n［附圖 1 張］', ts: 'T', id: 'S', pics: 1 },
  ]);
  assert.deepStrictEqual(parseLine(q({ commandMode: 'prompt', origin: { kind: 'peer' }, prompt: 'x' })), []);
  assert.deepStrictEqual(parseLine(q({ commandMode: 'task-notification', origin: { kind: 'task-notification' }, prompt: 'x' })), []);
});
test('工具結果、子代理、系統訊息不顯示', () => {
  assert.deepStrictEqual(parseLine(line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } })), []);
  assert.deepStrictEqual(
    parseLine(line({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'x' }] } })),
    [],
  );
  assert.deepStrictEqual(parseLine(line({ type: 'user', isMeta: true, message: { content: 'x' } })), []);
  assert.deepStrictEqual(parseLine('{"type":"user", 壞掉的行'), []);
});
test('回覆和工具步驟', () => {
  const m = parseLine(
    line({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: '好' },
          { type: 'tool_use', name: 'Edit', input: { file_path: 'C:\\a\\b.txt', old_string: '1', new_string: '2' } },
        ],
      },
    }),
  );
  assert.strictEqual(m[0].t, '好');
  assert.strictEqual(m[1].t, '修改 b.txt');
  assert.deepStrictEqual(m[1].diff.edits, [['1', '2']]);
  assert.strictEqual(stepOf('mcp__x__y', {}).t, '使用 x / y');
});
test('高風險指令會被認出來，一般指令不會', () => {
  for (const c of ['git push origin main', 'rm -rf src', 'git reset --hard', 'npm publish']) assert.ok(riskOf('Bash', { command: c }), c);
  for (const c of ['npm test', 'git status', 'ls -la']) assert.strictEqual(riskOf('Bash', { command: c }), '', c);
});
test('/ 指令換成中文說明；外掛的也認得，自己寫的和不認識的不動', () => {
  assert.strictEqual(zh({ name: 'context', desc: 'Show current context usage', hint: '' }).desc, '看這段對話目前用了多少長度');
  assert.strictEqual(zh({ name: 'pdf-viewer:open', desc: 'Open a PDF', hint: '[path-or-url]' }).hint, '[路徑或網址]');
  for (const c of [
    { name: 'run', desc: '跑我的專案', hint: '' },
    { name: 'my-tool', desc: 'Mine', hint: '' },
    { name: 'constructor', desc: 'x', hint: '' },
  ])
    assert.strictEqual(zh(c), c);
});
