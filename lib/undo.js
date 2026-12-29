'use strict';
// 一鍵復原：把 Claude 改過的檔案還原到某句話之前。真正還原的是 Claude Code（它改檔前會備份）；
// 它會直接蓋掉現在的內容，連使用者自己後來改的也蓋掉，所以這裡先留一份，反悔時可以「取消復原」
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { DATA } = require('./env');

const HOME = path.join(DATA, 'undo');
const dirOf = (sid) => path.join(HOME, sid);
const listOf = (sid) => path.join(dirOf(sid), 'files.json');

async function forget(sid) {
  await fsp.rm(dirOf(sid), { recursive: true, force: true });
}
const has = (sid) => fs.existsSync(listOf(sid));
// 還原前：把現在的樣子存起來。少存一個都不繼續，不然反悔時救不回來
// 連續復原好幾次：最早那份才是原本的內容，已經留過的不再蓋掉；
// 但兩次復原中間使用者自己又改過的檔案，要留現在這份，不然那次的修改就救不回來了
async function keep(sid, files) {
  let list = [];
  if (has(sid)) list = JSON.parse(await fsp.readFile(listOf(sid), 'utf8'));
  else await forget(sid); // 上次留到一半的
  await fsp.mkdir(dirOf(sid), { recursive: true });
  for (const file of files) {
    const old = list.find((x) => x.file === file);
    if (old && (old.after === undefined || old.after === print(file))) continue;
    const copy = fs.existsSync(file) ? crypto.randomUUID() : ''; // 空的：現在沒有這個檔案
    if (copy) await fsp.copyFile(file, path.join(dirOf(sid), copy));
    if (old) Object.assign(old, { copy, after: undefined });
    else list.push({ file, copy });
  }
  await fsp.writeFile(listOf(sid), JSON.stringify(list)); // 最後才寫：有這個檔就代表備份是完整的
}
const print = (file) => (fs.existsSync(file) ? crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex') : '');
// 還原後：記下檔案這時的樣子，取消時才知道使用者後來有沒有又改過
async function mark(sid, files) {
  const list = JSON.parse(await fsp.readFile(listOf(sid), 'utf8'));
  for (const x of list) if (files.includes(x.file)) x.after = print(x.file); // 這次沒動到的照舊，中間改過的才看得出來
  await fsp.writeFile(listOf(sid), JSON.stringify(list));
}
// 還原之後又被改過的檔案：取消復原會蓋掉它們
async function touched(sid) {
  const list = JSON.parse(await fsp.readFile(listOf(sid), 'utf8'));
  return list.filter((x) => x.after !== print(x.file)).map((x) => x.file);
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

module.exports = { HOME, has, keep, mark, touched, back, forget, changed, noteFor };
