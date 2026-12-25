'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { pullAll } = require('../lib/pull');

test('抓最新：先檢查不動檔案，再只更新選的；會蓋到東西的、分岔、執行中的都不動', async (t) => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-')));
  t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }));
  const git = (cwd, ...a) =>
      execFileSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...a],
        { cwd, stdio: 'pipe' },
      ),
    p = (n) => path.join(d, n);
  const put = (dir, f, s) => fs.writeFileSync(path.join(d, dir, f), s),
    commit = (dir, f, s) => {
      put(dir, f, s);
      git(p(dir), 'add', '-f', f);
      git(p(dir), 'commit', '-qm', f);
    };
  git(d, 'init', '-q', '--bare', 'remote.git');
  git(d, 'clone', '-q', 'remote.git', 'src');
  commit('src', '.gitignore', 'my.cfg');
  commit('src', 'a.txt', '1');
  git(p('src'), 'push', '-q', 'origin', 'HEAD');
  for (const n of ['one', 'two', 'dirty', 'ignored', 'dirtyok', 'fork', 'busy', 'gone']) git(d, 'clone', '-q', 'remote.git', n);
  commit('src', 'a.txt', '2');
  commit('src', 'my.cfg', '遠端的設定');
  git(p('src'), 'push', '-q', 'origin', 'HEAD');
  put('dirty', 'a.txt', '我的修改');
  put('ignored', 'my.cfg', '我的設定');
  put('dirtyok', 'b.txt', '不相干的修改');
  commit('fork', 'c.txt', 'x');
  git(p('gone'), 'remote', 'set-url', 'origin', p('nowhere.git'));
  fs.mkdirSync(p('local'));
  git(p('local'), 'init', '-q');
  fs.mkdirSync(p('plain'));
  fs.mkdirSync(p('one/sub'));
  const all = ['one', 'one/sub', 'two', 'src', 'dirty', 'ignored', 'dirtyok', 'fork', 'busy', 'gone', 'local', 'plain'].map(p),
    read = (n, f = 'a.txt') => fs.readFileSync(path.join(d, n, f), 'utf8'),
    by = (l) => Object.fromEntries(l.map((x) => [x.name, x.status]));
  const list = await pullAll(all, [p('busy')]);
  assert.deepStrictEqual(by(list), {
    one: 'ready',
    two: 'ready',
    dirtyok: 'ready',
    src: 'same',
    dirty: 'skip',
    ignored: 'skip',
    fork: 'skip',
    busy: 'skip',
    gone: 'error',
    local: 'none',
    plain: 'none',
  });
  assert.strictEqual(list.length, 11);
  assert.strictEqual(read('one'), '1'); // 子資料夾不重複；檢查時不動檔案
  assert.strictEqual(list.find((x) => x.name === 'one').big, false);
  assert.strictEqual((await pullAll([p('one')], [], '', { big: 1 }))[0].big, true);
  const done = await pullAll(all, [p('busy')], '', { only: ['one', 'dirtyok', 'dirty', 'ignored', 'busy'].map(p) });
  assert.deepStrictEqual(by(done), { one: 'updated', dirtyok: 'updated', dirty: 'skip', ignored: 'skip', busy: 'skip' });
  assert.deepStrictEqual(
    ['one', 'dirtyok', 'two', 'dirty', 'fork', 'busy'].map((n) => read(n)),
    ['2', '2', '1', '我的修改', '1', '1'],
  );
  assert.strictEqual(read('ignored', 'my.cfg'), '我的設定');
  assert.strictEqual(read('dirtyok', 'b.txt'), '不相干的修改');
  await assert.rejects(pullAll(all, [], '', { only: [p('plain')] }), /找不到/);
});
