'use strict';
// 使用者在對話框附上的一般檔案（PDF、Excel、Word、zip…）：存到 .data/uploads/日期/時間-亂數/原檔名，
// 再把完整路徑附在訊息後面，讓 Claude 直接讀檔。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_FILES = 5;
const MAX_BYTES = 10 * 1024 * 1024; // 單檔 10 MB
const MAX_TOTAL = 20 * 1024 * 1024; // 一次合計 20 MB

function safeName(name) {
  let n = path
    .basename(String(name || '').replace(/\\/g, '/'))
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!n) n = 'file';
  if (n.length > 120) {
    const ext = path.extname(n).slice(0, 16);
    n = n.slice(0, 120 - ext.length) + ext;
  }
  return n;
}

// files: [{ name, data(base64) }] → { paths } 或 { error }
// lim：{ files, bytes, total }，不給就用預設上限
function save(root, files, now = new Date(), lim = {}) {
  const maxF = lim.files || MAX_FILES,
    maxB = lim.bytes || MAX_BYTES,
    maxT = lim.total || MAX_TOTAL,
    mb = (n) => Math.round(n / 1048576);
  const list = Array.isArray(files) ? files.filter((f) => f && typeof f.data === 'string') : [];
  if (!list.length) return { paths: [] };
  if (list.length > maxF) return { error: `一次最多附 ${maxF} 個檔案` };
  const bufs = list.map((f) => Buffer.from(f.data, 'base64'));
  if (bufs.some((b) => b.length > maxB)) return { error: `檔案太大（單檔上限 ${mb(maxB)} MB）` };
  if (bufs.reduce((t, b) => t + b.length, 0) > maxT) return { error: `檔案合計太大（上限 ${mb(maxT)} MB）` };
  const pad = (x) => String(x).padStart(2, '0');
  const dir = path.join(
    root,
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${crypto.randomBytes(3).toString('hex')}`,
  );
  fs.mkdirSync(dir, { recursive: true });
  const used = new Set(),
    paths = [];
  list.forEach((f, i) => {
    const base = safeName(f.name),
      ext = path.extname(base),
      stem = base.slice(0, base.length - ext.length);
    let n = base;
    for (let k = 2; used.has(n.toLowerCase()); k++) n = `${stem} (${k})${ext}`;
    used.add(n.toLowerCase());
    const p = path.join(dir, n);
    fs.writeFileSync(p, bufs[i]);
    paths.push(p);
  });
  return { paths };
}

// 太久以前的附檔刪掉，免得越積越多（放在以日期命名的資料夾，整天一起刪）
const KEEP_DAYS = 90;
function clean(root, now = new Date()) {
  let days = [];
  try {
    days = fs.readdirSync(root).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  } catch {
    return; // 還沒附過檔案
  }
  for (const d of days) {
    if (now - new Date(d + 'T00:00:00') < (KEEP_DAYS + 1) * 86400000) continue;
    try {
      fs.rmSync(path.join(root, d), { recursive: true, force: true });
    } catch (err) {
      console.error('舊附檔刪不掉：', d, err.message); // 下次開程式再試
    }
  }
}

// 附在交辦內容後面的說明
const note = (paths) =>
  paths.length
    ? `\n\n［附檔 ${paths.length} 個］使用者附上的檔案已存在這台電腦，請直接讀取：\n` + paths.map((p) => '- ' + p).join('\n')
    : '';

module.exports = { save, clean, note, safeName, MAX_FILES, MAX_BYTES, MAX_TOTAL };
