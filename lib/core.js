'use strict';
// Claude 核心：Claude Agent SDK，裡面就有 claude.exe。程式內附一個固定的版本（node_modules），
// 使用者可以自己換新的：裝在 .data/core/<版本>/，用真的 Claude 檢查過才換上；內附的和上一個都留著，隨時能退回
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { ROOT, DATA } = require('./env');

const NAME = '@anthropic-ai/claude-agent-sdk';
const HOME = path.join(DATA, 'core');
const STATE = path.join(HOME, 'state.json'); // { version, previous }：空字串是內附的
const BUILTIN = '';
const NEED_MB = 1200; // 下載、解開要的空間
const isVersion = (v) => /^\d+\.\d+\.\d+$/.test(v);

const folderOf = (v, home = HOME) => (v === BUILTIN ? ROOT : path.join(home, v));
const sdkIn = (folder) => path.join(folder, 'node_modules', NAME);
function versionIn(folder) {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(sdkIn(folder), 'package.json'), 'utf8')).version || '');
  } catch {
    return '';
  }
}
function newer(a, b) {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
function readState(home = HOME) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8'));
    const ok = (v) => (isVersion(v) && versionIn(folderOf(v, home)) === v ? v : BUILTIN); // 資料夾被刪掉、不完整：用內附的
    return { version: ok(s.version), previous: s.previous === undefined ? undefined : ok(s.previous) };
  } catch {
    return { version: BUILTIN };
  }
}
function writeState(s, home = HOME) {
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, 'state.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify(s));
  fs.renameSync(file + '.tmp', file);
}
// 現在要用哪一個。內附的比較新時（更新了 Claude Chat）用內附的
function current() {
  if (process.env.CHAT_CORE) return { folder: process.env.CHAT_CORE, version: versionIn(process.env.CHAT_CORE), own: false }; // 檢查新核心時指定
  const inside = versionIn(ROOT);
  const { version } = readState();
  if (version !== BUILTIN && !newer(inside, version)) return { folder: folderOf(version), version, own: false };
  return { folder: ROOT, version: inside, own: true };
}

// ---------- 換新 ----------
const run = (cmd, args, opts) =>
  new Promise((ok, no) =>
    execFile(cmd, args, { windowsHide: true, maxBuffer: 32e6, ...opts }, (err, out, e2) =>
      err
        ? no(
            Object.assign(
              new Error(
                String(e2 || out || err.message)
                  .trim()
                  .slice(-600),
              ),
              { out },
            ),
          )
        : ok(out),
    ),
  );
async function latest() {
  const r = await fetch(`https://registry.npmjs.org/${NAME}/latest`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const { version } = await r.json();
  if (!isVersion(version)) throw new Error('版本號看不懂');
  return version;
}
// 不執行套件自帶的安裝腳本：用不到，也比較安全
async function install(folder, version) {
  const args = ['install', '--no-audit', '--no-fund', '--ignore-scripts'];
  fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ private: true, dependencies: { [NAME]: version } }));
  const opts = { cwd: folder, timeout: 20 * 60000 };
  if (process.platform === 'win32') await run('cmd.exe', ['/d', '/c', 'npm', ...args], opts);
  else await run('npm', args, opts);
}
// 在另一個程序裡用新核心真的跑一次：載得起來、查得到模型、能對話，而且危險操作攔得下來
async function check(folder) {
  try {
    return await run(process.execPath, [path.join(ROOT, 'scripts', 'check-claude.js'), '--chat'], {
      cwd: ROOT,
      timeout: 5 * 60000,
      env: { ...process.env, CHAT_CORE: folder },
    });
  } catch (err) {
    const bad = String(err.out || '')
      .split(/\r?\n/)
      .filter((x) => x.startsWith('失敗'))
      .join('；');
    throw new Error(bad || err.message);
  }
}
function freeMB(dir) {
  try {
    const s = fs.statfsSync(dir);
    return Math.floor((s.bavail * s.bsize) / 1e6);
  } catch {
    return Infinity; // 舊版 Node 查不到
  }
}
let doing = ''; // 正在做什麼；空的是沒有在換
async function update(o = {}) {
  const { home = HOME, find = latest, put = install, test = check, onStep = () => {} } = o;
  if (doing) throw new Error('已經在更新了');
  const step = (t) => {
    doing = t;
    onStep(t);
  };
  let folder = '';
  step('查詢新版');
  try {
    const now = readState(home);
    const using = now.version || versionIn(ROOT);
    const version = await find();
    if (!newer(version, using)) throw new Error(`目前的 ${using} 已經是最新版`);
    fs.mkdirSync(home, { recursive: true });
    if (freeMB(home) < NEED_MB) throw new Error(`硬碟空間不夠，至少要空出 ${NEED_MB / 1000} GB`);
    folder = folderOf(version, home);
    fs.rmSync(folder, { recursive: true, force: true }); // 上次裝到一半的
    fs.mkdirSync(folder);
    step(`下載 ${version}`);
    await put(folder, version);
    if (versionIn(folder) !== version) throw new Error('下載的內容不完整');
    step(`檢查 ${version} 能不能用`);
    await test(folder);
    writeState({ version, previous: now.version }, home);
    clean(home);
    return version;
  } catch (err) {
    if (folder) remove(folder);
    throw err;
  } finally {
    doing = '';
    onStep('');
  }
}
// 換回上一個；再按一次就換回來
function back(home = HOME) {
  if (doing) throw new Error('正在更新，請等一下');
  const s = readState(home);
  if (s.previous === undefined || s.previous === s.version) throw new Error('沒有可以退回的版本');
  writeState({ version: s.previous, previous: s.version }, home);
}
function remove(folder) {
  try {
    fs.rmSync(folder, { recursive: true, force: true });
  } catch {
    /* 還有程式在用：下次開程式再刪 */
  }
}
// 只留現在用的和上一個
function clean(home = HOME) {
  const s = readState(home);
  let names = [];
  try {
    names = fs.readdirSync(home).filter(isVersion);
  } catch {
    return; // 還沒換過
  }
  for (const v of names) if (v !== s.version && v !== s.previous) remove(folderOf(v, home));
}
function status() {
  const c = current();
  const s = readState();
  const other = s.previous === undefined || s.previous === s.version ? '' : s.previous || versionIn(ROOT);
  const useless = s.previous && !c.own ? false : !!s.previous && !newer(s.previous, versionIn(ROOT)); // 內附的已經比較新，退回也還是用內附的
  return { version: c.version, own: c.own, back: other === c.version || useless ? '' : other, doing };
}

const busy = () => !!doing;

module.exports = { busy, NAME, STATE, current, sdkIn, versionIn, newer, latest, update, back, clean, status, freeMB };
