'use strict';
// 共用的位置和連接埠
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA = path.resolve(ROOT, process.env.CHAT_DATA || '.data');
const HOST = '127.0.0.1';
const PORT = Number(process.env.CHAT_PORT) || 47831;

const RESTARTED = process.argv.includes('--restarted'); // 由重新啟動鍵叫起來的：視窗已經開著，等舊的放開連接埠就好

const TRIAL = process.env.CHAT_TRIAL || ''; // 'restart' 或 'update'： 換新版之前的試跑：只確認打得開，不開視窗、不清東西

module.exports = {
  TRIAL,
  ROOT,
  DATA,
  HOST,
  PORT,
  UPLOADS: path.join(DATA, 'uploads'),
  PUBLIC: path.join(ROOT, 'public'),
  // 一律不開視窗。重新啟動的不看 --no-open：舊版重新啟動時會自己加上去，結果之後該開的也開不了
  NO_OPEN: !!process.env.CHAT_NO_OPEN || (process.argv.includes('--no-open') && !RESTARTED),
  RESTARTED,
};
