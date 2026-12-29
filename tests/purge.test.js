'use strict';
// 刪除對話要刪乾淨，而且只刪那一段的
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { open, until, wait } = require('./app');

const put = (f, s = 'x') => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
  return f;
};
// 照 Claude Code 真正的樣子，在各處放這段對話的東西
function scatter(a, sid, proj) {
  const c = a.cfg;
  return [
    put(path.join(c, 'projects', proj, sid, 'subagents', 'agent-1.jsonl')),
    put(path.join(c, 'file-history', sid, 'abc@v1')),
    put(path.join(c, 'session-env', sid, 'env')),
    put(path.join(c, 'todos', `${sid}-agent-${sid}.json`)),
    put(path.join(c, 'debug', sid + '.txt')),
    put(path.join(c, 'plans', `some-plan-of-${sid}.md`)),
    put(path.join(c, 'jobs', sid.slice(0, 8), 'state.json'), JSON.stringify({ sessionId: sid })),
    put(path.join(a.dir, 'tmp', 'claude', 'hash', sid, 'tasks', 'x.output')),
  ];
}
const walk = (d) =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? [path.join(d, e.name), ...walk(path.join(d, e.name))] : [path.join(d, e.name)]));
const traces = (a, sid) =>
  [a.cfg, path.join(a.dir, 'data'), path.join(a.dir, 'tmp')]
    .flatMap(walk)
    .filter((f) => f.includes(sid) || (fs.statSync(f).isFile() && fs.readFileSync(f, 'utf8').includes(sid)));

test('永久刪除：整台找不到這段對話的東西，別段的、專案的都不動', async (t) => {
  const a = await open(t),
    one = a.chat('Shop', '要刪的', ['問', '答'], 5),
    two = a.chat('Blog', '要留的', ['問', '答'], 5);
  scatter(a, one, 'Shop');
  const keep = [
    ...scatter(a, two, 'Blog'),
    put(path.join(a.proj('Shop'), 'code.js')),
    put(path.join(a.cfg, 'jobs', 'ffffffff', 'state.json'), JSON.stringify({ sessionId: two })),
    put(path.join(a.cfg, 'dev-mods', one.slice(0, 8), 'mod.js')),
    put(path.join(a.cfg, 'my-backup', two + '.jsonl')),
  ];
  put(
    path.join(a.cfg, 'history.jsonl'),
    [one, two, one].map((sessionId, i) => JSON.stringify({ display: '第' + i, sessionId })).join('\n') + '\n{壞掉的\n',
  );
  await a.post('/api/label', { sid: one, title: '改過的名字' });
  await a.post('/api/send', { sid: one, text: '看附檔', files: [{ name: 'a.txt', data: Buffer.from('內容').toString('base64') }] });
  await until(async () => (await a.one(one)).status === 'idle', '回覆好了');
  // 假的 Claude 不寫紀錄檔，自己補上附檔那句
  const day = path.join(a.dir, 'data', 'uploads', fs.readdirSync(path.join(a.dir, 'data', 'uploads'))[0]);
  const up = path.join(day, fs.readdirSync(day)[0]);
  const file = path.join(a.cfg, 'projects', 'Shop', one + '.jsonl');
  fs.appendFileSync(
    file,
    JSON.stringify({ type: 'user', message: { content: `看附檔\n\n［附檔 1 個］\n- ${path.join(up, 'a.txt')}` } }) + '\n',
  );
  assert.ok(fs.existsSync(up));

  const r = await a.post('/api/delete', { sid: one });
  assert.deepStrictEqual([r.code, r.left], [200, 0]);
  assert.strictEqual(await a.one(one), undefined);
  assert.deepStrictEqual(traces(a, one), []);
  assert.ok(!fs.existsSync(up), '附檔也刪掉');
  assert.ok(!fs.existsSync(path.dirname(file)), '空的專案紀錄資料夾也收掉');
  for (const f of keep) assert.ok(fs.existsSync(f), f);
  assert.strictEqual(
    fs.readFileSync(path.join(a.cfg, 'history.jsonl'), 'utf8'),
    `${JSON.stringify({ display: '第1', sessionId: two })}\n{壞掉的\n`,
  );
  assert.ok(!fs.readFileSync(path.join(a.dir, 'data', 'config.json.bak'), 'utf8').includes('改過的名字'), '備份裡的名稱也清掉');

  put(file, '{"type":"last-prompt"}\n'); // 背後的程序結束時又寫一次
  await until(() => !fs.existsSync(file), '又跑出來的也會再刪');
});
test('刪除：使用者自己的備份、別段也用到的附檔不動；被佔用的先記下來，之後會刪', { skip: process.platform !== 'win32' }, async (t) => {
  const a = await open(t),
    one = a.chat('Shop', '要刪的', ['問', '答'], 5),
    two = a.chat('Blog', '分出來的', ['問', '答'], 5),
    log = (sid, proj) => path.join(a.cfg, 'projects', proj, sid + '.jsonl'),
    up = (n) => path.join(a.dir, 'data', 'uploads', '2026-01-02', n, 'a.txt'),
    says = (n) => JSON.stringify({ type: 'user', message: { content: `看\n- ${up(n)}` } }) + '\n',
    mine = put(path.join(a.cfg, 'my-backup', one + '.jsonl')),
    busy = put(path.join(a.cfg, 'file-history', one, 'deep', 'er', 'x@v1')),
    other = put(path.join(a.cfg, 'session-env', one, 'env'));
  put(up('shared01'));
  put(up('only0001'));
  fs.appendFileSync(log(one, 'Shop'), says('shared01') + says('only0001'));
  fs.appendFileSync(log(two, 'Blog'), says('shared01'));
  const lock = spawn(
    'powershell.exe',
    ['-NoProfile', '-Command', "$f=[IO.File]::Open($env:F,'Open','Read','None'); 'ok'; [void][Console]::In.ReadLine(); $f.Close()"],
    { env: { ...process.env, F: busy }, windowsHide: true },
  );
  t.after(() => lock.kill());
  await new Promise((r) => lock.stdout.once('data', r));
  const s = Date.now(),
    r = await a.post('/api/delete', { sid: one });
  assert.deepStrictEqual([r.code, r.left], [200, 1]);
  assert.ok(Date.now() - s < 15000, '不能卡很久');
  assert.deepStrictEqual(
    [mine, up('shared01'), up('only0001'), other, busy].map((f) => fs.existsSync(f)),
    [true, true, false, false, true],
  );
  await wait(6000); // 刪除後的複查也過了
  lock.stdin.end('\n');
  await wait(500);
  assert.strictEqual((await a.post('/api/sweep')).left, 0);
  assert.deepStrictEqual([fs.existsSync(busy), fs.existsSync(mine)], [false, true]);

  // 沒刪掉的附檔之後也會刪；對話又還原回來的就不能刪，清單外面的位置也不碰
  const todo = path.join(a.dir, 'data', 'undeleted.json'),
    kept = put(path.join(a.cfg, 'file-history', two, 'x@v1')),
    outside = put(path.join(a.proj('Shop'), 'code.js'));
  put(up('late0001'));
  fs.writeFileSync(
    todo,
    JSON.stringify([
      { path: path.dirname(up('late0001')), sid: one },
      { path: path.dirname(kept), sid: two },
      { path: log(two, 'Blog'), sid: two },
      { path: outside, sid: one },
      { path: path.join(a.cfg, 'projects'), sid: one }, // 上一層的整個資料夾
    ]),
  );
  await a.post('/api/sweep');
  assert.deepStrictEqual(
    [up('late0001'), kept, log(two, 'Blog'), outside].map((f) => fs.existsSync(f)),
    [false, true, true, true],
  );
  assert.ok(!fs.existsSync(todo), '清單也清空');
});
test('清殘留：只清沒有對話的舊東西；不讓 Claude Code 自動刪對話', async (t) => {
  const a = await open(t),
    live = a.chat('Shop', '還在的', ['問', '答'], 5),
    old = '11111111-2222-4333-8444-555555555555',
    fresh = '99999999-2222-4333-8444-555555555555',
    dir = (id) => path.join(a.cfg, 'file-history', id);
  for (const id of [live, old, fresh]) put(path.join(dir(id), 'x@v1'));
  for (const id of [live, old]) fs.utimesSync(dir(id), 1e9, 1e9);
  put(path.join(a.cfg, 'history.jsonl'), [live, old].map((sessionId) => JSON.stringify({ sessionId })).join('\n') + '\n');
  put(path.join(a.cfg, 'settings.json'), '{"theme":"dark"}');
  const item = async (name) => (await (await fetch(a.url + '/api/health')).json()).items.find((x) => x.name === name);
  assert.strictEqual((await item('刪除後的殘留')).text, '1 個');
  assert.match((await item('對話保留')).text, /30 天/);
  const r = await a.post('/api/sweep');
  assert.deepStrictEqual([r.items, r.lines], [1, 1]);
  assert.deepStrictEqual(
    [live, old, fresh].map((id) => fs.existsSync(dir(id))),
    [true, false, true],
  );
  await a.post('/api/keep');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(a.cfg, 'settings.json'), 'utf8')), {
    theme: 'dark',
    cleanupPeriodDays: 3650,
  });
  assert.strictEqual((await item('對話保留')).state, 'ok');
  fs.writeFileSync(path.join(a.cfg, 'settings.json'), '{壞掉');
  assert.strictEqual((await a.post('/api/keep')).code, 500);
  assert.strictEqual(fs.readFileSync(path.join(a.cfg, 'settings.json'), 'utf8'), '{壞掉', '讀不懂的設定檔不能蓋掉');
});
test('意外：Claude 當掉、看不懂的內容、登入過期、設定存不進去，程式都還能用', async (t) => {
  const a = await open(t),
    sid = a.chat('Shop', '甲', ['問', '答'], 5),
    { pid } = await a.state(),
    said = async () => (await (await fetch(`${a.url}/api/messages?sid=${sid}`)).json()).msgs.map((m) => m.t).join('\n');
  await a.post('/api/send', { sid, text: '當掉' });
  await until(async () => (await said()).includes('突然結束了'), '說明 Claude 當掉了');
  await a.post('/api/send', { sid, text: '怪事' });
  await until(async () => (await said()).includes('收到：怪事'), '看不懂的略過，照樣回覆');
  await a.post('/api/send', { sid, text: '過期' });
  await until(async () => (await said()).includes('/login'), '告訴使用者怎麼重新登入');
  fs.mkdirSync(path.join(a.dir, 'data', 'config.json.tmp')); // 讓設定檔寫不進去（跟硬碟滿了一樣）
  assert.strictEqual((await a.post('/api/label', { sid, title: '新名字' })).code, 200);
  assert.strictEqual((await a.one(sid)).title, '新名字');
  await a.post('/api/send', { sid, text: '還好嗎' });
  await until(async () => (await said()).includes('收到：還好嗎'), '還能繼續聊');
  await wait(100);
  assert.strictEqual((await a.state()).pid, pid);
});
