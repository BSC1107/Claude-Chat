'use strict';
// 錯誤紀錄：程式在背景執行，看不到主控台，所以另外寫到 .data/error.log。超過 1 MB 就換一個新的，舊的留一份
const fs = require('fs');
const path = require('path');
const util = require('util');

const MAX = 1024 * 1024;

function install(dir) {
  const file = path.join(dir, 'error.log');
  const show = console.error.bind(console);
  console.error = (...args) => {
    show(...args);
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (fs.existsSync(file) && fs.statSync(file).size > MAX) fs.renameSync(file, file + '.old');
      fs.appendFileSync(file, `${new Date().toISOString()} ${util.format(...args)}\n`);
    } catch {
      /* 寫不進去也不能影響使用 */
    }
  };
  // 漏接的錯誤：記下來、繼續跑。整個程式關掉的話，所有執行中的對話都會一起中斷
  process.on('uncaughtException', (err) => console.error('沒有處理到的錯誤：', err));
  process.on('unhandledRejection', (err) => console.error('沒有處理到的錯誤：', err));
}

module.exports = { install };
