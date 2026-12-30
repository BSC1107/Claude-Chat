'use strict';
// 會不會動到專案以外的東西：刪除、搬走專案外的檔案，或寫進個人資料夾（桌面、文件、下載…）和系統資料夾
// 改別的專案資料夾不算：一段對話同時做好幾個專案很常見（用過去的真實操作試算過，算進去會一直問）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { canRead } = require('./folders');

const win = process.platform === 'win32';
const e = process.env;
const low = (p) => (win ? p.toLowerCase() : p);
const under = (p, dir) => !!dir && (low(p) === low(dir) || low(p).startsWith(low(dir).replace(/[\\/]+$/, '') + path.sep));
const HOME = os.homedir();
const TEMPS = [os.tmpdir(), e.TEMP, e.TMP, win && 'C:\\tmp', !win && '/tmp'].filter(Boolean).map((p) => path.resolve(p));
const SYSTEM = win
  ? [e.SystemRoot || 'C:\\Windows', e.ProgramFiles, e['ProgramFiles(x86)'], e.ProgramData]
  : ['/etc', '/usr', '/bin', '/sbin', '/lib', '/System', '/Library'];
const MINE = /^(desktop|documents|downloads|pictures|videos|music|favorites|contacts|onedrive.*|appdata|library|桌面|文件|下載|圖片)$/i;

// 指令裡的寫法 → 真正的位置。有認不出的變數就回傳空字串
function real(t, dir) {
  let p = t
    .replace(/^~(?=[\\/]|$)|^\$(?:HOME|\{HOME\}|env:USERPROFILE)(?=[\\/]|$)|^%USERPROFILE%(?=[\\/]|$)/i, () => HOME)
    .replace(/\$env:(\w+)|%(\w+)%/gi, (m, a, b) => e[a || b] || m);
  if (/^\/(tmp|dev)(\/|$)/i.test(p)) return ''; // 暫存區、/dev/null
  if (win) p = p.replace(/^\/([a-z])(?=\/|$)/i, '$1:/');
  if (!p || /[$%`]|^-|^\/[a-z?]$/i.test(p) || /^[a-z][\w+.-]+:\/\//i.test(p)) return '';
  try {
    return path.resolve(dir, p);
  } catch {
    return '';
  }
}
const isRoot = (p) => path.dirname(p) === p;
// 專案裡面，或系統暫存區。專案開在 C:\ 或使用者資料夾這種大範圍的，不能整片都算「專案裡」
function inside(p, project) {
  if (TEMPS.some((t) => under(p, t))) return true;
  const root = path.resolve(project);
  return !isRoot(root) && low(root) !== low(HOME) && under(p, root);
}
// 在別的 Git 專案裡（不是專案資料夾本身）：刪掉單一檔案多半救得回來，而且同時做好幾個專案時很常見。整個資料夾的遞迴刪除另外會問
function inRepo(p) {
  if (!canRead(p)) return false; // 連不到的網路位置：不等，當作不是
  for (let d = path.dirname(p); !isRoot(d) && low(d) !== low(HOME); d = path.dirname(d))
    if (fs.existsSync(path.join(d, '.git'))) return true;
  return false;
}
const memory = (p) => under(p, path.join(HOME, '.claude')) && /[\\/](memory|plans)[\\/]/i.test(p); // Claude 自己的筆記和計畫
function precious(p) {
  if (SYSTEM.some((d) => under(p, d && path.resolve(d)))) return '系統資料夾';
  if (!under(p, HOME) || low(p) === low(HOME)) return '';
  return MINE.test(path.relative(HOME, p).split(path.sep)[0]) ? '你的個人資料夾' : '';
}
function fileRisk(f, project) {
  if (!f || !project) return '';
  const p = path.resolve(project, f);
  if (inside(p, project) || memory(p)) return '';
  const where = precious(p);
  return where ? `改專案以外的檔案（在${where}）` : '';
}

const REMOVE = /^(rm|del|erase|rmdir|rd|ri|remove-item|unlink|shred|mv|move|mi|move-item|rename-item|ren)$/i;
const COPY = /^(cp|copy|copy-item|cpi|xcopy|robocopy|install)$/i;
const WRITE = /^(set-content|sc|add-content|ac|out-file|tee|tee-object|new-item|ni|clear-content)$/i;
const WITH_VALUE = /^-(ErrorAction|EA|Include|Exclude|Filter|Encoding|Value|ItemType|Type|Width|Depth|NewName)$/i;
const TARGET = /^-(Destination|Path|LiteralPath|FilePath|t|-target-directory)$/i;
// <<EOF … EOF 中間是要寫進檔案的內容，不是指令。找不到結尾的不當成內容，免得把後面真的指令漏掉
function withoutBodies(cmd) {
  if (!cmd.includes('<<')) return cmd;
  const lines = cmd.split(/\r?\n/);
  const at = new Map(); // 整行的字 → 在哪幾行，由後往前排，用過的就丟掉
  for (let i = lines.length - 1; i >= 0; i--) {
    const k = lines[i].trim();
    if (!/^\w+$/.test(k)) continue;
    if (!at.has(k)) at.set(k, []);
    at.get(k).push(i);
  }
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = /<<-?\s*(['"]?)(\w+)\1/.exec(lines[i]);
    const ends = m && at.get(m[2]);
    while (ends && ends.length && ends[ends.length - 1] <= i) ends.pop();
    if (ends && ends.length) i = ends.pop();
  }
  return out.join('\n');
}
// from：指令開始時的位置，相對路徑從這裡算
function commandRisk(cmd, project, from = project) {
  if (!project) return '';
  let dir = path.resolve(from);
  const outside = (t) => {
    const p = real(t, dir);
    return p && !inside(p, project) && !memory(p) ? p : '';
  };
  for (const seg of withoutBodies(cmd).split(/\r?\n|;|&&|\|\||\||&(?![\d>])/)) {
    const toks = (seg.match(/"[^"]*"|'[^']*'|\d?>>?|[^\s"'>]+/g) || []).map((t) => t.replace(/^["']|["']$/g, ''));
    while (toks.length && /^(do|then|else|sudo|\{|\(|command|\d?>>?)$/i.test(toks[0])) toks.shift();
    if (!toks.length) continue;
    const name = toks[0]
      .replace(/^[({]+/, '')
      .replace(/^.*[\\/]/, '')
      .replace(/\.exe$/i, '');
    if (/^(cd|pushd|set-location|sl|chdir)$/i.test(name)) {
      const to = toks.slice(1).find((t) => !/^(-|\/d$)/i.test(t));
      const next = to && real(to, dir);
      if (next && next.length < 1000) dir = next;
      continue;
    }
    const at = toks.findIndex((t) => /^\d?>>?$/.test(t));
    const redirects = toks.filter((_, i) => i && /^\d?>>?$/.test(toks[i - 1]));
    const args = [];
    let to = '';
    const own = at < 0 ? toks : toks.slice(0, at);
    for (let i = 1; i < own.length; i++) {
      if (WITH_VALUE.test(own[i])) i++;
      else if (TARGET.test(own[i])) args.push((to = own[++i] || ''));
      else if (!/^-/.test(own[i])) args.push(own[i].replace(/[)}]+$/, ''));
    }
    if (REMOVE.test(name) && args.map(outside).some((p) => p && !inRepo(p))) return '刪除或搬走專案以外的檔案';
    const written = [...redirects, ...(COPY.test(name) ? [to || args[args.length - 1] || ''] : WRITE.test(name) ? args.slice(0, 1) : [])];
    for (const t of written) {
      const p = outside(t);
      const where = p && precious(p);
      if (where) return `改專案以外的檔案（在${where}）`;
    }
  }
  return '';
}

module.exports = { fileRisk, commandRisk, under, withoutBodies };
