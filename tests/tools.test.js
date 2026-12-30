'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const move = require('../lib/move');
const { apply } = require('../lib/update');
const { open } = require('./app');
const { dirs } = require('../lib/files');
const { toMarkdown } = require('../lib/sessions');
const win = process.platform === 'win32';
const temp = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const write = (f, s) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
};

test('搬家：只換 cwd 欄位，名稱相近的資料夾和訊息內文不動', { skip: !win }, () => {
  const src = [
    { cwd: 'D:\\P\\app' },
    { cwd: 'D:\\P\\app\\sub' },
    { cwd: 'D:\\P\\app2' },
    { x: { cwd: '/d/P/app/t' } },
    { text: '"cwd":"D:\\P\\app"' },
  ]
    .map((o) => JSON.stringify(o))
    .join('\n');
  const { buf, count } = move.replaceCwd(Buffer.from(src), 'D:\\P\\app', 'D:\\New Place\\app'),
    o = buf
      .toString()
      .split('\n')
      .map((l) => JSON.parse(l));
  assert.strictEqual(count, 3);
  assert.deepStrictEqual(o, [
    { cwd: 'D:\\New Place\\app' },
    { cwd: 'D:\\New Place\\app\\sub' },
    { cwd: 'D:\\P\\app2' },
    { x: { cwd: '/d/New Place/app/t' } },
    { text: '"cwd":"D:\\P\\app"' },
  ]);
  assert.strictEqual(move.remap('d:\\p\\app\\sub', 'D:\\P\\app', 'E:\\x'), 'E:\\x\\sub');
  assert.strictEqual(move.remap('D:\\P\\app2', 'D:\\P\\app', 'E:\\x'), '');
});
test('搬家：紀錄放到新的專案資料夾，附屬檔案和記憶一起帶走，時間不變', { skip: !win }, async (t) => {
  const d = temp(t),
    f = path.join(d, 'D--old', 'a.jsonl');
  write(f, '{"cwd":"D:\\\\old"}\n');
  write(path.join(d, 'D--old', 'a', 'x.txt'), 'x');
  write(path.join(d, 'D--old', 'memory', 'MEMORY.md'), 'm');
  fs.utimesSync(f, 1e9, 1e9);
  let gone = '';
  const to = await move.rehome(f, 'D:\\old', 'D:\\new_1', d, async (x) => {
    gone = x;
  });
  assert.strictEqual(to, path.join(d, 'D--new-1', 'a.jsonl'));
  assert.strictEqual(gone, f);
  assert.strictEqual(fs.statSync(to).mtimeMs, 1e12);
  assert.strictEqual(JSON.parse(fs.readFileSync(to, 'utf8')).cwd, 'D:\\new_1');
  assert.ok(fs.existsSync(path.join(d, 'D--new-1', 'a', 'x.txt')) && fs.existsSync(path.join(d, 'D--new-1', 'memory', 'MEMORY.md')));
});
test('搬家失敗：新位置不留東西，舊的完整，之後可以再試', { skip: !win }, async (t) => {
  const d = temp(t),
    f = path.join(d, 'D--old', 'a.jsonl'),
    x = path.join(d, 'D--old', 'a', 'x.txt'),
    go = (discard) => move.rehome(f, 'D:\\old', 'D:\\new', d, discard),
    left = () => fs.readdirSync(path.join(d, 'D--new'));
  write(f, '{"cwd":"D:\\\\old"}\n');
  write(x, 'x');
  write(path.join(d, 'D--old', 'memory', 'MEMORY.md'), 'm');
  await assert.rejects(
    go(async () => {
      fs.rmSync(path.dirname(x), { recursive: true }); // 移到一半才失敗
      throw Object.assign(new Error('EBUSY: x'), { code: 'EBUSY' });
    }),
    /正被別的程式使用/,
  );
  assert.deepStrictEqual([left(), fs.existsSync(f), fs.readFileSync(x, 'utf8')], [[], true, 'x']);
  await go(async () => {});
  assert.deepStrictEqual(left().sort(), ['a', 'a.jsonl', 'memory']);
});
test('選資料夾：位置不在了就往上找', async (t) => {
  const d = temp(t);
  fs.mkdirSync(path.join(d, 'b'));
  fs.mkdirSync(path.join(d, '.hidden'));
  write(path.join(d, 'f.txt'), '');
  const r = await dirs(path.join(d, 'no', 'where'));
  assert.strictEqual(r.path, d);
  assert.deepStrictEqual(
    r.dirs.map((x) => x.name),
    ['b'],
  );
});
test('匯出：你和 Claude 分段，步驟收成清單', () => {
  const s = toMarkdown('標題', 'D:\\x', [
    { r: 'u', t: '問' },
    { r: 't', t: '閱讀 a' },
    { r: 't', t: '閱讀 b' },
    { r: 'a', t: '答' },
  ]);
  assert.match(s, /# 標題[\s\S]*## 你\n\n問\n\n- 閱讀 a\n- 閱讀 b\n\n答/);
});
test('一鍵更新：換檔、保留設定；安裝失敗會還原；內容不對不動', { skip: !win }, async (t) => {
  const d = temp(t),
    src = path.join(d, 'Claude-Chat-main'),
    lock = (v) => JSON.stringify({ packages: { '': { dependencies: { a: v } } } });
  write(path.join(src, 'package.json'), '{"name":"claude-chat","version":"9.0.0"}');
  write(path.join(src, 'server.js'), 'new');
  write(path.join(src, 'lib', 'added.js'), 'new');
  write(path.join(src, 'package-lock.json'), lock('2'));
  execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', path.join(d, 'x.zip'), 'Claude-Chat-main'], {
    cwd: d,
  });
  const s = http.createServer((q, r) => r.end(fs.readFileSync(path.join(d, 'x.zip'))));
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => s.close());
  const root = path.join(d, 'app'),
    zipUrl = `http://127.0.0.1:${s.address().port}/`,
    work = path.join(root, '.data', 'update'),
    read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  write(path.join(root, 'server.js'), 'old');
  write(path.join(root, 'package-lock.json'), lock('1'));
  write(path.join(root, '.data', 'keep.json'), 'mine');
  await assert.rejects(apply({ root, work, zipUrl, version: '8.0.0', install: async () => {} }), /內容不對/);
  assert.strictEqual(read('server.js'), 'old');
  await assert.rejects(
    apply({
      root,
      work,
      zipUrl,
      version: '9.0.0',
      install: async () => {
        throw new Error('斷網');
      },
    }),
    /已還原.*斷網/,
  );
  assert.strictEqual(read('server.js'), 'old');
  assert.ok(!fs.existsSync(path.join(root, 'lib', 'added.js')));
  // 裝得起來但打不開：一樣還原，套件也裝回原本的
  const locks = [];
  await assert.rejects(
    apply({
      root,
      work,
      zipUrl,
      version: '9.0.0',
      install: async () => void locks.push(read('package-lock.json')),
      check: async () => {
        throw new Error('打不開');
      },
    }),
    /已還原.*打不開/,
  );
  assert.strictEqual(read('server.js'), 'old');
  assert.ok(!fs.existsSync(path.join(root, 'lib', 'added.js')));
  assert.deepStrictEqual(locks, [lock('2'), lock('1')]);
  let ran = 0;
  await apply({
    root,
    work,
    zipUrl,
    version: '9.0.0',
    install: async () => {
      ran++;
    },
  });
  assert.strictEqual(ran, 1);
  assert.strictEqual(read('server.js'), 'new');
  assert.strictEqual(read('lib/added.js'), 'new');
  assert.strictEqual(read('.data/keep.json'), 'mine');
});
test('一鍵更新：用 git clone 裝的，新版打不開就退回原本的', async (t) => {
  const d = temp(t),
    from = path.join(d, 'from'),
    root = path.join(d, 'app'),
    git = (cwd, ...args) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        cwd,
        encoding: 'utf8',
        stdio: 'pipe',
      }).trim();
  write(path.join(from, 'server.js'), 'old');
  git(from, 'init', '-b', 'main');
  git(from, 'add', '.');
  git(from, 'commit', '-m', '1');
  git(d, 'clone', from, root);
  const at = git(root, 'rev-parse', 'HEAD');
  write(path.join(from, 'server.js'), 'new');
  git(from, 'commit', '-am', '2');
  git(from, 'tag', 'v9.0.0');
  write(path.join(from, 'server.js'), 'later'); // 推到 main、還沒正式發佈的：不能換過去
  git(from, 'commit', '-am', '3');
  const seen = [],
    go = (ok) =>
      apply({
        root,
        version: '9.0.0',
        check: async () => {
          seen.push(fs.readFileSync(path.join(root, 'server.js'), 'utf8'));
          if (!ok) throw new Error('打不開');
        },
      });
  await assert.rejects(go(false), /已還原.*打不開/);
  assert.strictEqual(git(root, 'rev-parse', 'HEAD'), at);
  assert.strictEqual(fs.readFileSync(path.join(root, 'server.js'), 'utf8'), 'old');
  await go(true);
  assert.deepStrictEqual([...seen, fs.readFileSync(path.join(root, 'server.js'), 'utf8')], ['new', 'new', 'new']);
});
test('搜尋內容：不分大小寫、跨大檔案，工具結果不算', async (t) => {
  const { execFileSync: run } = require('child_process'),
    d = temp(t),
    id = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`,
    line = (type, text, more) =>
      JSON.stringify({ type, cwd: 'D:\\x', timestamp: 'T' + text.slice(0, 3), message: { content: [{ type: 'text', text }] }, ...more });
  write(
    path.join(d, 'projects', 'p', id(1) + '.jsonl'),
    [
      line('user', '開頭'),
      ...Array.from({ length: 60 }, () => line('user', 'x'.repeat(1e5), { toolUseResult: 'Needle' })),
      line('assistant', '這裡有 NeeDle 和“引號”'),
    ].join('\n'),
  ); // 沒有換行結尾、超過一塊
  write(
    path.join(d, 'projects', 'p', id(2) + '.jsonl'),
    line('user', '別的', { toolUseResult: 'needle' }) + '\n' + line('user', '別的') + '\n',
  );
  const find = (q) =>
    JSON.parse(
      run(
        process.execPath,
        [
          '-e',
          `require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'sessions.js'))}).search(process.argv[1]).then((r) => console.log(JSON.stringify(r)))`,
          q,
        ],
        { env: { ...process.env, CLAUDE_CONFIG_DIR: d } },
      ),
    );
  assert.deepStrictEqual(
    find('needle').map((x) => [x.sid, x.r, x.snip]),
    [[id(1), 'a', '這裡有 NeeDle 和“引號”']],
  );
  assert.strictEqual(find('有 needle 和').length, 1);
  assert.strictEqual(find('別的').length, 1);
  assert.strictEqual(find('沒有這個').length, 0);
  // 同一個程式連續找：變長的只接著讀，整個改寫過的重新讀
  const f = path.join(d, 'projects', 'p', id(2) + '.jsonl');
  const js = `const S = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'sessions.js'))}), fs = require('fs'), f = process.argv[1];
    const n = async (q) => (await S.search(q)).length;
    (async () => {
      const out = [await n('後來'), await n('別的')];
      fs.appendFileSync(f, process.argv[2].slice(0, 40));
      out.push(await n('後來'));
      fs.appendFileSync(f, process.argv[2].slice(40) + '\\n');
      out.push(await n('後來'), await n('別的'), await n('後來'));
      fs.writeFileSync(f, process.argv[2].replaceAll('後來', '全部換掉，而且比原本的還要長很多很多'.repeat(20)) + '\\n');
      out.push(await n('後來'), await n('別的'), await n('全部換掉'));
      console.log(JSON.stringify(out));
    })();`;
  const got = run(process.execPath, ['-e', js, f, line('user', '後來加的')], { env: { ...process.env, CLAUDE_CONFIG_DIR: d } });
  assert.deepStrictEqual(JSON.parse(got), [0, 1, 0, 1, 1, 1, 0, 0, 1]);
});
test('清單的專案資料夾：拿那一行自己的，不拿夾在裡面的', async (t) => {
  const d = temp(t),
    id = '11111111-1111-4111-8111-111111111111';
  write(
    path.join(d, 'projects', 'p', id + '.jsonl'),
    [
      JSON.stringify({ type: 'api-request-blob', data: { cwd: '/c/Users/x' } }),
      JSON.stringify({ type: 'user', message: { content: '你好' }, tool: { cwd: '/c/Users/x' }, cwd: 'C:\\Users\\x' }),
    ].join('\n') + '\n',
  );
  const long = '22222222-1111-4111-8111-111111111111'; // 第一行就超過一次讀的量
  write(
    path.join(d, 'projects', 'p', long + '.jsonl'),
    `{"type":"user","cwd":"/d/work","message":{"content":"${'字'.repeat(200000)}"}}\n${JSON.stringify({ type: 'ai-title', aiTitle: '很長' })}\n`,
  );
  const out = execFileSync(
    process.execPath,
    [
      '-e',
      `require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'sessions.js'))}).list().then((r) => console.log(JSON.stringify(r)))`,
    ],
    { env: { ...process.env, CLAUDE_CONFIG_DIR: d } },
  );
  assert.deepStrictEqual(
    JSON.parse(out)
      .map((x) => [x.cwd, x.title])
      .sort(),
    [
      ['C:\\Users\\x', '你好'],
      [win ? 'D:\\work' : '/d/work', '很長'],
    ],
  );
});
test('有專案在連不到的網路資料夾：看圖、改過的檔案、選資料夾都不會讓整個程式停住', { skip: process.platform !== 'win32' }, async (t) => {
  const a = await open(t);
  const near = a.chat('Shop', '甲', ['問', '答'], 50);
  const far = a.chat('Far', '乙', ['問', '答'], 5);
  const log = path.join(a.cfg, 'projects', 'Far', far + '.jsonl');
  const root = '\\\\10.255.255.1\\share\\proj';
  const edit = {
    type: 'assistant',
    cwd: root,
    timestamp: new Date().toISOString(),
    message: {
      content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: root + '\\a.js', old_string: 'a', new_string: 'b' } }],
    },
  };
  const lines = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x));
  fs.writeFileSync(log, [...lines.map((x) => (x.cwd ? { ...x, cwd: root } : x)), edit].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const pic = path.join(a.proj('Shop'), 'a.png');
  fs.writeFileSync(pic, 'x');
  const other = path.join(a.dir, 'b.png'); // 不在任何專案裡：每個專案都要問過
  fs.writeFileSync(other, 'x');
  const get = (p) => fetch(a.url + p);
  const begin = Date.now();
  let worst = 0;
  let on = true;
  const beat = (async () => {
    while (on) {
      const s = Date.now();
      await get('/');
      worst = Math.max(worst, Date.now() - s);
      await new Promise((r) => setTimeout(r, 50));
    }
  })();
  const img = (f) => get('/api/img?f=' + encodeURIComponent(f)).then((r) => r.status);
  const got = [
    await img(pic),
    await img(other),
    (await get('/api/changes?sid=' + far)).status,
    (await get('/api/changes?sid=' + near)).status,
  ];
  await a.post('/api/dirs', { path: root });
  on = false;
  await beat;
  assert.deepStrictEqual(got, [200, 403, 200, 200]);
  const dots = path.join(a.proj('Shop'), '..pics', 'a.png'); // 名稱以 .. 開頭，還是在專案裡
  fs.mkdirSync(path.dirname(dots));
  fs.writeFileSync(dots, 'x');
  assert.strictEqual(await img(dots), 200);
  assert.strictEqual(await img(path.join(a.proj('Shop'), '..', 'b.png')), 403);
  assert.ok(worst < 2000, `別的請求等了 ${worst} ms`);
  assert.ok(Date.now() - begin < 12000, `總共 ${Date.now() - begin} ms`);
});
