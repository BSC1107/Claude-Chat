'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { pullAll } = require('../lib/pull');

test('一鍵抓最新：更新、已最新、修改衝突、分岔、執行中、沒有遠端、不是 Git', async (t) => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-'))); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }));
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...a], { cwd, stdio: 'pipe' });
  const put = (dir, f, s) => fs.writeFileSync(path.join(d, dir, f), s), commit = (dir, f, s) => { put(dir, f, s); git(path.join(d, dir), 'add', '.'); git(path.join(d, dir), 'commit', '-qm', f); };
  git(d, 'init', '-q', '--bare', 'remote.git'); git(d, 'clone', '-q', 'remote.git', 'src'); commit('src', 'a.txt', '1'); git(path.join(d, 'src'), 'push', '-q', 'origin', 'HEAD');
  for (const n of ['behind', 'dirty', 'dirtyok', 'fork', 'busy', 'gone']) git(d, 'clone', '-q', 'remote.git', n);
  commit('src', 'a.txt', '2'); git(path.join(d, 'src'), 'push', '-q', 'origin', 'HEAD');
  put('dirty', 'a.txt', '我的修改'); put('dirtyok', 'b.txt', '不相干的修改'); commit('fork', 'c.txt', 'x'); git(path.join(d, 'gone'), 'remote', 'set-url', 'origin', path.join(d, 'nowhere.git'));
  fs.mkdirSync(path.join(d, 'local')); git(path.join(d, 'local'), 'init', '-q'); fs.mkdirSync(path.join(d, 'plain')); fs.mkdirSync(path.join(d, 'behind', 'sub'));
  const p = (n) => path.join(d, n), list = await pullAll([p('behind'), p('behind/sub'), ...['src', 'dirty', 'dirtyok', 'fork', 'busy', 'gone', 'local', 'plain'].map(p)], [p('busy')]);
  assert.deepStrictEqual(Object.fromEntries(list.map((x) => [x.name, x.status])), { behind: 'updated', dirtyok: 'updated', src: 'same', dirty: 'skip', fork: 'skip', busy: 'skip', gone: 'error', local: 'none', plain: 'none' });
  git(p('busy'), 'reset', '-q', 'HEAD'); const all = [p('busy'), p('src')], b1 = await pullAll(all, [], '', { big: 0 }); assert.strictEqual(b1[0].status, 'big'); assert.strictEqual(fs.readFileSync(p('busy/a.txt'), 'utf8'), '1'); // 大更新先不動
  await assert.rejects(pullAll(all, [], '', { only: p('plain') }), /找不到/); const b2 = await pullAll(all, [], '', { big: 0, only: b1[0].dir }); assert.deepStrictEqual(b2.map((x) => x.status), ['updated']); fs.writeFileSync(p('busy/a.txt'), '1');
  assert.strictEqual(list.length, 9); // 同一個專案的子資料夾不重複抓
  const read = (n) => fs.readFileSync(path.join(d, n, 'a.txt'), 'utf8'); assert.deepStrictEqual(['behind', 'dirtyok', 'dirty', 'fork', 'busy'].map(read), ['2', '2', '我的修改', '1', '1']);
  assert.strictEqual(fs.readFileSync(p('dirtyok/b.txt'), 'utf8'), '不相干的修改');
});
