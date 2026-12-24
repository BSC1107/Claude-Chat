'use strict';
// 一鍵抓最新：把各專案更新到遠端（GitHub 等）的最新版。只做「直接往前」的更新，不合併、不覆蓋還沒提交的修改
const path = require('path');
const { execFile } = require('child_process');

// 不跳登入視窗、不等輸入：沒登入就直接回報，免得卡住
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', LC_ALL: 'C' };
const git = (cwd, args, timeout = 20000) => new Promise((ok, no) => execFile('git', args, { cwd, env: ENV, windowsHide: true, timeout, maxBuffer: 32e6 }, (err, out, e2) => (err ? no(Object.assign(new Error(String(e2 || err.message).trim()), { missing: err.code === 'ENOENT', timeout: err.killed })) : ok(out.trim()))));
const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

const BIG = 500; // 一次會動到這麼多檔案的，先問過再更新
async function pullOne(top, { busy, self, force, big }) {
  const r = (status, note) => ({ dir: top, name: path.basename(top), status, note });
  let up; try { up = await git(top, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']); } catch { return r('none', (await git(top, ['remote']).catch(() => '')) ? '目前的分支沒有對應的遠端分支' : '只在這台電腦上，沒有連到 GitHub'); }
  try { await git(top, ['fetch', '--quiet'], 120000); }
  catch (e) { console.error('抓取失敗：', top, e.message); return r('error', e.timeout ? '連線逾時，請再試一次' : /auth|credential|could not read|permission denied|403|terminal prompts/i.test(e.message) ? '沒有權限或還沒登入 GitHub' : /resolve host|connect|network|timed out/i.test(e.message) ? '連不上網路' : e.message.split('\n').pop().slice(0, 160)); }
  const [ahead, behind] = (await git(top, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'])).split(/\s+/).map(Number);
  if (!behind) return r('same', '已經是最新' + (ahead ? `（有 ${ahead} 個提交還沒推上去）` : ''));
  if (ahead) return r('skip', `遠端有 ${behind} 個新提交，這裡也有 ${ahead} 個還沒推上去，要合併才行。可以請 Claude 處理`);
  if (busy) return r('skip', `有 ${behind} 個新提交，但這個專案有對話正在執行，做完再抓`);
  if (!force) { const n = (await git(top, ['diff', '--name-only', 'HEAD', up])).split('\n').filter(Boolean).length; if (n > big) return r('big', `這次更新很大，會動到 ${n} 個檔案，先不動`); }
  if (self) { // 自己的程式：套件有變就要重新安裝，交給更新鈕
    const dep = async (ref) => { const p = JSON.parse(await git(top, ['show', ref + ':package-lock.json'])).packages; p[''] = (p[''] || {}).dependencies; return JSON.stringify(p); };
    if (await dep('HEAD').catch(() => '') !== await dep(up).catch(() => '')) return r('skip', '這次的新版要重新安裝套件，請用左下角的更新鈕');
  }
  try { await git(top, ['merge', '--ff-only', '--quiet', up], 120000); }
  catch (e) { console.error('更新失敗：', top, e.message); return r('skip', /would be overwritten|local changes|untracked/i.test(e.message) ? `有 ${behind} 個新提交，但會蓋到你還沒提交的修改，先不動` : e.message.split('\n')[0].slice(0, 160)); }
  return { ...r('updated', `更新了 ${behind} 個提交` + (self ? '，重新啟動後生效' : '')), self: !!self };
}
// folders：專案資料夾；busyDirs：正在執行的對話所在的資料夾；selfDir：Claude Chat 自己
// only：只更新這一個專案，大更新也照做（使用者已經確認過）
async function pullAll(folders, busyDirs = [], selfDir = '', { only = '', big = BIG } = {}) {
  const topOf = async (d) => { try { return path.resolve(await git(d, ['rev-parse', '--show-toplevel'])); } catch (e) { if (e.missing) throw new Error('這台電腦找不到 Git，請先安裝'); return ''; } };
  const tops = new Map(), out = []; for (const f of folders) { const t = await topOf(f); if (t) tops.set(key(t), t); else out.push({ dir: f, name: path.basename(f) || f, status: 'none', note: '不是 Git 專案' }); }
  if (only) { const t = tops.get(key(only)); if (!t) throw new Error('找不到這個專案'); tops.clear(); tops.set(key(t), t); out.length = 0; }
  const busy = new Set(); for (const d of busyDirs) busy.add(key(await topOf(d) || d));
  const done = await Promise.all([...tops].map(([k, t]) => pullOne(t, { busy: busy.has(k), self: !!selfDir && k === key(selfDir), force: !!only, big }).catch((e) => ({ dir: t, name: path.basename(t), status: 'error', note: e.message.slice(0, 160) }))));
  const rank = { updated: 0, error: 1, big: 2, skip: 3, same: 4, none: 5 }; return [...done, ...out].sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
}
module.exports = { pullAll };
