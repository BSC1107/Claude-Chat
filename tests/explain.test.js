'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { explain, riskInfo } = require('../lib/explain');
const { riskOf, reasons } = require('../lib/policy');
const { updateOf } = require('../lib/info');

const cwd = process.platform === 'win32' ? 'D:\\work\\shop' : '/work/shop';
const say = (command, more) => explain('Bash', { command, ...more }, { risk: riskOf('Bash', { command }), cwd });

test('白話說明：每一種高風險都說得出要做什麼、會怎樣、能不能復原', () => {
  const more = [
    '刪除或搬走專案以外的檔案',
    '改專案以外的檔案（在系統資料夾）',
    '改專案以外的檔案（在你的個人資料夾）',
    '改 Claude Chat 的設定檔',
    '丟掉整個資料夾還沒提交的改動',
    '呼叫 Claude Chat 自己的介面（等於替使用者按按鈕）',
    '批次刪除檔案（不會進資源回收筒）',
    '遞迴刪除資料夾（不會進資源回收筒）',
    '腳本太大看不完，沒辦法確認安不安全',
    '要用到網路資料夾或連不到的磁碟裡的檔案，沒辦法先檢查',
    '風險檢查出錯，沒辦法確認安不安全',
  ];
  for (const why of [...reasons, ...more, '清空資料庫（寫在 a.py 裡）']) {
    const { known } = riskInfo(why);
    assert.ok(known && known.length === 3 && known.every(Boolean), why);
  }
});
test('白話說明：一般指令說得出在做什麼', () => {
  for (const [command, want] of [
    ['npm test', /執行這個專案的測試/],
    ['npm install lodash', /下載並安裝套件「lodash」/],
    ['cp a.txt b.txt', /把「a.txt」複製到「b.txt」/],
    ['git -C x commit -m "git push"', /存成 Git 的一個版本/],
    ['mkdir -p src/new', /建立資料夾「src\/new」/],
    ['curl https://api.example.com/x', /連到 api.example.com 讀取內容/],
  ])
    assert.match(say(command).what, want, command);
  const many = say('mkdir a && cp x a/x && npm test');
  assert.match(many.what, /依序做 3 件事/);
  assert.strictEqual(many.steps.length, 3);
});
test('白話說明：只有真的只是查看的，才說不會改東西', () => {
  for (const c of ['git status', 'cd src && ls -la', 'cat a.txt | head -5', 'git log --oneline 2>/dev/null', 'grep -rn "a > b; rm x" src'])
    assert.match(say(c).effect, /不會改任何東西/, c);
  for (const c of [
    'ls & foo',
    'ls >out.txt',
    'if foo; then ls; fi',
    'ls | xargs foo',
    'find . -exec foo {} +',
    '$x = foo; ls',
    'ls > out.txt',
    'cat $(foo)',
    'cat `foo`',
    'git status; foo',
    'ls \\\n  && foo',
    'for x in *; do foo $x; done',
    'cat a | foo',
    'cat a | sort -o a',
    'foo',
    'cat <(foo)',
    'ls\nfoo',
    'python x.py',
  ])
    assert.doesNotMatch(say(c).effect, /不會改任何東西/, c);
});
test('白話說明：看不懂就說看不懂，附上 Claude 自己的說法', () => {
  const x = say('weirdtool --go', { description: 'Sync the data' });
  assert.match(x.what, /看不出會做什麼/);
  assert.match(x.effect, /看不出全部內容/);
  assert.strictEqual(x.says, 'Sync the data');
  assert.strictEqual(say('git status', { description: 'x' }).says, '');
});
test('白話說明：高風險的先說風險，步驟和影響都看得到', () => {
  const x = say('npm test && git push --force origin main');
  assert.match(x.what, /上傳到遠端/);
  assert.ok(x.steps.some((s) => /強制把程式碼上傳到「origin」的「main」，會蓋掉/.test(s)));
  assert.ok(x.effect && x.undo);
  assert.match(say('rm -rf src').undo, /不能復原/);
  const two = say('rm -rf src; git push');
  assert.match(two.what, /刪掉整個資料夾/);
  assert.match(two.what, /上傳/);
});
test('白話說明：改檔、網頁、外接工具；提問和計畫不用', () => {
  const file = cwd + (process.platform === 'win32' ? '\\src\\a.js' : '/src/a.js');
  assert.match(explain('Edit', { file_path: file }, { cwd }).what, /修改檔案「src[\\/]a\.js」/);
  assert.match(explain('Write', { file_path: file }, { cwd }).effect, /整個換掉/);
  assert.match(explain('WebFetch', { url: 'https://a.example.com/x?y=1' }).what, /a\.example\.com/);
  assert.match(explain('mcp__my_mail__send_message', {}).what, /「my mail」的「send message」/);
  assert.strictEqual(explain('ExitPlanMode', {}), null);
  assert.strictEqual(explain('AskUserQuestion', {}), null);
});
test('有沒有新版：只認正式發佈、而且比較新的', () => {
  const at = 'https://github.com/BSC1107/Claude-Chat/releases';
  assert.deepStrictEqual(updateOf(at + '/tag/v2.1.0', '2.0.0'), {
    version: '2.1.0',
    url: 'https://github.com/BSC1107/Claude-Chat/archive/refs/tags/v2.1.0.zip',
  });
  for (const x of [
    null,
    '',
    at,
    at + '/tag/v2.0.0',
    at + '/tag/v1.9.0',
    at + '/tag/v2.1.0-beta',
    at + '/tag/v2.1.0/../x',
    at + '/tag/test',
  ])
    assert.strictEqual(updateOf(x, '2.0.0'), null, String(x));
});
