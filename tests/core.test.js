'use strict';
// 更新 Claude 核心：檢查過才換、失敗不影響、可以退回
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../lib/core');
const { errors, network } = require('../lib/health');
const { safely } = require('../runtime/claude');

const temp = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const fake = (version) => ({
  find: async () => version,
  put: async (folder) => {
    const d = core.sdkIn(folder);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ version }));
  },
  test: async () => {},
});
const state = (home) => JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8'));
const no = (msg) => async () => {
  throw new Error(msg);
};

test('更新核心：檢查過才換上；可以退回；只留現在的和上一個', async (t) => {
  const home = path.join(temp(t), 'core');
  assert.strictEqual(await core.update({ home, ...fake('90.0.0') }), '90.0.0');
  assert.deepStrictEqual(state(home), { version: '90.0.0', previous: '' });
  core.back(home);
  assert.deepStrictEqual(state(home), { version: '', previous: '90.0.0' });
  core.back(home);
  await core.update({ home, ...fake('91.0.0') });
  await core.update({ home, ...fake('92.0.0') });
  assert.deepStrictEqual(state(home), { version: '92.0.0', previous: '91.0.0' });
  assert.deepStrictEqual(fs.readdirSync(home).sort(), ['91.0.0', '92.0.0', 'state.json']);
  fs.rmSync(path.join(home, '91.0.0'), { recursive: true });
  core.back(home);
  assert.strictEqual(state(home).version, '', '上一個被刪掉了：退回內附的，不能指到不存在的');
});
test('更新核心失敗：維持原本的，不留下裝到一半的', async (t) => {
  const home = path.join(temp(t), 'core');
  await core.update({ home, ...fake('90.0.0') });
  for (const [bad, why] of [
    [{ find: no('斷網') }, /斷網/],
    [{ put: no('下載失敗') }, /下載失敗/],
    [{ put: async () => {} }, /不完整/],
    [{ test: no('危險操作沒有先問') }, /沒有先問/],
    [{ find: async () => '90.0.0' }, /已經是最新版/],
  ]) {
    await assert.rejects(core.update({ home, ...fake('91.0.0'), ...bad }), why);
    assert.strictEqual(state(home).version, '90.0.0');
    assert.deepStrictEqual(fs.readdirSync(home).sort(), ['90.0.0', 'state.json']);
  }
  let go;
  const slow = core.update({ home, ...fake('91.0.0'), test: () => new Promise((r) => (go = r)) });
  await assert.rejects(core.update({ home, ...fake('91.0.0') }), /已經在更新/);
  assert.throws(() => core.back(home), /正在更新/);
  while (!go) await new Promise((r) => setTimeout(r, 5));
  go();
  assert.strictEqual(await slow, '91.0.0');
  fs.writeFileSync(path.join(home, 'state.json'), '{壞掉');
  core.clean(home); // 壞掉也不能出錯
});
test('看不懂的 Claude 訊息：略過，不會中斷', () => {
  for (const m of [
    null,
    1,
    'x',
    [],
    {},
    { type: 'assistant', message: { content: [null] } },
    { type: 'assistant', message: { content: 5 } },
    { type: 'system', subtype: 'background_tasks_changed', tasks: {} },
    { type: 'result', modelUsage: 'x' },
  ])
    assert.ok(Array.isArray(safely(m)), JSON.stringify(m));
});
test('錯誤紀錄：只算最近 7 天，一筆算一次', (t) => {
  const f = path.join(temp(t), 'error.log');
  fs.writeFileSync(f, '2026-01-01T00:00:00.000Z 舊的\n2026-06-10T00:00:00.000Z 新的\n    at 堆疊\n');
  assert.deepStrictEqual(errors(f, Date.parse('2026-06-12T00:00:00Z')), ['2026-06-10T00:00:00.000Z 新的']);
  assert.deepStrictEqual(errors(f + 'x'), []);
});
test('健康檢查的網路：斷一下會再試，一直不行才說連不到', async () => {
  let n = 0;
  const fail = async () => {
    n++;
    throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } });
  };
  assert.strictEqual((await network(async () => (n++ ? {} : fail())))[0], 'ok');
  n = 0;
  const r = await network(fail);
  assert.strictEqual(n, 3);
  assert.match(r.join(), /bad.*ENOTFOUND/);
});
