'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { open, until, wait } = require('./app');

test('做完再重新啟動：執行中不動、可以取消，全部做完才換', async (t) => {
  const a = await open(t),
    sid = a.chat('Shop', '甲', ['問', '答'], 5),
    { pid } = await a.state(),
    get = async () => (await a.one(sid)).status;
  assert.strictEqual((await a.post('/api/send', { sid, text: '慢慢做' })).code, 200);
  await until(async () => (await get()) === 'working', '開始執行');
  assert.strictEqual((await a.post('/api/restart')).code, 409); // 沒有指定要中斷就不重新啟動
  await a.post('/api/later', { kind: 'restart' });
  assert.strictEqual((await a.state()).later, 'restart');
  await a.post('/api/later', {});
  assert.strictEqual((await a.state()).later, '');
  await a.post('/api/later', { kind: 'restart' });
  await wait(4000);
  assert.strictEqual((await a.state()).pid, pid);
  await a.post('/api/send', { sid, text: '好了' });
  await until(async () => (await get()) === 'idle', '做完');
  const s = await until(async () => {
    const x = await a.state();
    return x.pid !== pid && x;
  }, '自己重新啟動');
  assert.strictEqual(s.later, '');
});
test('批准：一般指令可以記住，高風險的不行；拒絕會帶上理由', async (t) => {
  const a = await open(t),
    sid = a.chat('Shop', '甲', ['問', '答'], 5),
    next = () => until(async () => (await a.state()).decisions[0], '等批准'),
    last = async () => (await (await fetch(`${a.url}/api/messages?sid=${sid}`)).json()).msgs.at(-1).t;
  await a.post('/api/send', { sid, text: '批准' });
  let d = await next();
  assert.ok(d.canAlways && !d.risk);
  assert.match(d.plain.what, /執行這個專案的測試/); // 白話說明一起送到畫面
  assert.strictEqual((await a.one(sid)).status, 'waiting');
  await a.post('/api/decide', { id: d.id, action: 'allow' });
  await until(async () => (await last()) === '已批准', '批准後繼續');
  await a.post('/api/send', { sid, text: '危險' });
  d = await next();
  assert.ok(d.risk && !d.canAlways);
  assert.match(d.plain.what, /上傳/);
  assert.ok(d.plain.effect && d.plain.undo);
  assert.strictEqual((await a.post('/api/decide', { id: d.id, action: 'always' })).code, 400);
  await a.post('/api/decide', { id: d.id, action: 'deny', message: '先不要' });
  await until(async () => /先不要/.test(await last()), '拒絕後繼續');
});
test('程式壞掉時不換過去：重新啟動先試跑，打不開就留在原本的', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-')),
    from = path.join(__dirname, '..');
  for (const f of ['server.js', 'package.json', 'lib', 'runtime', 'public'])
    fs.cpSync(path.join(from, f), path.join(root, f), { recursive: true });
  const a = await open(t, { root }),
    { pid } = await a.state();
  t.after(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); // 程式關掉之後才刪得掉
    } catch {
      /* 防毒還在掃：暫存資料夾，留著也沒關係 */
    }
  });
  for (const [f, bad] of [
    ['lib/routes.js', '這不是程式 ('],
    ['lib/routes.js', "throw new Error('壞了');"],
    ['public/base.js', 'function ('],
    ['public/side.js', 'const toast = 1;'], // 自己沒錯，但和別的檔案撞名
    ['public/index.html', '<title>Claude Chat</title><script src="nope.js"></script>'],
  ]) {
    const at = path.join(root, f),
      was = fs.readFileSync(at);
    fs.writeFileSync(at, bad);
    const r = await a.post('/api/restart');
    assert.strictEqual(r.code, 500, f + bad);
    assert.match(r.error, /新的程式打不開/);
    assert.strictEqual((await a.state()).pid, pid);
    fs.writeFileSync(at, was);
  }
  assert.match(fs.readFileSync(path.join(a.dir, 'data', 'error.log'), 'utf8'), /打不開[\s\S]*壞了/);
  assert.strictEqual((await a.post('/api/restart')).code, 200);
  await until(async () => (await a.state()).pid !== pid, '修好後換得過去');
});
test('打不開時會跳出訊息：程式壞掉、連接埠被別的程式用掉', async (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-')),
    busy = http.createServer((q, r) => r.end('別的程式'));
  t.after(() => (busy.close(), fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })));
  await new Promise((r) => busy.listen(0, '127.0.0.1', r));
  const log = path.join(d, 'window.log'),
    start = (root) =>
      new Promise((ok) => {
        const env = {
          ...process.env,
          CHAT_PORT: String(busy.address().port),
          CHAT_DATA: path.join(d, 'data'),
          CLAUDE_CONFIG_DIR: path.join(d, 'claude'),
        };
        delete env.NODE_TEST_CONTEXT;
        env.NODE_OPTIONS = `--require "${path.join(__dirname, 'fake-window.js').replace(/\\/g, '/')}"`;
        spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: 'ignore', windowsHide: true }).on('exit', ok);
      });
  assert.strictEqual(await start(path.join(__dirname, '..')), 1);
  if (process.platform === 'win32') assert.match(fs.readFileSync(log, 'utf8'), /^tell .*被別的程式用掉了/);
  assert.ok(!/^open/m.test(fs.readFileSync(log, 'utf8')), '不要開視窗連到別的程式');
  const root = path.join(d, 'app');
  for (const f of ['server.js', 'package.json', 'lib', 'runtime', 'public'])
    fs.cpSync(path.join(__dirname, '..', f), path.join(root, f), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'routes.js'), "throw new Error('壞了');");
  assert.strictEqual(await start(root), 1);
  if (process.platform === 'win32') assert.match(fs.readFileSync(log, 'utf8'), /tell .*打不開.*壞了/);
});
test('紀錄檔暫時被別的程式鎖住：還在清單上，解開後讀得到', { skip: process.platform !== 'win32' }, async (t) => {
  const a = await open(t),
    sid = a.chat('Shop', '甲', ['問', '答'], 5),
    file = path.join(a.cfg, 'projects', 'Shop', sid + '.jsonl'),
    read = async () => (await fetch(`${a.url}/api/messages?sid=${sid}`)).status;
  assert.strictEqual((await a.one(sid)).title, '甲');
  fs.appendFileSync(file, '\n'); // 內容變了，要重讀
  const lock = spawn(
    'powershell.exe',
    ['-NoProfile', '-Command', "$f=[IO.File]::Open($env:F,'Open','Read','None'); 'ok'; [void][Console]::In.ReadLine(); $f.Close()"],
    { env: { ...process.env, F: file }, windowsHide: true },
  );
  t.after(() => lock.kill());
  await new Promise((r) => lock.stdout.once('data', r));
  assert.strictEqual((await a.one(sid))?.title, '甲');
  assert.strictEqual(await read(), 500, '不是「不在了」，畫面才會留在原地再試');
  lock.stdin.end('\n');
  await until(async () => (await read()) === 200, '解開後讀得到');
});
test('網路資料夾連不到：畫面不會跟著卡住，照樣能重新啟動', { skip: process.platform !== 'win32' }, async (t) => {
  const a = await open(t),
    sid = a.chat('Shop', '甲', ['問', '答'], 5),
    file = path.join(a.cfg, 'projects', 'Shop', sid + '.jsonl'),
    { pid } = await a.state();
  fs.writeFileSync(
    file,
    fs.readFileSync(file, 'utf8').replaceAll(JSON.stringify(a.proj('Shop')), JSON.stringify('\\\\192.0.2.77\\share\\proj')),
  );
  const s = Date.now();
  assert.strictEqual((await a.one(sid)).gone, true);
  await a.state();
  assert.ok(Date.now() - s < 4000, `${Date.now() - s} ms`);
  assert.strictEqual((await a.post('/api/restart')).code, 200);
  await until(async () => (await a.state()).pid !== pid, '重新啟動');
});
test('只收自己畫面的請求', async (t) => {
  const a = await open(t),
    post = (headers) =>
      fetch(a.url + '/api/later', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: a.url, ...headers },
        body: '{}',
      });
  assert.strictEqual((await post({})).status, 403, '沒有帶畫面裡的鑰匙');
  assert.strictEqual((await post({ 'X-Chat-Key': 'x' })).status, 403);
  assert.strictEqual((await post({ 'X-Chat-Key': await a.key() })).status, 200);
  assert.strictEqual(
    (
      await fetch(a.url + '/api/quit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example', 'X-Chat-Key': await a.key() },
        body: '{}',
      })
    ).status,
    403,
  );
});
test('其他網站和這台電腦上別的服務，連讀都不行', async (t) => {
  const a = await open(t),
    get = (site) =>
      new Promise((ok) =>
        http.get(a.url + '/api/state', { headers: site ? { 'Sec-Fetch-Site': site } : {} }, (r) => {
          r.resume();
          ok(r.statusCode);
        }),
      );
  assert.deepStrictEqual([await get('cross-site'), await get('same-site'), await get('same-origin'), await get('')], [403, 403, 200, 200]);
});
test('叫停沒有反應時會強制結束，之後可以再送', async (t) => {
  const a = await open(t),
    sid = a.chat('Shop', '甲', ['問', '答'], 5),
    msgs = async () => (await (await fetch(`${a.url}/api/messages?sid=${sid}`)).json()).msgs.map((m) => m.t).join('\n');
  await a.post('/api/send', { sid, text: '卡住' });
  await until(async () => /cart/.test((await a.one(sid)).activity), '執行');
  assert.strictEqual((await a.post('/api/stop', { sid })).code, 200);
  await until(async () => (await a.one(sid)).status === 'off', '強制結束');
  assert.match(await msgs(), /已經強制結束/);
  await a.post('/api/send', { sid, text: '再來' });
  await until(async () => /收到：再來/.test(await msgs()), '可以接續');
});
test('漏接的錯誤：程式不會關掉，會寫進紀錄', async (t) => {
  const a = await open(t),
    sid = a.chat('Shop', '甲', ['問', '答'], 5),
    { pid } = await a.state();
  await a.post('/api/send', { sid, text: '出錯' });
  await until(() => {
    const s = fs.readFileSync(path.join(a.dir, 'data', 'error.log'), 'utf8');
    return s.includes('錯誤一') && s.includes('錯誤二');
  }, '寫進紀錄');
  assert.strictEqual((await a.state()).pid, pid);
});
test('關視窗時還有對話在執行：按否會把視窗開回來（重新啟動過也一樣），按是才結束；畫面問過的不再問', async (t) => {
  const a = await open(t, { window: true });
  const sid = a.chat('Shop', 'x', ['問', '答'], 5);
  const log = (n = 0) => fs.readFileSync(path.join(a.dir, 'window.log'), 'utf8').trim().split('\n').slice(n).join();
  await until(() => log() === 'open', '啟動時開視窗');
  const { pid } = await a.state();
  await a.post('/api/restart');
  await until(async () => (await a.state()).pid !== pid, '重新啟動');
  assert.strictEqual(log(), 'open', '重新啟動時視窗還在，不用再開');

  // 像視窗一樣連上，再關掉
  const visit = async (bye) => {
    const stop = new AbortController();
    await fetch(a.url + '/api/events', { signal: stop.signal });
    await a.post('/api/bye', bye);
    stop.abort();
  };
  await a.post('/api/send', { sid, text: '慢' });
  await visit({});
  await until(() => log(1) === 'ask,open', '按否：視窗開回來');
  assert.strictEqual((await a.one(sid)).status, 'working', '對話照常繼續');
  await visit({ sure: true, key: await a.key() });
  await until(a.gone, '已經問過：直接結束');
  assert.strictEqual(log(1), 'ask,open', '沒有再問一次');
});

test('設定檔壞掉：用備份救回名稱和釘選，壞的那份留著', (t) => {
  const { load, write } = require('../lib/config'),
    d = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-')),
    f = path.join(d, 'config.json');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  assert.deepStrictEqual(load(f), { sessions: {} });
  write(f, { sessions: { a: { title: '一' } } });
  write(f, { sessions: { a: { title: '二' } } });
  fs.writeFileSync(f, '{"sessions": {"a"');
  assert.strictEqual(load(f).sessions.a.title, '一');
  assert.ok(fs.existsSync(f + '.broken'));
  write(f, { sessions: { a: { title: '三' } } });
  assert.strictEqual(load(f).sessions.a.title, '三');
  assert.strictEqual(load(f + '.bak').sessions.a.title, '一', '壞掉的不能蓋掉備份');
});
test('背景工作還在跑：不算做完，不能重新啟動或刪除；可以單獨停掉', async (t) => {
  const a = await open(t),
    sid = a.chat('Shop', '甲', ['問', '答'], 5),
    { pid } = await a.state();
  await a.post('/api/send', { sid, text: '背景' });
  await until(async () => {
    const s = await a.one(sid);
    return s.status === 'idle' && s.background.length === 1;
  }, '先回覆，背景繼續');
  assert.strictEqual((await a.post('/api/restart')).code, 409);
  assert.strictEqual((await a.post('/api/delete', { sid })).code, 409);
  await a.post('/api/later', { kind: 'restart' });
  await wait(4000);
  assert.strictEqual((await a.state()).pid, pid, '要等背景做完');
  assert.strictEqual((await a.post('/api/stop-task', { sid, id: '不存在' })).code, 404);
  assert.strictEqual((await a.post('/api/stop-task', { sid, id: 'b1' })).code, 200);
  await until(async () => (await a.state()).pid !== pid, '背景停了才重新啟動');
});
test('舊附檔：超過 90 天才刪，其他不動', (t) => {
  const { clean } = require('../lib/uploads'),
    d = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  for (const x of ['2026-01-01', '2026-03-20', '別的']) fs.mkdirSync(path.join(d, x));
  clean(d, new Date('2026-06-01T12:00:00'));
  assert.deepStrictEqual(fs.readdirSync(d).sort(), ['2026-03-20', '別的']);
  clean(path.join(d, '沒有'));
});
