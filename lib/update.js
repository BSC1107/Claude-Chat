'use strict';
// 一鍵更新：下載新版、蓋過程式檔案，再試跑看看（check）。有一步失敗就還原，不會留下一半新一半舊，也不會換成打不開的
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');

const run = (cmd, args, cwd, timeout = 60000) =>
  new Promise((ok, no) =>
    execFile(cmd, args, { cwd, windowsHide: true, timeout, maxBuffer: 32e6 }, (err, out, e2) =>
      err
        ? no(
            new Error(
              String(e2 || err.message)
                .trim()
                .slice(-400),
            ),
          )
        : ok(out),
    ),
  );
// 太久沒裝好時，連底下的程式一起關：不然它會在還原之後才寫進來
const npmOnWindows = (root) =>
  new Promise((ok, no) => {
    const p = execFile(
      'cmd.exe',
      ['/d', '/c', 'npm install --no-audit --no-fund'],
      { cwd: root, windowsHide: true, maxBuffer: 32e6 },
      (err, out, e2) => {
        clearTimeout(timer);
        if (err)
          no(
            new Error(
              String(late ? '安裝套件太久沒有完成' : e2 || err.message)
                .trim()
                .slice(-400),
            ),
          );
        else ok(out);
      },
    );
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      execFile('taskkill', ['/T', '/F', '/PID', String(p.pid)], { windowsHide: true }, () => {});
    }, 600000);
  });
const npmInstall = (root) =>
  process.platform === 'win32' ? npmOnWindows(root) : run('npm', ['install', '--no-audit', '--no-fund'], root, 600000);
const deps = (root) => {
  try {
    const p = { ...JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages };
    p[''] = (p[''] || {}).dependencies;
    return JSON.stringify(p);
  } catch {
    return '';
  }
};
async function listFiles(dir, rel = '') {
  const out = [];
  for (const e of await fsp.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (!rel && ['node_modules', '.git', '.data'].includes(e.name)) continue;
    if (e.isDirectory()) out.push(...(await listFiles(dir, r)));
    else if (e.isFile()) out.push(r);
  }
  return out;
}
// 新版的套件已經裝好、後來才失敗的：檔案還原後，套件也要裝回原本的
const reinstall = (install, root) => install(root).catch((err) => console.error('還原後，套件沒有裝回來：', err));
// 用 git clone 裝的：沒有自己的修改才更新
async function viaGit(root, version, install, check) {
  if ((await run('git', ['status', '--porcelain', '--untracked-files=no'], root)).trim())
    throw new Error('程式資料夾裡有還沒提交的修改，為了不蓋掉它們，沒有更新');
  if ((await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root)).trim() !== 'main')
    throw new Error('程式資料夾目前不在 main 分支，沒有更新');
  const before = deps(root);
  const at = (await run('git', ['rev-parse', 'HEAD'], root)).trim();
  // 只換到正式發佈的那一版，不是 main 上最新的
  const tag = `refs/tags/v${version}`;
  await run('git', ['fetch', '--no-tags', 'origin', `${tag}:${tag}`], root, 180000);
  await run('git', ['merge', '--ff-only', tag], root, 60000);
  let installed = false;
  try {
    if (deps(root) !== before) {
      installed = true; // 裝到一半失敗的也要裝回去
      await install(root);
    }
    await check();
  } catch (err) {
    await run('git', ['reset', '--hard', at], root); // 前面確認過沒有自己的修改，退回去不會弄丟東西
    if (installed) await reinstall(install, root);
    throw new Error('更新沒有成功，已還原成原本的版本：' + err.message);
  }
}
async function viaZip(root, work, zipUrl, version, install, check) {
  await fsp.rm(work, { recursive: true, force: true });
  const fresh = path.join(work, 'new'),
    old = path.join(work, 'old');
  await fsp.mkdir(fresh, { recursive: true });
  await fsp.mkdir(old);
  const r = await fetch(zipUrl, { signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw new Error('下載失敗：HTTP ' + r.status);
  const zip = path.join(work, 'new.zip');
  await fsp.writeFile(zip, Buffer.from(await r.arrayBuffer()));
  await run(
    process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'unzip',
    process.platform === 'win32' ? ['-xf', zip, '-C', fresh] : ['-q', zip, '-d', fresh],
    work,
  );
  const top = (await fsp.readdir(fresh, { withFileTypes: true })).filter((e) => e.isDirectory()),
    src = path.join(fresh, top.length === 1 ? top[0].name : '');
  let pkg = {};
  try {
    pkg = JSON.parse(await fsp.readFile(path.join(src, 'package.json'), 'utf8'));
  } catch {
    /* 下面會擋 */
  }
  if (pkg.name !== 'claude-chat' || pkg.version !== version || !fs.existsSync(path.join(src, 'server.js')))
    throw new Error('下載的內容不對，沒有更新');
  const list = await listFiles(src),
    had = list.filter((f) => fs.existsSync(path.join(root, f))),
    before = deps(root);
  const put = async (from, to, fs2) => {
    for (const f of fs2) {
      await fsp.mkdir(path.dirname(path.join(to, f)), { recursive: true });
      await fsp.copyFile(path.join(from, f), path.join(to, f));
    }
  };
  await put(root, old, had);
  let installed = false;
  try {
    await put(src, root, list);
    if (deps(root) !== before) {
      installed = true; // 裝到一半失敗的也要裝回去
      await install(root);
    }
    await check();
  } catch (err) {
    await put(old, root, had);
    for (const f of list) if (!had.includes(f)) await fsp.rm(path.join(root, f), { force: true });
    if (installed) await reinstall(install, root);
    throw new Error('更新沒有成功，已還原成原本的版本：' + err.message);
  }
  await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
}
const apply = ({ root, work, zipUrl, version, install = npmInstall, check = async () => {} }) =>
  fs.existsSync(path.join(root, '.git')) ? viaGit(root, version, install, check) : viaZip(root, work, zipUrl, version, install, check);
module.exports = { apply };
