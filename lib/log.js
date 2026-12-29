'use strict';
// 錯誤紀錄：程式在背景執行，看不到主控台，所以另外寫到 .data/error.log。超過 1 MB 就換一個新的，舊的留一份
const fs = require('fs');
const path = require('path');
const util = require('util');
const cp = require('child_process');

const MAX = 1024 * 1024;

// quiet：打不開時不跳出訊息（測試、試跑）。回傳的 started 在啟動完成後呼叫，fail 是啟動不了時用的
function install(dir, quiet) {
  let started = false;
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
  // 還沒啟動完就出錯則不同：留著也不能用，要讓使用者知道，不能一聲不響
  const fail = (err) => {
    console.error('Claude Chat 打不開：', err);
    if (!quiet) tell(`Claude Chat 打不開：\n${String((err && err.message) || err).slice(0, 400)}\n\n詳細內容在 ${file}`);
    process.exit(1);
  };
  process.on('uncaughtException', (err) => (started ? console.error('沒有處理到的錯誤：', err) : fail(err)));
  process.on('unhandledRejection', (err) => console.error('沒有處理到的錯誤：', err));
  return { fail, started: () => (started = true) };
}
// 程式在背景執行，要跳出視窗使用者才看得到。等按了確定才往下：Windows 會把還開著的視窗跟著程式一起關掉
function tell(text) {
  if (process.platform !== 'win32') return;
  try {
    const { dialogArgs } = require('./dialog');
    const ps = "[void][Windows.Forms.MessageBox]::Show($env:CHAT_MSG,'Claude Chat','OK','Error')";
    cp.spawnSync('powershell.exe', dialogArgs(ps), { env: { ...process.env, CHAT_MSG: text }, stdio: 'ignore', windowsHide: true });
  } catch {
    /* 跳不出來就只留紀錄 */
  }
}

module.exports = { install };
