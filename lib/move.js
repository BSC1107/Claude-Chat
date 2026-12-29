'use strict';
// 專案資料夾搬家後，讓舊對話接得回來：把紀錄裡的工作資料夾換成新位置，並放到 Claude Code 對應的專案資料夾底下
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const encode = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-'); // Claude Code 的專案資料夾命名
const trim = (p) => (path.dirname(p) === p ? p : p.replace(/[\\/]+$/, ''));
// p 是 from 本身或底下的資料夾 → 換成 to 底下的同一個位置；不相干就回傳空字串
function remap(p, from, to) {
  const a = trim(p),
    b = trim(from),
    win = process.platform === 'win32',
    eq = (x, y) => (win ? x.toLowerCase() === y.toLowerCase() : x === y);
  if (eq(a, b)) return trim(to);
  return eq(a.slice(0, b.length), b) && /[\\/]/.test(a[b.length] || '') ? path.join(to, a.slice(b.length)) : '';
}
const posix = (p) => p.replace(/^([A-Za-z]):/, (m, d) => '/' + d.toLowerCase()).replace(/\\/g, '/'); // Git Bash 的寫法：/d/Project/x
// 只換 "cwd" 欄位；訊息內文裡的字有跳脫（\"cwd\"），不會被碰到
function replaceCwd(buf, from, to) {
  let count = 0;
  for (const [a, b] of [
    [from, to],
    [posix(from), posix(to)],
  ].map((x) => x.map((p) => JSON.stringify(trim(p)).slice(1, -1)))) {
    const need = Buffer.from('"cwd":"' + a),
      put = Buffer.from('"cwd":"' + b),
      out = [];
    let i = 0,
      j = 0;
    while ((j = buf.indexOf(need, j)) >= 0) {
      const next = buf[j + need.length]; // 後面要是結尾引號或路徑分隔，免得 app 換到 app2
      if (next === 0x22 || next === 0x5c || next === 0x2f) {
        out.push(buf.subarray(i, j), put);
        i = j + need.length;
        count++;
      }
      j += need.length;
    }
    if (out.length) {
      out.push(buf.subarray(i));
      buf = Buffer.concat(out);
    }
  }
  return { buf, count };
}
// 回傳新的檔案位置。先把附屬的東西都放好，紀錄本身才換過去，舊檔最後移走。
// 有一步失敗就收掉這次放的東西：不然會變成兩段一樣編號的對話，之後可能刪錯
async function rehome(file, from, to, projects, discard) {
  const name = encode(trim(to));
  if (name.length > 200) throw new Error('新的資料夾路徑太長');
  const dir = path.join(projects, name),
    target = path.join(dir, path.basename(file)),
    same = path.resolve(target).toLowerCase() === path.resolve(file).toLowerCase();
  if (!same && fs.existsSync(target)) throw new Error('新位置已經有同一段對話');
  const st = await fsp.stat(file),
    { buf, count } = replaceCwd(await fsp.readFile(file), from, to);
  if (!count) throw new Error('紀錄裡找不到原本的資料夾');
  await fsp.mkdir(dir, { recursive: true });
  const tmp = target + '.tmp',
    side = file.replace(/\.jsonl$/, ''),
    side2 = target.replace(/\.jsonl$/, ''),
    mem = path.join(path.dirname(file), 'memory'),
    mem2 = path.join(dir, 'memory'),
    made = [tmp];
  const copy = async (a, b) => {
    made.push(b);
    await fsp.cp(a, b, { recursive: true });
  };
  try {
    if (!same) {
      if (fs.existsSync(side)) {
        if (fs.existsSync(side2)) throw new Error('新位置已經有同一段對話的檔案');
        await copy(side, side2);
      }
      const own = fs.existsSync(mem2);
      if (fs.existsSync(mem) && !(own && fs.readdirSync(mem2).length)) await copy(mem, mem2); // 專案記憶也帶過去；新位置有自己的就不動
    }
    await fsp.writeFile(tmp, buf);
    await fsp.utimes(tmp, st.atime, st.mtime); // 保留時間，清單順序才不會亂
    const now = await fsp.stat(file);
    if (now.size !== st.size || now.mtimeMs !== st.mtimeMs) throw new Error('對話剛好有更新，請再試一次');
    await fsp.rename(tmp, target);
    if (!same) {
      made.push(target);
      await discard(file).catch((err) => {
        if (fs.existsSync(file)) throw err; // 舊的還在才收回新的
      });
    }
  } catch (err) {
    // 舊的工具輸出已經被移走了就搬回去，不能兩邊都沒有
    if (made.includes(side2) && !fs.existsSync(side)) await fsp.rename(side2, side).catch(() => made.splice(made.indexOf(side2), 1));
    for (const p of made) await fsp.rm(p, { recursive: true, force: true }).catch(() => {});
    throw /^(EBUSY|EPERM|EACCES)$/.test(err.code) ? new Error('有檔案正被別的程式使用，請關掉它再試一次') : err;
  }
  return target;
}
module.exports = { rehome, remap, replaceCwd, encode };
