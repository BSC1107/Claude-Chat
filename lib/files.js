'use strict';
// 專案裡的檔案清單（輸入 @ 時選檔案用），和移到資源回收筒
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const SKIP = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'bin',
  'obj',
  '.next',
  '.cache',
  'coverage',
  '__pycache__',
  'vendor',
  '.venv',
  'venv',
  '.vs',
  'packages',
]);
const MAX = 20000;
const git = (cwd) =>
  new Promise((ok) =>
    execFile(
      'git',
      ['-c', 'core.quotepath=off', 'ls-files', '-co', '--exclude-standard'],
      { cwd, windowsHide: true, maxBuffer: 32e6, timeout: 8000 },
      (err, out) => ok(err ? null : out.split('\n').filter(Boolean)),
    ),
  );
async function walk(root) {
  // 不是 git 專案：自己走一遍，略過套件和建置產物
  const out = [],
    q = [''];
  while (q.length && out.length < MAX) {
    const d = q.shift();
    let list;
    try {
      list = await fs.promises.readdir(path.join(root, d), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of list) {
      const r = d ? d + '/' + e.name : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name.toLowerCase()) && d.split('/').length < 10) q.push(r);
      } else if (e.isFile()) out.push(r);
    }
  }
  return out;
}
const cache = new Map(); // 資料夾 → { at, list }
async function all(cwd) {
  const c = cache.get(cwd);
  if (c && Date.now() - c.at < 30000) return c.list;
  const p = (async () => {
    const g = await git(cwd);
    return (g && g.length ? g : await walk(cwd)).filter((f) => !/(^|\/)\.claude\/worktrees\//.test(f));
  })();
  cache.set(cwd, { at: Date.now(), list: p });
  if (cache.size > 6) cache.delete(cache.keys().next().value);
  return p;
}
// 檔名開頭相符的排最前面，其次是檔名包含、路徑包含
function rank(list, q, n = 12) {
  q = q.toLowerCase();
  if (!q) return list.slice(0, n);
  const hit = [];
  for (const f of list) {
    const l = f.toLowerCase(),
      b = l.slice(l.lastIndexOf('/') + 1),
      s = b.startsWith(q) ? 0 : b.includes(q) ? 1 : l.includes(q) ? 2 : -1;
    if (s >= 0) hit.push([s, f.length, f]);
  }
  return hit
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .slice(0, n)
    .map((x) => x[2]);
}

// 移到資源回收筒：檔案或資料夾，可以一次好幾個
function recycle(list) {
  const all = [list].flat().map((p) => path.resolve(p));
  const ps =
    "Add-Type -AssemblyName Microsoft.VisualBasic; $fs=[Microsoft.VisualBasic.FileIO.FileSystem]; foreach($p in $env:CHAT_DEL -split '\\|'){ if(Test-Path -LiteralPath $p -PathType Container){ $fs::DeleteDirectory($p,'OnlyErrorDialogs','SendToRecycleBin') } elseif(Test-Path -LiteralPath $p){ $fs::DeleteFile($p,'OnlyErrorDialogs','SendToRecycleBin') } }"; // | 不能用在檔名裡，拿來分隔
  return new Promise((ok, no) => {
    if (process.platform !== 'win32') return no(new Error('目前只有 Windows 能刪除'));
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      env: { ...process.env, CHAT_DEL: all.join('|') },
      stdio: 'ignore',
      windowsHide: true,
    });
    p.on('error', no);
    p.on('exit', () => (all.some((p) => fs.existsSync(p)) ? no(new Error('移到資源回收筒失敗')) : ok()));
  });
}
// 系統視窗（是／否）。從背景程式開的視窗，Windows 會壓在別的視窗後面，所以開出來後要自己把它拉到最上層、最前面
const FRONT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices; using System.Windows.Forms;
public static class Front {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumThreadWindows(uint t, Each e, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int t, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  static Timer timer; static int left = 5;
  public static void Watch() { timer = new Timer(); timer.Interval = 100; timer.Tick += delegate { Raise(); }; timer.Start(); }
  static void Raise() {
    uint me = GetCurrentThreadId(); IntPtr found = IntPtr.Zero;
    EnumThreadWindows(me, delegate(IntPtr h, IntPtr l) { StringBuilder c = new StringBuilder(32); GetClassName(h, c, 32); if (c.ToString() == "#32770" && IsWindowVisible(h)) found = h; return true; }, IntPtr.Zero);
    if (found == IntPtr.Zero) return;
    SetWindowPos(found, new IntPtr(-1), 0, 0, 0, 0, 0x43);
    IntPtr fg = GetForegroundWindow();
    if (fg != found) { uint other = GetWindowThreadProcessId(fg, IntPtr.Zero); bool on = other != 0 && other != me && AttachThreadInput(me, other, true); SetForegroundWindow(found); if (on) AttachThreadInput(me, other, false); }
    if (fg == found || --left <= 0) timer.Stop();
  }
}
'@
[Windows.Forms.Application]::EnableVisualStyles(); [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; [Front]::Watch()
`;
function dialog(ps, env, fail) {
  if (process.platform !== 'win32') return Promise.reject(new Error('目前只有 Windows 能用這個功能'));
  const code = Buffer.from("$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'\n" + FRONT + ps, 'utf16le').toString(
    'base64',
  );
  return new Promise((ok, no) =>
    execFile(
      'powershell.exe',
      ['-NoProfile', '-STA', '-EncodedCommand', code],
      { env: { ...process.env, ...env }, windowsHide: true, encoding: 'utf8' },
      (err, out) => {
        if (!err) return ok(String(out).trim());
        console.error(err.message.slice(-600));
        no(new Error(fail));
      },
    ),
  );
}
// 是／否（預設停在「否」）；回傳有沒有按「是」
const confirmBox = async (text) =>
  (await dialog(
    "[Console]::Out.Write([Windows.Forms.MessageBox]::Show($env:CHAT_MSG,'Claude Chat','YesNo','Warning','Button2'))",
    { CHAT_MSG: text },
    '開不了確認視窗',
  )) === 'Yes';
// 選資料夾用：列出一層子資料夾。給的位置不在了，就往上找到還在的那一層；空字串是磁碟清單
async function dirs(p) {
  const win = process.platform === 'win32';
  p = String(p || '').trim();
  if (!p && win)
    return {
      path: '',
      parent: null,
      dirs: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
        .map((c) => c + ':\\')
        .filter((d) => fs.existsSync(d))
        .map((d) => ({ name: d, path: d })),
    };
  p = path.resolve(p || '/');
  const isDir = (x) => {
    try {
      return fs.statSync(x).isDirectory();
    } catch {
      return false;
    }
  };
  while (!isDir(p)) {
    const up = path.dirname(p);
    if (up === p) return win ? dirs('') : { path: p, parent: null, dirs: [] };
    p = up;
  }
  let list = [],
    error = '';
  try {
    list = await fs.promises.readdir(p, { withFileTypes: true });
  } catch {
    error = '沒有權限看這個資料夾';
  }
  const up = path.dirname(p);
  return {
    path: p,
    parent: up === p ? (win ? '' : null) : up,
    error,
    dirs: list
      .filter((e) => e.isDirectory() && !/^[.$]|^System Volume Information$/.test(e.name))
      .map((e) => ({ name: e.name, path: path.join(p, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-TW', { numeric: true })),
  };
}
module.exports = { all, rank, recycle, dirs, confirmBox };
