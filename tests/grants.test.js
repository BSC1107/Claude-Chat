'use strict';
// 允許過的操作：列得出來、取消得掉，而且不能拿來改別的檔案
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { open } = require('./app');
const { explain } = require('../lib/grants');

test('允許過的操作：說明看得懂', () => {
  assert.strictEqual(explain('Bash(npm run build:*)'), '執行指令：npm run build…');
  assert.strictEqual(explain('Bash'), '執行任何指令');
  assert.strictEqual(explain('WebFetch(domain:x.com)'), '打開網頁：x.com');
  assert.strictEqual(explain('mcp__a__b'), '使用 a / b');
  assert.strictEqual(explain('怪(東西'), '怪(東西');
});
test('允許過的操作：列出、取消，其他設定不動', async (t) => {
  const a = await open(t);
  a.chat('Shop', '甲', ['問', '答'], 5);
  const file = path.join(a.proj('Shop'), '.claude', 'settings.local.json'),
    get = async () => (await fetch(a.url + '/api/grants')).json();
  assert.deepStrictEqual(await get(), []);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(
    file,
    JSON.stringify({
      permissions: { allow: ['Bash(npm test)', 'WebSearch', 5], deny: ['Read(x)'], additionalDirectories: ['D:\\b'] },
      env: { A: '1' },
    }),
  );
  fs.writeFileSync(path.join(a.cfg, 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] } }));
  assert.deepStrictEqual(
    (await get()).map((x) => [x.scope === '所有專案', x.text]),
    [
      [true, '執行指令：ls…'],
      [false, '執行指令：npm test'],
      [false, '上網搜尋'],
      [false, '使用專案以外的資料夾：D:\\b'],
    ],
  );
  assert.strictEqual((await a.post('/api/revoke', { file, kind: 'allow', rule: 'Bash(npm test)' })).code, 200);
  assert.strictEqual((await a.post('/api/revoke', { file, kind: 'deny', rule: 'Read(x)' })).code, 404, '禁止的規則不能從這裡拿掉');
  assert.strictEqual((await a.post('/api/revoke', { file: path.join(a.dir, 'data', 'config.json'), kind: 'allow', rule: 'x' })).code, 404);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {
    permissions: { allow: ['WebSearch', 5], deny: ['Read(x)'], additionalDirectories: ['D:\\b'] },
    env: { A: '1' },
  });
});
