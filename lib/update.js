'use strict';
// 一鍵更新：下載新版、蓋過程式檔案。失敗就還原，不會留下一半新一半舊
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
const npmInstall = (root) =>
  process.platform === 'win32'
    ? run('cmd.exe', ['/d', '/c', 'npm install --no-audit --no-fund'], root, 600000)
    : run('npm', ['install', '--no-audit', '--no-fund'], root, 600000);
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
// 用 git clone 裝的：沒有自己的修改才更新
async function viaGit(root, install) {
  if ((await run('git', ['status', '--porcelain', '--untracked-files=no'], root)).trim())
    throw new Error('程式資料夾裡有還沒提交的修改，為了不蓋掉它們，沒有更新');
  if ((await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root)).trim() !== 'main')
    throw new Error('程式資料夾目前不在 main 分支，沒有更新');
  const before = deps(root);
  const at = (await run('git', ['rev-parse', 'HEAD'], root)).trim();
  await run('git', ['pull', '--ff-only'], root, 180000);
  if (deps(root) === before) return;
  try {
    await install(root);
  } catch (err) {
    await run('git', ['reset', '--hard', at], root); // 前面確認過沒有自己的修改，退回去不會弄丟東西
    throw new Error('更新沒有成功，已還原成原本的版本：' + err.message);
  }
}
async function viaZip(root, work, zipUrl, version, install) {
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
  try {
    await put(src, root, list);
    if (deps(root) !== before) await install(root);
  } catch (err) {
    await put(old, root, had);
    for (const f of list) if (!had.includes(f)) await fsp.rm(path.join(root, f), { force: true });
    throw new Error('更新沒有成功，已還原成原本的版本：' + err.message);
  }
  await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
}
const apply = ({ root, work, zipUrl, version, install = npmInstall }) =>
  fs.existsSync(path.join(root, '.git')) ? viaGit(root, install) : viaZip(root, work, zipUrl, version, install);
module.exports = { apply };
