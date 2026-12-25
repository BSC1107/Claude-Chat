'use strict';
// 刪除對話：紀錄本身，和它散在各處的東西，全部一起清掉
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const files = require('./files');
const S = require('./sessions');
const undo = require('./undo');
const { UPLOADS } = require('./env');

const CLAUDE = path.dirname(S.PROJECTS);
const KEEP_OUT = new Set(['projects', 'plugins', 'skills', 'dev-mods', 'commands', 'agents']); // 對話紀錄另外處理；其他是使用者的東西
const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const DAY = 24 * 3600000;

async function names(dir) {
  try {
    return await fsp.readdir(dir);
  } catch {
    return [];
  }
}
async function dirsIn(dir) {
  try {
    return (await fsp.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}
// Claude 自己的資料夾裡，名稱帶有對話編號的東西：改檔前的備份、環境、待辦、除錯紀錄、計畫…（以後新增的種類也找得到）
async function named(want) {
  const out = [];
  for (const d of await dirsIn(CLAUDE)) {
    if (KEEP_OUT.has(d)) continue;
    for (const n of await names(path.join(CLAUDE, d))) {
      const m = ID.exec(n);
      if (m && want(m[0].toLowerCase())) out.push(path.join(CLAUDE, d, n));
    }
  }
  return out;
}
// 背景工作的輸出：<系統暫存>/claude/<專案>/<對話編號>
async function outputs(id) {
  const tmp = path.join(os.tmpdir(), 'claude');
  return (await dirsIn(tmp)).map((d) => path.join(tmp, d, id)).filter((p) => fs.existsSync(p));
}
const belongings = async (id) => [
  path.join(undo.HOME, id), // 復原檔案前留的備份
  ...(await named((x) => x === id)),
  ...(await outputs(id)),
  ...(await jobs(id)),
];
// 背景工作的狀態：資料夾只用編號的前 8 碼命名，打開來看才確定是誰的
async function jobs(sid) {
  const dir = path.join(CLAUDE, 'jobs', sid.slice(0, 8));
  try {
    return JSON.parse(await fsp.readFile(path.join(dir, 'state.json'), 'utf8')).sessionId === sid ? [dir] : [];
  } catch {
    return [];
  }
}
// 使用者在這段對話附上的檔案
async function attached(file) {
  const { msgs } = await S.load(file);
  const out = new Set();
  for (const m of msgs)
    if (m.r === 'u')
      for (const line of m.t.split('\n')) {
        const rel = line.startsWith('- ') ? path.relative(UPLOADS, line.slice(2).trim()).split(path.sep) : [];
        if (rel.length === 3 && /^\d{4}-\d{2}-\d{2}$/.test(rel[0])) out.add(path.join(UPLOADS, rel[0], rel[1]));
      }
  return [...out].filter((p) => fs.existsSync(p));
}
// 終端機按 ↑ 會出現的輸入紀錄：拿掉符合的那幾行。回傳拿掉幾行
async function history(drop) {
  const file = path.join(CLAUDE, 'history.jsonl');
  for (let i = 0; i < 5; i++) {
    let text;
    let before;
    try {
      before = await fsp.stat(file);
      text = await fsp.readFile(file, 'utf8');
    } catch {
      return 0; // 沒有這個檔
    }
    const lines = text.split('\n');
    const keep = lines.filter((x) => {
      if (!x.includes('"sessionId"')) return true;
      try {
        return !drop(String(JSON.parse(x).sessionId || '').toLowerCase());
      } catch {
        return true;
      }
    });
    if (keep.length === lines.length) return 0;
    const tmp = file + '.cc-tmp';
    await fsp.writeFile(tmp, keep.join('\n'));
    const now = await fsp.stat(file);
    if (now.size === before.size && now.mtimeMs === before.mtimeMs) {
      await fsp.rename(tmp, file);
      return lines.length - keep.length;
    }
    await fsp.rm(tmp, { force: true }); // 終端機剛好寫了新的一行：重來，不能蓋掉它
  }
  return 0;
}
async function erase(list, bin) {
  const has = list.filter((p) => fs.existsSync(p));
  if (!has.length) return;
  if (bin) return files.recycle(has);
  for (const p of has) await fsp.rm(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
const isEmpty = (dir) => fs.existsSync(dir) && !fs.readdirSync(dir).length;

// 刪掉一段對話。bin：移到資源回收筒；不然就永久刪除。回傳沒刪掉的東西（正常是空的）
async function purge({ sid, file }, bin) {
  const id = sid.toLowerCase();
  const side = file.replace(/\.jsonl$/, ''); // 工具輸出和子代理的紀錄
  const extra = [...(await attached(file).catch(() => [])), ...(await belongings(id))];
  await erase([file, side], bin); // 紀錄本身刪不掉就停在這裡，其他的先不動
  S.forget(file);
  await erase(extra, bin).catch((err) => console.error('刪除對話，有些東西還沒刪掉：', err.message));
  await history((x) => x === id).catch((err) => console.error('終端機的輸入紀錄沒清掉：', err.message));
  tidy(path.dirname(file));
  return [file, side, ...extra].filter((p) => fs.existsSync(p));
}
// 專案裡沒有別的對話、也沒有專案記憶了：空資料夾一起收掉
function tidy(...dirs) {
  for (const d of dirs) {
    try {
      if (isEmpty(d)) fs.rmdirSync(d);
    } catch {
      /* 剛好有新對話 */
    }
  }
}
// 背後的 Claude 結束時可能會再寫一次：過一下子再看，又跑出來的就再刪
async function again({ sid, file }) {
  const id = sid.toLowerCase();
  await erase([file, file.replace(/\.jsonl$/, ''), ...(await belongings(id))], false);
  S.forget(file);
  tidy(path.dirname(file));
}

// ---------- 以前刪掉的對話留下的東西 ----------
async function living() {
  const ids = new Set(await S.openElsewhere(new Set()));
  for (const d of await dirsIn(S.PROJECTS))
    for (const n of await names(path.join(S.PROJECTS, d))) if (ID.test(n)) ids.add(ID.exec(n)[0].toLowerCase());
  return ids;
}
// 一天內動過的不算：可能是剛開始、還沒寫下紀錄的對話
async function orphans(now = Date.now()) {
  const live = await living();
  const out = [];
  for (const p of await named((x) => !live.has(x))) {
    const st = await fsp.stat(p).catch(() => null);
    if (st && now - st.mtimeMs > DAY) out.push(p);
  }
  return out;
}
async function sweep() {
  const list = await orphans();
  await erase(list, false);
  const live = await living();
  const lines = await history((x) => ID.test(x) && !live.has(x));
  return { items: list.length, lines };
}

// ---------- Claude Code 會自動刪掉太久沒用的對話 ----------
const SETTINGS = path.join(CLAUDE, 'settings.json');
const LONG = 3650; // 十年
function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error('Claude 的設定檔讀不懂，沒有更改：' + err.message);
  }
}
const keepDays = () => Number(readSettings().cleanupPeriodDays) || 30;
function keepForever() {
  const s = readSettings();
  s.cleanupPeriodDays = LONG;
  fs.mkdirSync(CLAUDE, { recursive: true });
  fs.writeFileSync(SETTINGS + '.cc-tmp', JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(SETTINGS + '.cc-tmp', SETTINGS);
}

module.exports = { purge, again, orphans, sweep, keepDays, keepForever };
