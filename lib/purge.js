'use strict';
// 刪除對話：紀錄本身，和它散在各處的東西，全部一起清掉
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const files = require('./files');
const S = require('./sessions');
const undo = require('./undo');
const { DATA, UPLOADS } = require('./env');

const CLAUDE = path.dirname(S.PROJECTS);
// Claude Code 用對話編號存東西的地方。只清這些：其他資料夾可能是使用者自己放的備份
const OWN = ['file-history', 'session-env', 'todos', 'tasks', 'debug', 'plans', 'shell-snapshots', 'paste-cache', 'image-cache'];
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
// Claude 自己的資料夾裡，名稱帶有對話編號的東西：改檔前的備份、環境、待辦、除錯紀錄、計畫…
async function named(want) {
  const out = [];
  for (const d of OWN) {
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
// 別段對話也提到的附檔（例如從同一段分出來的）：不能刪。每段對話只讀一遍，一次找全部
async function usedElsewhere(dirs, file) {
  const need = dirs.map((dir) => ({
    dir,
    name: Buffer.from(path.basename(dir)),
    day: new Date(path.basename(path.dirname(dir))).getTime() - DAY,
  }));
  const used = new Set();
  const longest = Math.max(1, ...need.map((x) => x.name.length));
  for (const x of need.length ? await S.list() : []) {
    let left = need.filter((n) => !used.has(n.dir) && !(x.ts < n.day));
    if (x.file === file || !left.length) continue;
    let rest = Buffer.alloc(0);
    for await (const chunk of fs.createReadStream(x.file, { highWaterMark: 4 << 20 })) {
      const buf = Buffer.concat([rest, chunk]);
      for (const n of left) if (buf.includes(n.name)) used.add(n.dir);
      left = left.filter((n) => !used.has(n.dir));
      if (!left.length) break;
      rest = buf.subarray(-longest);
    }
  }
  return used;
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
  const here = [...out].filter((p) => fs.existsSync(p));
  const used = await usedElsewhere(here, file).catch(() => new Set(here)); // 讀不到就都不刪
  return here.filter((p) => !used.has(p));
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
  let bad = null;
  for (const p of has) await remove(p).catch((err) => (bad = err)); // 一個刪不掉，其他的照樣刪
  if (bad) throw bad;
}
// 剛好被防毒之類的佔用：過一下再試，總共不超過兩秒。rm 自己的重試會隨資料夾層數相乘，久到像當掉
async function remove(p) {
  for (let i = 0; ; i++) {
    try {
      return await fsp.rm(p, { recursive: true, force: true });
    } catch (err) {
      if (i >= 6) throw err;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
// 這次沒刪掉的記下來（在哪裡、是哪段對話的），下次開程式、或在健康檢查按清掉時再刪
const TODO = path.join(DATA, 'undeleted.json');
const inside = (p) =>
  [CLAUDE, undo.HOME, UPLOADS, path.join(os.tmpdir(), 'claude')].some((d) => {
    const rel = path.relative(d, p);
    return !!rel && !/^\.\.([\\/]|$)/.test(rel) && !path.isAbsolute(rel);
  });
// 清單檔被改壞時的保險：路徑要像是這段對話自己的東西，不能是上一層的整個資料夾
function shaped(p, sid) {
  const id = sid.toLowerCase();
  const name = path.basename(p).toLowerCase();
  const parts = (d) => path.relative(d, p).split(path.sep);
  const up = parts(UPLOADS);
  if (up.length === 2 && /^\d{4}-\d{2}-\d{2}$/.test(up[0])) return true; // 附檔：日期／編號
  return name.includes(id) || (parts(CLAUDE).length === 2 && parts(CLAUDE)[0] === 'jobs' && name === id.slice(0, 8));
}
function pending() {
  try {
    const list = JSON.parse(fs.readFileSync(TODO, 'utf8'));
    return list.filter(
      (x) => x && typeof x.path === 'string' && ID.test(x.sid) && inside(x.path) && shaped(x.path, x.sid) && fs.existsSync(x.path),
    );
  } catch {
    return [];
  }
}
// 對話又回來了（例如從資源回收筒還原）：它的東西就不能再刪
const stillGone = (list, live) => list.filter((x) => !live.has(x.sid));
function remember(list) {
  try {
    if (!list.length) return fs.rmSync(TODO, { force: true });
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(TODO, JSON.stringify(list));
  } catch (err) {
    console.error('沒刪掉的清單存不進去：', err.message);
  }
}
// 當初選「移到資源回收筒」的，補刪時也要進資源回收筒
async function eraseLeft(list) {
  for (const bin of [true, false])
    await erase(
      list.filter((x) => !!x.bin === bin).map((x) => x.path),
      bin,
    ).catch((err) => console.error('上次沒刪掉的，這次還是刪不掉：', err.message));
}
async function finish() {
  if (!pending().length) return remember([]);
  const live = await living(); // 看不出哪些對話還在就停在這裡，清單留著下次再試
  const list = stillGone(pending(), live);
  await eraseLeft(list).catch(() => {});
  remember(stillGone(pending(), live));
}
const isEmpty = (dir) => fs.existsSync(dir) && !fs.readdirSync(dir).length;

// 刪掉一段對話。bin：移到資源回收筒；不然就永久刪除。回傳沒刪掉的東西（正常是空的）
async function purge({ sid, file }, bin = false) {
  const id = sid.toLowerCase();
  const side = file.replace(/\.jsonl$/, ''); // 工具輸出和子代理的紀錄
  const extra = [...(await attached(file).catch(() => [])), ...(await belongings(id))];
  await erase([file], bin); // 紀錄本身刪不掉就停在這裡，其他的先不動
  S.forget(file);
  await erase([side, ...extra], bin).catch((err) => console.error('刪除對話，有些東西還沒刪掉：', err.message));
  await history((x) => x === id).catch((err) => console.error('終端機的輸入紀錄沒清掉：', err.message));
  tidy(path.dirname(file));
  const left = [side, ...extra].filter((p) => fs.existsSync(p)); // 紀錄本身不記：又跑出來的由 again() 處理
  if (left.length) remember([...pending().filter((x) => !left.includes(x.path)), ...left.map((p) => ({ path: p, sid: id, bin }))]);
  return left;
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
async function again({ sid, file }, bin = false) {
  const id = sid.toLowerCase();
  try {
    await erase([file], false); // 又寫出來的只是空殼，不進資源回收筒，免得還原時蓋掉真的
    await erase([file.replace(/\.jsonl$/, ''), ...(await belongings(id))], bin);
  } finally {
    S.forget(file);
    tidy(path.dirname(file));
    remember(pending()); // 這次刪掉的從清單拿掉
  }
}

// ---------- 以前刪掉的對話留下的東西 ----------
async function living() {
  const ids = new Set(await S.openElsewhere(new Set()));
  // 有一個資料夾讀不到就不能清：會把還在的對話當成已經刪掉
  const read = (dir, o) => fsp.readdir(dir, o).catch((err) => (err.code === 'ENOENT' ? [] : Promise.reject(err)));
  for (const d of await read(S.PROJECTS, { withFileTypes: true }))
    if (d.isDirectory())
      for (const n of await read(path.join(S.PROJECTS, d.name)))
        if (n.endsWith('.jsonl') && ID.test(n)) ids.add(ID.exec(n)[0].toLowerCase());
  return ids;
}
// 一天內動過的不算：可能是剛開始、還沒寫下紀錄的對話
async function orphans(now = Date.now()) {
  const live = await living();
  const out = stillGone(pending(), live).map((x) => x.path);
  for (const p of await named((x) => !live.has(x))) {
    if (out.includes(p)) continue;
    const st = await fsp.stat(p).catch(() => null);
    if (st && now - st.mtimeMs > DAY) out.push(p);
  }
  return out;
}
async function sweep() {
  const list = await orphans();
  const known0 = pending().filter((x) => list.includes(x.path));
  await eraseLeft(known0);
  await erase(
    list.filter((p) => !known0.some((x) => x.path === p)),
    false,
  ).catch((err) => console.error('有些殘留還沒清掉：', err.message));
  const left = list.filter((p) => fs.existsSync(p));
  const live = await living();
  const known = stillGone(pending(), live);
  const more = left.filter((p) => !known.some((x) => x.path === p) && ID.test(path.basename(p)));
  remember([...known, ...more.map((p) => ({ path: p, sid: ID.exec(path.basename(p))[0].toLowerCase() }))]);
  const lines = await history((x) => ID.test(x) && !live.has(x));
  return { items: list.length - left.length, lines, left: left.length };
}

// ---------- Claude Code 會自動刪掉太久沒用的對話 ----------
const SETTINGS = path.join(CLAUDE, 'settings.json');
const LONG = 3650; // 十年
function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS, 'utf8').replace(/^\ufeff/, ''));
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

module.exports = { finish, purge, again, orphans, sweep, keepDays, keepForever };
