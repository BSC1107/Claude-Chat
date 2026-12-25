'use strict';
// 設定檔（.data/config.json）：每段對話的授權、模型、名稱、釘選
// 寫入時先寫暫存檔再換上，並留一份上次的（.bak）；檔案壞掉時用備份救回來，壞的那份也留著
const fs = require('fs');
const path = require('path');
const { DATA } = require('./env');

const DEFAULT_MODE = 'auto'; // 沒選過時的授權和模型；public/base.js 的新對話預設要一致
const DEFAULT_MODEL = 'opus'; // 最新版 Opus（目前 5.6）
const MODES = [
  { id: 'default', label: '先問我' },
  { id: 'acceptEdits', label: '自動改檔' },
  { id: 'plan', label: '只規劃' },
  { id: 'auto', label: '自動' },
];
const isMode = (id) => MODES.some((m) => m.id === id);

function read(file) {
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!c || typeof c !== 'object' || !c.sessions || typeof c.sessions !== 'object') throw new Error('內容不完整');
  return c;
}
function load(file) {
  try {
    return read(file);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('設定檔讀不到，改用備份：' + err.message);
      try {
        fs.copyFileSync(file, file + '.broken');
      } catch {
        /* 留不了就算了 */
      }
    }
  }
  try {
    return read(file + '.bak');
  } catch {
    return { sessions: {} };
  }
}
// 防毒軟體剛好在掃描時會換不上去：等一下再試
function replace(from, to) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(from, to);
    } catch (err) {
      if (i >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
    }
  }
}
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  try {
    read(file); // 現在這份是好的才拿來當備份
    fs.copyFileSync(file, file + '.bak');
  } catch {
    /* 第一次寫，或現在這份壞了：保留原本的備份 */
  }
  replace(tmp, file);
}

const FILE = path.join(DATA, 'config.json');
const config = load(FILE);
// 存不進去時不丟錯誤：這次開著的期間照樣有效，也不能讓執行中的對話因此中斷
function save() {
  try {
    write(FILE, config);
  } catch (err) {
    console.error('設定存不進去：' + err.message);
  }
}
const prefOf = (sid) => {
  const p = { mode: DEFAULT_MODE, effort: '', ...config.sessions[sid] };
  p.model = p.model || DEFAULT_MODEL;
  return p;
};
function setPref(sid, pref) {
  config.sessions[sid] = pref;
  save();
}
function removePref(sid) {
  delete config.sessions[sid];
  save();
  save(); // 再存一次，備份那份裡的對話名稱也才會清掉
}
// 批准後 Claude 換了授權模式（計畫核准、以後同類不用問）：畫面和下次接續都要跟著換
function keepMode(sid, mode) {
  if (isMode(mode)) setPref(sid, { ...prefOf(sid), mode });
}
// 計畫核准後的授權：回到進入「只規劃」之前的；不知道就用預設
function modeAfterPlan(sid) {
  const p = prefOf(sid);
  if (p.mode !== 'plan') return p.mode;
  return p.prev && p.prev !== 'plan' ? p.prev : DEFAULT_MODE;
}
// 模型 → 對話長度上限（用過才知道）
const windows = () => config.windows || {};
function keepWindows(found) {
  if (!Object.entries(found || {}).some(([k, v]) => windows()[k] !== v)) return;
  config.windows = { ...windows(), ...found };
  save();
}

module.exports = {
  MODES,
  DEFAULT_MODE,
  DEFAULT_MODEL,
  isMode,
  prefOf,
  setPref,
  removePref,
  keepMode,
  modeAfterPlan,
  windows,
  keepWindows,
  load,
  write,
};
