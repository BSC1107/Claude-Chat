'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-'))),
  p = (n) => path.join(d, n);
// 假的登入環境：只有 good 這個帳號讀得到；沒指定帳號就跟真的一樣直接失敗。不碰這台電腦的 Git 設定和帳號
fs.writeFileSync(
  p('cfg'),
  '[credential]\n\thelper = "!f() { test \\"$1\\" = get || return 0; while IFS== read -r k v; do test \\"$k\\" = username && u=$v; done; test -n \\"$u\\" && echo password=pw-$u; }; f"\n',
);
Object.assign(process.env, { GIT_CONFIG_GLOBAL: p('cfg'), GIT_CONFIG_NOSYSTEM: '1' });
const { pullAll, accounts, status, login, site } = require('../lib/pull');
fs.writeFileSync(p('accs'), 'bad\ngood\n');
fs.writeFileSync(
  p('gcm.js'),
  `const fs = require('fs'), f = ${JSON.stringify(p('accs'))};
if (process.argv[2] === 'list') process.stdout.write(fs.readFileSync(f, 'utf8'));
else if (fs.existsSync(f + '.wait')) { fs.writeFileSync(f + '.pid', String(process.pid)); setInterval(() => {}, 1000); }
else fs.appendFileSync(f, 'fresh\\n');`,
);
Object.assign(site, { cmd: process.execPath, args: [p('gcm.js')] });

test('登入 GitHub：選對帳號才記住，選錯不動設定；登入可以取消', async (t) => {
  const git = (cwd, ...a) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...a],
      { cwd, stdio: 'pipe' },
    )
      .toString()
      .trim();
  const cfg = (n) => {
    try {
      return git(p(n), 'config', '--local', '--get', `credential.${site.url}.username`);
    } catch {
      return '';
    }
  };
  const srv = http.createServer((q, r) => {
    if (q.headers.authorization !== 'Basic ' + Buffer.from('good:pw-good').toString('base64')) {
      r.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' });
      return r.end();
    }
    fs.readFile(path.join(d, 'www', q.url.split('?')[0]), (e, b) => {
      r.writeHead(e ? 404 : 200);
      r.end(b);
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  t.after(() => {
    srv.close();
    srv.closeAllConnections();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
  });
  site.url = `http://127.0.0.1:${srv.address().port}`;
  fs.mkdirSync(p('www/me'), { recursive: true });
  git(p('www/me'), 'init', '-q', '--bare', 'a.git');
  const bare = p('www/me/a.git');
  git(d, 'clone', '-q', bare, 'src');
  const commit = (s) => {
    fs.writeFileSync(p('src/a.txt'), s);
    git(p('src'), 'add', '-A');
    git(p('src'), 'commit', '-qm', s);
    git(p('src'), 'push', '-q', 'origin', 'HEAD');
    git(bare, 'update-server-info');
  };
  commit('1');
  for (const n of ['one', 'named']) git(d, 'clone', '-q', bare, n);
  commit('2');
  git(p('one'), 'remote', 'set-url', 'origin', site.url + '/me/a.git');
  git(p('named'), 'remote', 'set-url', 'origin', site.url.replace('//', '//bad@') + '/me/a.git');
  const all = ['one', 'named'].map(p),
    st = (l) => l.map((x) => x.status + (x.login ? '+login' : ''));

  const first = await pullAll(all);
  assert.deepStrictEqual(st(first), ['error+login', 'error+login']);
  assert.strictEqual(first[0].owner, 'me');
  assert.deepStrictEqual(await accounts(), ['bad', 'good']);
  assert.deepStrictEqual(await status(), {
    tool: true,
    list: [
      { name: 'bad', state: 'expired' },
      { name: 'good', state: 'ok' },
    ],
  });
  const bad = await pullAll(all, [], '', { only: all, account: 'bad' });
  assert.deepStrictEqual(st(bad), ['error+login', 'error+login']);
  assert.match(bad[0].note, /bad 沒有這個專案的權限/);
  assert.strictEqual(cfg('one'), '');
  await assert.rejects(pullAll(all, [], '', { only: all, account: 'nobody' }), /沒有登入這個帳號/);
  assert.deepStrictEqual(st(await pullAll(all, [], '', { only: all, account: 'good' })), ['ready', 'ready']);
  assert.strictEqual(cfg('one'), 'good');
  assert.match(git(p('named'), 'remote', 'get-url', 'origin'), /\/\/good@/); // 網址裡本來就寫了帳號的，改網址
  assert.strictEqual(fs.readFileSync(p('one/a.txt'), 'utf8'), '1'); // 只連線，還沒更新
  assert.deepStrictEqual(st(await pullAll(all)), ['ready', 'ready']); // 記住了，下次不用再選

  assert.deepStrictEqual(await login(), { accounts: ['bad', 'good', 'fresh'], added: ['fresh'] });
  fs.writeFileSync(p('accs.wait'), '');
  const stop = new AbortController(),
    run = login(stop.signal);
  run.catch(() => {});
  while (!fs.existsSync(p('accs.pid')) || !fs.readFileSync(p('accs.pid'), 'utf8')) await new Promise((r) => setTimeout(r, 50));
  stop.abort();
  await assert.rejects(run, /已取消登入/);
  site.url = 'http://127.0.0.1:1'; // 連不到
  assert.ok((await status()).list.every((x) => x.state === 'offline'));
  site.cmd = 'no-such-tool';
  assert.deepStrictEqual(await status(), { tool: false, list: [] });
  assert.throws(() => process.kill(Number(fs.readFileSync(p('accs.pid'), 'utf8')), 0)); // 登入程式真的關了
});
