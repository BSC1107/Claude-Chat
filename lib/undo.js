'use strict';
// 一鍵復原：把 Claude 改過的檔案還原到某句話之前。真正還原的是 Claude Code（它改檔前會備份）；
// 它會直接蓋掉現在的內容，連使用者自己後來改的也蓋掉，所以這裡先留一份，反悔時可以「取消復原」
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { DATA } = require('./env');

const HOME = path.join(DATA, 'undo');
const dirOf = (sid) => path.join(HOME, sid);
const listOf = (sid) => path.join(dirOf(sid), 'files.json');

async function forget(sid) {
  await fsp.rm(dirOf(sid), { recursive: true, force: true });
}
const has = (sid) => fs.existsSync(listOf(sid));
// 還原前：把現在的樣子存起來。少存一個都不繼續，不然反悔時救不回來
// 連續復原好幾次：最早那份才是使用者原本的內容，已經留過的檔案不再蓋掉
async function keep(sid, files) {
  let list = [];
  if (has(sid)) list = JSON.parse(await fsp.readFile(listOf(sid), 'utf8'));
  else await forget(sid); // 上次留到一半的
  await fsp.mkdir(dirOf(sid), { recursive: true });
  for (const file of files) {
    if (list.some((x) => x.file === file)) continue;
    const copy = fs.existsSync(file) ? String(list.length) : ''; // 空的：現在沒有這個檔案
    if (copy) await fsp.copyFile(file, path.join(dirOf(sid), copy));
    list.push({ file, copy });
  }
  await fsp.writeFile(listOf(sid), JSON.stringify(list)); // 最後才寫：有這個檔就代表備份是完整的
}
async function back(sid) {
  const list = JSON.parse(await fsp.readFile(listOf(sid), 'utf8'));
  for (const { file, copy } of list) {
    if (copy) {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.copyFile(path.join(dirOf(sid), copy), file);
    } else await fsp.rm(file, { force: true });
  }
  await forget(sid);
  return list.length;
}

// 檔案被換過：下次送訊息時順便告訴 Claude，它才不會照著記憶裡的舊內容改
const changed = new Set();
const NOTE = '\n\n［檔案剛剛被還原過，和之前看到的內容不一樣，修改前請重新讀取］';
function noteFor(sid) {
  return changed.delete(sid) ? NOTE : '';
}

module.exports = { HOME, has, keep, back, forget, changed, noteFor };
