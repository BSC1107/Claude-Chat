'use strict';
// 一鍵復原和改動總覽
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { open, until } = require('./app');
const undo = require('../lib/undo');
const { parseLine, changesOf } = require('../lib/sessions');

test('改動總覽：同一個檔案算一起，失敗的不算，最近改的在上面', () => {
  const step = (file, a, b, more) => ({ r: 't', ts: b, diff: { file, edits: [[a, b]] }, ...more });
  const r = changesOf([
    step('D:\\x\\a.js', '1', '2'),
    step('D:\\x\\b.js', '', '新'),
    step('d:/x/a.js', '2', '3'),
    step('D:\\x\\c.js', '', '沒成功', { err: 'x' }),
    { r: 'a', t: '好' },
  ]);
  assert.deepStrictEqual(
    r.map((x) => [path.basename(x.file), x.n, x.edits]),
    [
      [
        'a.js',
        2,
        [
          ['1', '2'],
          ['2', '3'],
        ],
      ],
      ['b.js', 1, [['', '新']]],
    ],
  );
});
test('連續復原：第二次沒動到的檔案，中間改過的還是會提醒', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.after(() => undo.forget('test-mark'));
  const [a, b] = ['a', 'b'].map((n) => path.join(dir, n));
  for (const f of [a, b]) fs.writeFileSync(f, '一');
  await undo.keep('test-mark', [a, b]);
  for (const f of [a, b]) fs.writeFileSync(f, '二');
  await undo.mark('test-mark', [a, b]);
  fs.writeFileSync(b, '自己改的');
  await undo.keep('test-mark', [a]);
  fs.writeFileSync(a, '三');
  await undo.mark('test-mark', [a]);
  assert.deepStrictEqual(await undo.touched('test-mark'), [b]);
});
test('紀錄檔裡失敗的步驟記得原因', () => {
  const meta = { bad: new Map() };
  parseLine(
    JSON.stringify({
      type: 'user',
      toolUseResult: 'x',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: '找不到' }] },
    }),
    meta,
  );
  assert.deepStrictEqual([...meta.bad], [['t1', '找不到']]);
});
test('復原：還原到那句話之前；反悔可以取消，連自己改的都救得回來', async (t) => {
  const a = await open(t),
    sid = a.chat('Shop', '甲', ['問', '答'], 5),
    f = path.join(a.proj('Shop'), 'cart.js'),
    read = () => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null),
    msgs = async () => (await (await fetch(`${a.url}/api/messages?sid=${sid}`)).json()).msgs,
    say = async (text) => {
      await a.post('/api/send', { sid, text });
      await until(async () => (await a.one(sid)).status === 'idle' && (await msgs()).some((m) => m.t.startsWith('收到：' + text)), text);
    };
  await say('改檔一');
  await say('改檔二');
  const [one, two] = (await msgs()).filter((m) => m.back);
  assert.deepStrictEqual(
    (await (await fetch(`${a.url}/api/changes?sid=${sid}`)).json()).map((x) => [x.name, x.n]),
    [['cart.js', 2]],
  );

  const undo = (action, id) => a.post('/api/undo', { sid, action, id });
  const see = await undo('look', two.id);
  assert.deepStrictEqual([see.files.map((x) => x.name), read()], [['cart.js'], '改檔二'], '只是看，不能動到檔案');
  fs.writeFileSync(f, '自己後來改的');
  assert.strictEqual((await undo('do', two.id)).code, 200);
  assert.strictEqual(read(), '改檔一');
  assert.ok((await a.one(sid)).undone);
  assert.strictEqual((await undo('back')).n, 1);
  assert.strictEqual(read(), '自己後來改的');
  assert.strictEqual((await undo('back')).code, 404);

  await undo('do', two.id);
  fs.writeFileSync(f, '復原後又改的');
  const no = await undo('back');
  assert.deepStrictEqual([no.code, no.touched, read()], [409, ['cart.js'], '復原後又改的'], '先問，不能直接蓋掉');
  assert.strictEqual((await a.post('/api/undo', { sid, action: 'back', force: true })).n, 1);
  assert.strictEqual(read(), '自己後來改的');

  await undo('do', one.id);
  assert.strictEqual(read(), null, '那時候還沒有這個檔案');
  await undo('back');
  assert.strictEqual(read(), '自己後來改的');

  await undo('do', two.id);
  await undo('do', one.id);
  assert.strictEqual(read(), null);
  await undo('back');
  assert.strictEqual(read(), '自己後來改的', '連續復原兩次再取消，要回到最初的樣子');

  await undo('do', two.id);
  fs.writeFileSync(f, '兩次復原中間改的');
  await undo('do', one.id);
  assert.strictEqual(read(), null);
  await undo('back');
  assert.strictEqual(read(), '兩次復原中間改的', '中間自己改的不能不見');

  await undo('do', two.id);
  await say('改檔三');
  assert.ok(
    (await msgs()).some((m) => m.t.startsWith('收到：改檔三') && m.t.includes('被還原過')),
    '要告訴 Claude 檔案換過了',
  );
  assert.strictEqual((await undo('back')).code, 404, '開始做新的事之後就不能取消，免得蓋掉新改的');
  assert.ok(read().startsWith('改檔三'));

  assert.strictEqual((await undo('look', '不存在')).code, 409);
  await a.post('/api/send', { sid, text: '慢' });
  assert.strictEqual((await undo('do', two.id)).code, 409, '執行中不能復原');
});
test('復原沒成功之後自己又改過：再復原一次、取消，要回到自己改的', async (t) => {
  const a = await open(t),
    sid = a.chat('Shop', '甲', ['問', '答'], 5),
    f = path.join(a.proj('Shop'), 'cart.js'),
    msgs = async () => (await (await fetch(`${a.url}/api/messages?sid=${sid}`)).json()).msgs;
  for (const text of ['改檔一', '改檔二', '改檔還原會失敗']) {
    await a.post('/api/send', { sid, text });
    await until(async () => (await a.one(sid)).status === 'idle' && (await msgs()).some((m) => m.t.startsWith('收到：' + text)), text);
  }
  const back = (await msgs()).filter((m) => m.back);
  const undo = (action, id) => a.post('/api/undo', { sid, action, id });
  assert.strictEqual((await undo('do', back[2].id)).code, 500);
  fs.writeFileSync(f, '失敗後自己改的');
  assert.strictEqual((await undo('do', back[1].id)).code, 200);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '改檔一');
  await undo('back');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '失敗後自己改的');
});
