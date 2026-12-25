'use strict';
// 共用的位置和連接埠
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA = path.resolve(ROOT, process.env.CHAT_DATA || '.data');
const HOST = '127.0.0.1';
const PORT = Number(process.env.CHAT_PORT) || 47831;

module.exports = {
  ROOT,
  DATA,
  HOST,
  PORT,
  UPLOADS: path.join(DATA, 'uploads'),
  PUBLIC: path.join(ROOT, 'public'),
  NO_OPEN: process.argv.includes('--no-open') || !!process.env.CHAT_NO_OPEN,
  RESTARTED: process.argv.includes('--restarted'), // 由重新啟動鍵叫起來的：視窗已經開著，等舊的放開連接埠就好
};
