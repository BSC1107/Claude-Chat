'use strict';
// 資料夾還在不在。網路資料夾連不到時，Windows 要二十幾秒才會回答：不能讓整個程式跟著等
const fsp = require('fs').promises;
const path = require('path');

const WAIT = 1000; // 等多久
const AGAIN = 15000; // 連不到的，隔多久再問一次
const slow = new Set(); // 正在等回答、或剛剛連不到的磁碟和網路位置
const last = new Map(); // 資料夾 → 上次的答案
const FRESH = 60000; // 網路位置找得到資料夾之後，多久內算連得到
const up = new Map(); // 磁碟和網路位置 → 最近一次找得到的時間
const rootOf = (p) => path.parse(path.resolve(p)).root.toLowerCase();

async function isDir(p) {
  if (!p) return false;
  const root = rootOf(p);
  const guess = () => last.get(p) ?? !root.startsWith('\\\\'); // 不知道時：本機的當作還在（只是硬碟忙），網路的當作連不到
  if (slow.has(root)) return guess();
  const ask = fsp.stat(p).then(
    (s) => s.isDirectory(),
    () => false,
  );
  let timer;
  const out = await Promise.race([ask, new Promise((r) => (timer = setTimeout(r, WAIT, null)))]);
  clearTimeout(timer);
  if (out === null) {
    slow.add(root);
    ask.then((ok) => {
      last.set(p, ok);
      setTimeout(() => slow.delete(root), ok ? 0 : AGAIN).unref();
    });
    return guess();
  }
  last.set(p, out);
  if (out) up.set(root, Date.now()); // 很快就說沒有的，下次可能又要等很久：不算連得到
  return out;
}
// 現在能不能直接讀（同步的，讀了就得等到有回答）：連不到的磁碟、沒確認過的網路位置都不行
function canRead(p) {
  const root = rootOf(p);
  if (slow.has(root)) return false;
  return !root.startsWith('\\\\') || Date.now() - (up.get(root) || 0) < FRESH;
}
// 一個一個問：同一個連不到的位置只會等一次
async function onlyDirs(list) {
  const out = new Set();
  for (const p of new Set(list)) if (await isDir(p)) out.add(p);
  return out;
}

const waiting = () => slow.size > 0;

module.exports = { isDir, onlyDirs, waiting, canRead };
