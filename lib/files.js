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
// 跳出 Windows 的「選擇資料夾」視窗；回傳選到的完整路徑，取消是 ''
let picking = null;
function pickFolder(start) {
  if (process.platform !== 'win32') return Promise.reject(new Error('目前只有 Windows 能用選的'));
  if (picking) return Promise.reject(new Error('選擇資料夾的視窗已經開著了'));
  const ps = "Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Application]::EnableVisualStyles(); $o=New-Object Windows.Forms.Form; $o.TopMost=$true; $d=New-Object Windows.Forms.FolderBrowserDialog; $d.Description=$env:CHAT_TIP; $d.ShowNewFolderButton=$true; if($env:CHAT_DIR -and (Test-Path -LiteralPath $env:CHAT_DIR -PathType Container)){ $d.SelectedPath=$env:CHAT_DIR }; if($d.ShowDialog($o) -eq 'OK'){ [Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::Out.Write($d.SelectedPath) }";
  picking = new Promise((ok, no) => execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { env: { ...process.env, CHAT_DIR: String(start || ''), CHAT_TIP: '選擇專案資料夾' }, windowsHide: true, encoding: 'utf8' }, (err, out) => (err ? no(new Error('開不了選擇資料夾的視窗')) : ok(String(out).trim())))).finally(() => { picking = null; });
  return picking;
}
// 跳出最上層的「是／否」視窗（預設停在「否」）；回傳有沒有按「是」
function confirmBox(text) {
  if (process.platform !== 'win32') return Promise.reject(new Error('目前只有 Windows 能問'));
  const ps = "Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Application]::EnableVisualStyles(); $o=New-Object Windows.Forms.Form; $o.TopMost=$true; [Console]::Out.Write([Windows.Forms.MessageBox]::Show($o,$env:CHAT_MSG,'Claude Chat','YesNo','Warning','Button2'))";
  return new Promise((ok, no) => execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { env: { ...process.env, CHAT_MSG: text }, windowsHide: true, encoding: 'utf8' }, (err, out) => (err || !/^(Yes|No)$/.test(String(out).trim()) ? no(new Error('開不了確認視窗')) : ok(String(out).trim() === 'Yes'))));
}
module.exports = { all, rank, recycle, pickFolder, confirmBox };
