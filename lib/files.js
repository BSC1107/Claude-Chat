'use strict';
// 專案裡的檔案清單（輸入 @ 時選檔案用），和移到資源回收筒
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'bin', 'obj', '.next', '.cache', 'coverage', '__pycache__', 'vendor', '.venv', 'venv', '.vs', 'packages']);
const MAX = 20000;
const git = (cwd) => new Promise((ok) => execFile('git', ['-c', 'core.quotepath=off', 'ls-files', '-co', '--exclude-standard'], { cwd, windowsHide: true, maxBuffer: 32e6, timeout: 8000 }, (err, out) => ok(err ? null : out.split('\n').filter(Boolean))));
async function walk(root) { // 不是 git 專案：自己走一遍，略過套件和建置產物
  const out = [], q = [''];
  while (q.length && out.length < MAX) {
    const d = q.shift(); let list; try { list = await fs.promises.readdir(path.join(root, d), { withFileTypes: true }); } catch { continue; }
    for (const e of list) { const r = d ? d + '/' + e.name : e.name; if (e.isDirectory()) { if (!SKIP.has(e.name.toLowerCase()) && d.split('/').length < 10) q.push(r); } else if (e.isFile()) out.push(r); }
  }
  return out;
}
const cache = new Map(); // 資料夾 → { at, list }
async function all(cwd) {
  const c = cache.get(cwd); if (c && Date.now() - c.at < 30000) return c.list;
  const p = (async () => { const g = await git(cwd); return (g && g.length ? g : await walk(cwd)).filter((f) => !/(^|\/)\.claude\/worktrees\//.test(f)); })(); cache.set(cwd, { at: Date.now(), list: p }); if (cache.size > 6) cache.delete(cache.keys().next().value);
  return p;
}
// 檔名開頭相符的排最前面，其次是檔名包含、路徑包含
function rank(list, q, n = 12) {
  q = q.toLowerCase(); if (!q) return list.slice(0, n);
  const hit = [];
  for (const f of list) { const l = f.toLowerCase(), b = l.slice(l.lastIndexOf('/') + 1), s = b.startsWith(q) ? 0 : b.includes(q) ? 1 : l.includes(q) ? 2 : -1; if (s >= 0) hit.push([s, f.length, f]); }
  return hit.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, n).map((x) => x[2]);
}

function recycle(file) {
  const ps = "Add-Type -AssemblyName Microsoft.VisualBasic; $fs=[Microsoft.VisualBasic.FileIO.FileSystem]; $fs::DeleteFile($env:CHAT_DEL,'OnlyErrorDialogs','SendToRecycleBin'); $d=$env:CHAT_DEL -replace '\\.jsonl$',''; if(($d -ne $env:CHAT_DEL) -and (Test-Path -LiteralPath $d -PathType Container)){ $fs::DeleteDirectory($d,'OnlyErrorDialogs','SendToRecycleBin') }"; // 同名資料夾放的是這段對話的工具輸出，一起移走;
  return new Promise((ok, no) => {
    if (process.platform !== 'win32') return no(new Error('目前只有 Windows 能刪除'));
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, CHAT_DEL: file }, stdio: 'ignore', windowsHide: true });
    p.on('error', no); p.on('exit', () => (fs.existsSync(file) ? no(new Error('移到資源回收筒失敗')) : ok()));
  });
}
// 選資料夾用：列出一層子資料夾。給的位置不在了，就往上找到還在的那一層；空字串是磁碟清單
async function dirs(p) {
  const win = process.platform === 'win32'; p = String(p || '').trim();
  if (!p && win) return { path: '', parent: null, dirs: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => c + ':\\').filter((d) => fs.existsSync(d)).map((d) => ({ name: d, path: d })) };
  p = path.resolve(p || '/'); const isDir = (x) => { try { return fs.statSync(x).isDirectory(); } catch { return false; } };
  while (!isDir(p)) { const up = path.dirname(p); if (up === p) return win ? dirs('') : { path: p, parent: null, dirs: [] }; p = up; }
  let list = [], error = ''; try { list = await fs.promises.readdir(p, { withFileTypes: true }); } catch { error = '沒有權限看這個資料夾'; }
  const up = path.dirname(p);
  return { path: p, parent: up === p ? (win ? '' : null) : up, error, dirs: list.filter((e) => e.isDirectory() && !/^[.$]|^System Volume Information$/.test(e.name)).map((e) => ({ name: e.name, path: path.join(p, e.name) })).sort((a, b) => a.name.localeCompare(b.name, 'zh-TW', { numeric: true })) };
}
module.exports = { all, rank, recycle, dirs };
