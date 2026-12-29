'use strict';
// 允許過的操作：按過「以後同類不用問」的，Claude Code 會記在設定檔裡。這裡列出來、可以取消
const fs = require('fs');
const path = require('path');
const S = require('./sessions');

const HOME = path.join(path.dirname(S.PROJECTS), 'settings.json');
// 每個設定檔：路徑，和適用範圍
const places = (folders) => [
  { file: HOME, scope: '所有專案' },
  ...folders.flatMap((cwd) => [
    { file: path.join(cwd, '.claude', 'settings.local.json'), scope: cwd },
    { file: path.join(cwd, '.claude', 'settings.json'), scope: cwd, shared: true }, // 跟著專案一起存在 Git 裡的
  ]),
];
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '')); // 有些編輯器會在開頭加 BOM
// 規則 → 看得懂的說明：Bash(npm run build:*) → 執行指令：npm run build…
function explain(rule) {
  const m = /^([\w-]+)(?:\(([\s\S]*)\))?$/.exec(rule);
  if (!m) return rule;
  const [, tool, raw] = m;
  const what = (raw || '').replace(/:?\*$/, '…');
  if (tool === 'Bash' || tool === 'PowerShell') return what && what !== '…' ? `執行指令：${what}` : '執行任何指令';
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return what ? `改檔案：${raw}` : '改任何檔案';
  if (tool === 'Read') return what ? `閱讀：${raw}` : '閱讀任何檔案';
  if (tool === 'WebFetch') return what ? `打開網頁：${raw.replace(/^domain:/, '')}` : '打開任何網頁';
  if (tool === 'WebSearch') return '上網搜尋';
  return S.describe(tool, {}) + (what ? `：${raw}` : '');
}
function list(folders) {
  const out = [];
  for (const { file, scope, shared } of places(folders)) {
    let p;
    try {
      p = read(file).permissions || {};
    } catch {
      continue; // 沒有這個檔，或看不懂
    }
    const add = (kind, values, text) => {
      for (const rule of Array.isArray(values) ? values : [])
        if (typeof rule === 'string') out.push({ file, scope, shared: !!shared, kind, rule, text: text(rule) });
    };
    add('allow', p.allow, explain);
    add('additionalDirectories', p.additionalDirectories, (d) => `使用專案以外的資料夾：${d}`);
  }
  return out;
}
// 只能動 list() 列得出來的檔案和規則
function remove(folders, { file, kind, rule }) {
  if (!list(folders).some((x) => x.file === file && x.kind === kind && x.rule === rule)) return false;
  const s = read(file);
  s.permissions[kind] = s.permissions[kind].filter((x) => x !== rule);
  fs.writeFileSync(file + '.cc-tmp', JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(file + '.cc-tmp', file);
  return true;
}

module.exports = { list, remove, explain };
