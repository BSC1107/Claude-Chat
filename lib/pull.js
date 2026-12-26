'use strict';
// 抓最新：先檢查各專案在遠端（GitHub 等）有沒有新版，再更新使用者選的。只做「直接往前」的更新，不合併、不覆蓋還沒提交的修改
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// 不跳登入視窗、不等輸入：沒登入就直接回報，免得卡住
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', LC_ALL: 'C' };
const git = (cwd, args, timeout = 20000) =>
  new Promise((ok, no) =>
    execFile('git', args, { cwd, env: ENV, windowsHide: true, timeout, maxBuffer: 32e6 }, (err, out, e2) =>
      err
        ? no(Object.assign(new Error(String(e2 || err.message).trim()), { missing: err.code === 'ENOENT', timeout: err.killed }))
        : ok(out.trim()),
    ),
  );
const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

// GitHub 帳號由 Git 內附的登入工具（Git Credential Manager）管，密碼和權杖都在它那裡，這裡只碰帳號名稱
const site = { url: 'https://github.com', cmd: 'git', args: ['credential-manager', 'github'] };
const why = (e) => {
  // 錯誤訊息翻成看得懂的話。auth：換帳號或登入可能就好
  const m = e.message;
  if (e.timeout) return { note: '連線逾時，請再試一次' };
  if (/auth|credential|could not read|permission denied|403|terminal prompts|repository .*not found/i.test(m))
    return { auth: true, note: '沒有權限或還沒登入 GitHub' };
  return { note: /resolve host|connect|network|timed out/i.test(m) ? '連不上網路' : m.split('\n').pop().slice(0, 160) };
};
const onSite = (url) => {
  try {
    return new URL(url).host === new URL(site.url).host;
  } catch {
    return false;
  }
}; // ssh 網址不是用帳號登入，不算
const remoteOf = async (top) => {
  const name = (await git(top, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])).split('/')[0];
  return { name, url: await git(top, ['config', '--get', `remote.${name}.url`]) };
};
// 這台電腦登入過的帳號；沒有登入工具時是 null
const accounts = () =>
  new Promise((ok) =>
    execFile(site.cmd, [...site.args, 'list'], { env: ENV, windowsHide: true, timeout: 20000 }, (err, out) =>
      ok(
        err
          ? null
          : out
              .split(/\r?\n/)
              .map((x) => x.trim())
              .filter(Boolean),
      ),
    ),
  );
// 這個帳號現在還能不能用：拿它去問一個不存在的專案。回「找不到」表示登入有效，要密碼就是過期了；全程碰不到密碼
async function check(account) {
  const u = new URL(site.url);
  u.username = account;
  u.pathname = `/${account}/claude-chat-login-check`;
  try {
    await git(os.homedir(), ['ls-remote', '--heads', u.href]);
    return 'ok';
  } catch (e) {
    if (/not found/i.test(e.message)) return 'ok';
    return why(e).auth ? 'expired' : 'offline';
  }
}
// 登入過的帳號和現在的狀態。tool：有沒有登入工具
async function status() {
  const l = await accounts();
  return { tool: !!l, list: await Promise.all((l || []).map(async (name) => ({ name, state: await check(name) }))) };
}
// 打開瀏覽器登入，回傳新加的帳號（重新登入舊帳號時是空的）。signal 中斷就連同它開的程式一起關掉
async function login(signal) {
  const before = await accounts();
  if (!before) throw new Error('找不到 Git 的登入工具，請更新 Git for Windows');
  await new Promise((ok, no) => {
    if (signal && signal.aborted) return no(new Error('已取消登入'));
    const kill = () => {
      if (process.platform === 'win32' && p.pid) execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {});
      else p.kill();
    };
    let late = false;
    const p = execFile(
      site.cmd,
      [...site.args, 'login', '--browser'],
      { env: { ...ENV, GCM_INTERACTIVE: 'auto' }, windowsHide: true },
      (err, out, e2) => {
        clearTimeout(t);
        if (signal) signal.removeEventListener('abort', kill);
        if (!err) return ok();
        console.error('登入失敗：', String(e2 || err.message).trim());
        no(new Error(late ? '等太久沒有登入，請再試一次' : signal && signal.aborted ? '已取消登入' : '沒有登入成功，請再試一次'));
      },
    );
    const t = setTimeout(() => {
      late = true;
      kill();
    }, 300000);
    if (signal) signal.addEventListener('abort', kill);
  });
  const now = (await accounts()) || [];
  return { accounts: now, added: now.filter((x) => !before.includes(x)) };
}
// 確認這個帳號讀得到專案，才記在那個專案的 Git 設定裡；讀不到就不動設定
async function useAccount(top, account) {
  const { name, url } = await remoteOf(top);
  if (!onSite(url)) throw new Error('這個專案不是放在 GitHub');
  const u = new URL(url),
    had = u.username;
  u.username = account;
  u.password = '';
  await git(top, ['ls-remote', '--heads', u.href], 60000);
  if (had) await git(top, ['remote', 'set-url', name, u.href]);
  else await git(top, ['config', '--local', `credential.${site.url}.username`, account]);
}

const BIG = 500; // 一次會動到這麼多檔案的算大更新，畫面上預設不勾
const lines = (s) => s.split('\0').filter(Boolean);
// apply 是 false：只檢查，能更新的回報 ready；true：照著更新
async function pullOne(top, { busy, self, apply, big }) {
  const r = (status, note, more) => ({ dir: top, name: path.basename(top), status, note, ...more });
  let up;
  try {
    up = await git(top, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  } catch {
    return r('none', (await git(top, ['remote']).catch(() => '')) ? '目前的分支沒有對應的遠端分支' : '只在這台電腦上，沒有連到 GitHub');
  }
  if (!apply) {
    // 更新時不再抓一次：使用者選的就是剛才看到的那一版
    try {
      await git(top, ['fetch', '--quiet'], 120000);
    } catch (e) {
      console.error('抓取失敗：', top, e.message);
      const w = why(e),
        rm = w.auth && (await remoteOf(top).catch(() => null)),
        login = !!rm && onSite(rm.url);
      return r('error', w.note, login ? { login, owner: new URL(rm.url).pathname.split('/')[1] } : {});
    }
  }
  const [ahead, behind] = (await git(top, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'])).split(/\s+/).map(Number);
  if (!behind) return r('same', '已經是最新' + (ahead ? `（有 ${ahead} 個提交還沒推上去）` : ''));
  if (ahead) return r('skip', `遠端有新版，但這裡也有 ${ahead} 個提交還沒推上去，要合併才行。可以請 Claude 處理`);
  if (busy) return r('skip', '有新版，但這個專案有對話正在執行，做完再抓');
  const changed = lines(await git(top, ['diff', '--name-only', '--no-renames', '-z', 'HEAD', up])),
    mine = new Set(lines(await git(top, ['diff', '--name-only', '--no-renames', '-z', 'HEAD']))),
    added = lines(await git(top, ['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', 'HEAD', up]));
  const hit = [...changed.filter((f) => mine.has(f)), ...added.filter((f) => !mine.has(f) && fs.existsSync(path.join(top, f)))]; // 後者：沒被 Git 管到的同名檔案（包含被忽略的，Git 會直接蓋掉）
  if (hit.length) return r('skip', `有新版，但會蓋到你還沒提交的檔案（${hit[0]}${hit.length > 1 ? ` 等 ${hit.length} 個` : ''}），先不動`);
  if (self) {
    // 自己的程式：套件有變就要重新安裝，交給更新鈕
    const dep = async (ref) => {
      const p = JSON.parse(await git(top, ['show', ref + ':package-lock.json'])).packages;
      p[''] = (p[''] || {}).dependencies;
      return JSON.stringify(p);
    };
    if ((await dep('HEAD').catch(() => '')) !== (await dep(up).catch(() => '')))
      return r('skip', '這次的新版要重新安裝套件，請用左下角的更新鈕');
  }
  const last = await git(top, ['log', '-1', '--format=%cs　%s', up]),
    url = (await git(top, ['remote', 'get-url', up.split('/')[0]]).catch(() => '')).replace(/^.*[/:]([^/:]+\/[^/]+?)(\.git)?$/, '$1');
  if (!apply) return r('ready', `會動到 ${changed.length} 個檔案`, { big: changed.length > big, last: last.slice(0, 120), from: url });
  try {
    await git(top, ['merge', '--ff-only', '--quiet', up], 120000);
  } catch (e) {
    console.error('更新失敗：', top, e.message);
    return r('error', '沒有更新：' + e.message.split('\n')[0].slice(0, 160));
  }
  return r('updated', `已更新，動到 ${changed.length} 個檔案` + (self ? '，重新啟動後生效' : ''), { self: !!self });
}
// folders：專案資料夾；busyDirs：正在執行的對話所在的資料夾；selfDir：Claude Chat 自己；only：要更新的專案（不給就只檢查）；account：only 這幾個改用這個帳號，再檢查一次（不更新）
async function pullAll(folders, busyDirs = [], selfDir = '', { only = null, big = BIG, account = '' } = {}) {
  if (account && !((await accounts()) || []).includes(account)) throw new Error('這台電腦沒有登入這個帳號');
  const topOf = async (d) => {
    try {
      return path.resolve(await git(d, ['rev-parse', '--show-toplevel']));
    } catch (e) {
      if (e.missing) throw new Error('這台電腦找不到 Git，請先安裝');
      return '';
    }
  };
  const tops = new Map(),
    out = [];
  for (const f of folders) {
    const t = await topOf(f);
    if (t) tops.set(key(t), t);
    else out.push({ dir: f, name: path.basename(f) || f, status: 'none', note: '不是 Git 專案' });
  }
  if (only) {
    const want = new Set(only.map(key));
    for (const k of [...tops.keys()]) if (!want.has(k)) tops.delete(k);
    out.length = 0;
    if (!tops.size) throw new Error('找不到這個專案');
  }
  const busy = new Set();
  for (const d of busyDirs) busy.add(key((await topOf(d)) || d));
  const one = async (k, t) => {
    if (account) {
      try {
        await useAccount(t, account);
      } catch (e) {
        console.error('換帳號失敗：', t, e.message);
        const w = why(e),
          rm = await remoteOf(t).catch(() => null);
        return {
          dir: t,
          name: path.basename(t),
          status: 'error',
          note: w.auth ? `${account} 沒有這個專案的權限` : w.note,
          login: true,
          owner: rm ? new URL(rm.url).pathname.split('/')[1] : '',
        };
      }
    }
    return pullOne(t, { busy: busy.has(k), self: !!selfDir && k === key(selfDir), apply: !!only && !account, big });
  };
  const done = await Promise.all(
    [...tops].map(([k, t]) => one(k, t).catch((e) => ({ dir: t, name: path.basename(t), status: 'error', note: e.message.slice(0, 160) }))),
  );
  const rank = { updated: 0, ready: 1, error: 2, skip: 3, same: 4, none: 5 };
  return [...done, ...out].sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
}
module.exports = { pullAll, accounts, status, login, site };
