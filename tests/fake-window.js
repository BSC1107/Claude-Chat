'use strict';
// 測試用：不真的開瀏覽器視窗，也不跳確認視窗，只記下來。確認視窗的回答看 answer.txt（沒有就是「否」）
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const files = require('../lib/files');
const dir = path.dirname(process.env.CHAT_DATA);
const note = (x) => fs.appendFileSync(path.join(dir, 'window.log'), x + '\n');
const spawn = cp.spawn;
cp.spawn = (cmd, args, o) => {
  if (!/(msedge|chrome|cmd)\.exe$|^(open|xdg-open)$/.test(cmd)) return spawn(cmd, args, o);
  note('open');
  return { on() {}, unref() {} };
};
// 「打不開」的訊息
const { spawnSync } = cp;
cp.spawnSync = (cmd, args, o) =>
  /powershell/.test(cmd) && o.env.CHAT_MSG ? note('tell ' + o.env.CHAT_MSG.replace(/\n/g, ' ')) : spawnSync(cmd, args, o);
files.confirmBox = async () => {
  note('ask');
  return fs.existsSync(path.join(dir, 'answer.txt')) && fs.readFileSync(path.join(dir, 'answer.txt'), 'utf8') === 'yes';
};
