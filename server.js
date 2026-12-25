'use strict';
// Claude Chat：Claude Code 的對話視窗。只在這台電腦上開（127.0.0.1），用的是你自己登入的 Claude Code 帳號。
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const claude = require('./runtime/claude');
const policy = require('./lib/policy');
const uploads = require('./lib/uploads');
const S = require('./lib/sessions');
const files = require('./lib/files');
const { zh } = require('./lib/commands');
const move = require('./lib/move');
const updater = require('./lib/update');
const { pullAll, accounts, login } = require('./lib/pull');

const PORT = Number(process.env.CHAT_PORT) || 47831, HOST = '127.0.0.1';
const DATA = path.resolve(__dirname, process.env.CHAT_DATA || '.data'), CONFIG = path.join(DATA, 'config.json'), UPLOADS = path.join(DATA, 'uploads'), PUBLIC = path.join(__dirname, 'public');
const NO_OPEN = process.argv.includes('--no-open') || !!process.env.CHAT_NO_OPEN;
const RESTARTED = process.argv.includes('--restarted'); // 由重新啟動鍵叫起來的：視窗已經開著，等舊的放開連接埠就好
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]), ORIGINS = new Set([...HOSTS].map((h) => 'http://' + h));
const IDLE_MS = 5 * 60000; // 閒置多久讓背後的 Claude 程序休息（省記憶體；下次送訊息自動接回）
const BUILD = (() => { // 啟動當下的程式內容：再點一次 start.cmd 時，用來分辨正在跑的是不是舊版
  const h = crypto.createHash('sha1'); for (const d of ['.', 'lib', 'runtime', 'public']) for (const f of fs.readdirSync(path.join(__dirname, d)).filter((x) => /^(package-lock\.json|.*\.(js|css|html|svg))$/.test(x)).sort()) h.update(d + '/' + f + '\n' + fs.readFileSync(path.join(__dirname, d, f), 'utf8').replace(/\r/g, '')); return h.digest('hex').slice(0, 12);
})();
const DEFAULT_MODE = 'auto', DEFAULT_MODEL = 'opus'; // 沒選過時的授權和模型；opus 是最新版 Opus（目前 5.6）。public/base.js 的新對話預設要一致
let MODELS = ['Opus', 'Sonnet', 'Haiku'].map((x) => ({ id: x.toLowerCase(), label: x + '（最新版）', latest: true })); // 還沒查到帳號的清單前先用這份
const MODES = [{ id: 'default', label: '先問我' }, { id: 'acceptEdits', label: '自動改檔' }, { id: 'plan', label: '只規劃' }, { id: 'auto', label: '自動' }];
const EFFORTS = [{ id: '', label: '思考：預設' }, { id: 'low', label: '思考：低' }, { id: 'medium', label: '思考：中' }, { id: 'high', label: '思考：高' }, { id: 'xhigh', label: '思考：很高' }, { id: 'max', label: '思考：最高' }];

// ---------- 設定 ----------
let config = { sessions: {} };
try { config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG, 'utf8')) }; } catch (err) { if (err.code !== 'ENOENT') console.error('設定檔讀不到，先用預設值：' + err.message); }
function saveConfig() { fs.mkdirSync(DATA, { recursive: true }); const tmp = CONFIG + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(config, null, 2)); fs.renameSync(tmp, CONFIG); }
const prefOf = (sid) => { const p = { mode: DEFAULT_MODE, effort: '', ...(config.sessions[sid] || {}) }; p.model = p.model || DEFAULT_MODEL; return p; };
// 批准後 Claude 換了授權模式（計畫核准、以後同類不用問）：畫面和下次接續都要跟著換
function keepMode(sid, mode) { if (!MODES.some((m) => m.id === mode)) return; config.sessions[sid] = { ...prefOf(sid), mode }; saveConfig(); }
// 計畫核准後的授權：回到進入「只規劃」之前的；不知道就用預設
function afterPlan(sid) { const p = prefOf(sid); return p.mode !== 'plan' ? p.mode : p.prev && p.prev !== 'plan' ? p.prev : DEFAULT_MODE; }
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// ---------- 即時更新 ----------
const clients = new Set();
function emit(ev) { const d = `data: ${JSON.stringify(ev)}\n\n`; for (const r of clients) { try { r.write(d); } catch { clients.delete(r); } } }
setInterval(() => { for (const r of clients) { try { r.write(': ping\n\n'); } catch { clients.delete(r); } } }, 25000).unref();

// ---------- 對話執行 ----------
const agents = new Map(); // sid → 正在這裡執行的對話
const starting = new Map(); // sid → 啟動中的 Promise（避免連按兩次開兩個）
const decisions = new Map(); // 等使用者批准或回答的事

function detailOf(name, i) {
  if (name === 'Bash' || name === 'PowerShell') return String(i.command || '');
  if (name === 'ExitPlanMode') return S.clip(i.plan, 12000);
  return S.clip(JSON.stringify(i, null, 2), 4000);
}
function ask(a, tool, input, opts) {
  return new Promise((resolve) => {
    const id = crypto.randomUUID(), q = tool === 'AskUserQuestion' && Array.isArray(input.questions), risk = q ? '' : policy.riskOf(tool, input);
    const finish = (r) => {
      if (!decisions.delete(id)) return;
      if (a.status === 'waiting' && ![...decisions.values()].some((d) => d.sid === a.sid)) a.status = 'working';
      emit({ t: 'state' }); resolve(r);
    };
    const canAlways = !q && !risk && Array.isArray(opts.suggestions) && opts.suggestions.length > 0; // 高風險的不給「以後都允許」
    decisions.set(id, { id, sid: a.sid, tool, input, risk, canAlways, finish, suggestions: opts.suggestions, kind: q ? 'question' : 'permission', summary: S.describe(tool, input),
      detail: q ? '' : detailOf(tool, input), diff: S.stepOf(tool, input).diff, questions: q ? input.questions : null });
    a.status = 'waiting';
    if (opts.signal) opts.signal.addEventListener('abort', () => finish({ behavior: 'deny', message: '請求已取消' }), { once: true });
    emit({ t: 'state' }); emit({ t: 'note', sid: a.sid, text: q ? '有問題要問你' : '等你批准：' + S.describe(tool, input) });
  });
}
function todos(a, name, i) {
  if (name === 'TodoWrite' && Array.isArray(i.todos)) a.todos = i.todos.map((t) => ({ t: S.clip(t.content, 120), s: t.status }));
  else if (name === 'TaskCreate' && i.subject) (a.todos = a.todos || []).push({ id: String(a.todos ? a.todos.length + 1 : 1), t: S.clip(i.subject, 120), s: 'pending' });
  else if (name === 'TaskUpdate' && a.todos && i.taskId) { const t = a.todos.find((x) => x.id === String(i.taskId)); if (t && i.status) t.s = i.status; a.todos = a.todos.filter((x) => x.s !== 'deleted'); }
}
function rest(a) { clearTimeout(a.idle); a.idle = setTimeout(() => { if (a.status === 'idle') { a.closing = true; a.run.endInput(); } }, IDLE_MS); }

async function pump(a) {
  const now = () => new Date().toISOString();
  try {
    for await (const e of a.run.events()) {
      if (e.working && a.status === 'idle') { a.status = 'working'; clearTimeout(a.idle); emit({ t: 'state' }); }
      if (e.type === 'Thinking') { if (a.activity !== '思考中…') { a.activity = '思考中…'; emit({ t: 'state' }); } }
      else if (e.type === 'OutputDelta') { a.partial += e.text; emit({ t: 'delta', sid: a.sid, text: e.text }); }
      else if (e.type === 'ModelReported') a.modelUsed = e.model;
      else if (e.type === 'Text') { a.partial = ''; a.live.push({ r: 'a', t: e.text, ts: now() }); }
      else if (e.type === 'ToolStarted') { const m = S.stepOf(e.name, e.input, now()); m.id = e.id; a.activity = m.t; todos(a, e.name, e.input || {}); a.live.push(m); }
      else if (e.type === 'ToolFinished') { const m = e.isError && a.live.find((x) => x.id === e.id); if (m) { m.err = S.clip(e.output, 1500); emit({ t: 'msg', sid: a.sid }); } }
      else if (e.type === 'Compacted') { a.ctx = e.context; a.live.push({ r: 'n', t: '對話已壓縮，前面的內容整理成摘要', ts: now() }); emit({ t: 'msg', sid: a.sid }); }
      else if (e.type === 'MessageDone') { if (e.context) a.ctx = e.context; emit({ t: 'msg', sid: a.sid }); emit({ t: 'state' }); }
      else if (e.type === 'RunCompleted' || e.type === 'RunFailed') {
        if (Object.entries(e.windows || {}).some(([k, v]) => windows()[k] !== v)) { config.windows = { ...windows(), ...e.windows }; saveConfig(); }
        if (!e.ok) a.live.push({ r: 's', t: a.stopped ? '已叫停' : '沒有正常完成：' + S.clip(e.reason, 500), ts: now() });
        else if (!a.stopped) emit({ t: 'note', sid: a.sid, done: 1, text: '回覆好了' });
        a.stopped = false; a.partial = ''; a.status = 'idle'; a.activity = ''; rest(a);
        emit({ t: 'msg', sid: a.sid }); emit({ t: 'state' }); refreshLimits();
      }
    }
  } catch (err) {
    console.error('對話中斷：', a.sid, err.message);
    a.live.push({ r: 's', t: '連線中斷：' + S.clip(err.message, 500), ts: now() });
    failed.set(a.sid, a.live[a.live.length - 1]);
  } finally {
    clearTimeout(a.idle);
    for (const d of [...decisions.values()]) if (d.sid === a.sid) d.finish({ behavior: 'deny', message: '對話已結束' });
    if (agents.get(a.sid) === a) agents.delete(a.sid);
    emit({ t: 'msg', sid: a.sid }); emit({ t: 'state' });
  }
}
const windows = () => config.windows || {}; // 模型 → 對話長度上限（用過才知道）
const failed = new Map(); // 中斷原因：對話檔裡不會有，要另外顯示

async function launch(sid, cwd, item) {
  fs.mkdirSync(UPLOADS, { recursive: true }); // 要先存在，Claude 讀附檔才不用每次請示
  const p = prefOf(sid), old = item ? await S.load(item.file) : { msgs: [], ctx: 0, model: '' }, a = { ctx: old.ctx, sid, cwd, status: 'idle', activity: '', partial: '', live: [], base: old.msgs.slice(), todos: null, title: item ? item.title : '', modelUsed: old.model, at: Date.now() };
  a.run = await claude.start({ sessionId: sid, resume: !!item, cwd, permissionMode: p.mode, model: p.model, effort: p.effort, extraDirs: [UPLOADS],
    onApproval: (n, i, o) => ask(a, n, i || {}, o),
    onPreTool: (n, i) => { const why = policy.riskOf(n, i); return why ? { ask: '高風險操作：' + why } : null; } });
  agents.set(sid, a); pump(a);
  return a;
}
async function agentFor(sid, cwd, item) {
  const cur = agents.get(sid); if (cur && !cur.closing) return cur;
  if (cur) { for (let i = 0; i < 50 && agents.get(sid) === cur; i++) await new Promise((r) => setTimeout(r, 100)); if (agents.get(sid) === cur) { cur.run.close(); agents.delete(sid); } } // 正在休息的先等它收好
  if (!starting.has(sid)) starting.set(sid, launch(sid, cwd, item).finally(() => starting.delete(sid)));
  return starting.get(sid);
}

// ---------- 剩餘額度（只在有人看著畫面時查，最多 5 分鐘一次） ----------
let limits = { items: [], ts: 0 }, limitsBusy = false;
async function refreshLimits(force) {
  if (limitsBusy || !clients.size || Date.now() - limits.ts < (force === true ? 15000 : 5 * 60000)) return;
  limitsBusy = true;
  try {
    fs.mkdirSync(DATA, { recursive: true });
    const u = (await claude.rateLimits(DATA)) || {}, r = u.rate_limits, items = [];
    const add = (label, w) => { if (w && typeof w.utilization === 'number') items.push({ label, left: Math.max(0, 100 - Math.round(w.utilization)), resets: w.resets_at || '' }); };
    if (r) { add('5 小時', r.five_hour); add('本週', r.seven_day); for (const m of r.model_scoped || []) add('本週 ' + m.display_name, m); }
    const x = r && r.extra_usage, money = (n) => (n / 10 ** (x.decimal_places || 2)).toFixed(2);
    const extra = x && x.is_enabled && typeof x.used_credits === 'number' ? `加購用量：已用 ${money(x.used_credits)}${x.monthly_limit ? ' / ' + money(x.monthly_limit) : ''} ${x.currency || ''}`.trim() : '';
    limits = { items, extra, ts: Date.now(), note: items.length ? '' : u.rate_limits_available === false ? '這個帳號沒有額度上限可以顯示' : '目前沒有額度資料' }; emit({ t: 'state' });
  } catch (err) { limits = { ...limits, ts: Date.now(), note: limits.items.length ? '' : '暫時查不到額度' }; emit({ t: 'state' }); console.error('查不到剩餘額度：' + err.message); } finally { limitsBusy = false; }
}
setInterval(refreshLimits, 60000).unref();

// ---------- 可以選的模型（開畫面時查一次，之後每天更新） ----------
let modelsAt = 0, commands = [];
async function refreshModels() {
  if (Date.now() - modelsAt < 24 * 3600000) return;
  modelsAt = Date.now();
  try { fs.mkdirSync(DATA, { recursive: true }); const l = await claude.catalog(DATA); commands = l.commands || []; if (l.models.length) { MODELS = l.models; emit({ t: 'state' }); } }
  catch (err) { modelsAt = Date.now() - 24 * 3600000 + 5 * 60000; console.error('查不到模型清單，5 分鐘後再試：' + err.message); }
}

// ---------- 有沒有新版（有人看著畫面時，一天到 GitHub 看一次 package.json 的版本號；只讀，不送任何資料） ----------
const VERSION = require('./package.json').version, REPO = 'BSC1107/Claude-Chat';
const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
let update = null, updateAt = 0;
async function checkUpdate() {
  if (!clients.size || Date.now() - updateAt < 24 * 3600000) return;
  updateAt = Date.now();
  try {
    const r = await fetch(`https://raw.githubusercontent.com/${REPO}/main/package.json`, { signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error('HTTP ' + r.status);
    const v = String((await r.json()).version || ''); update = /^\d+\.\d+\.\d+$/.test(v) && newer(v, VERSION) ? { version: v, url: `https://github.com/${REPO}/archive/refs/heads/main.zip` } : null; emit({ t: 'state' });
  } catch (err) { updateAt = Date.now() - 23 * 3600000; console.error('查不到有沒有新版，1 小時後再試：' + err.message); }
}
setInterval(checkUpdate, 10 * 60000).unref();

// ---------- 畫面資料 ----------
async function state() {
  const items = await S.list(), mine = new Set([...agents.keys(), ...starting.keys()]), out = await S.openElsewhere(mine), have = new Set(items.map((x) => x.sid));
  const view = (x) => { const a = agents.get(x.sid), p = prefOf(x.sid); return { sid: x.sid, title: p.title || x.title, pin: !!p.pin, cwd: x.cwd, ts: a ? Math.max(a.at, x.ts || 0) : x.ts, mode: p.mode, model: p.model, effort: p.effort, elsewhere: out.has(x.sid), gone: !isDir(x.cwd), status: a ? a.status : 'off', activity: a ? a.activity : '', todos: a ? a.todos : null, modelUsed: a ? a.modelUsed : '' }; };
  const fresh = [...agents.values()].filter((a) => !have.has(a.sid)).map((a) => ({ sid: a.sid, title: a.title || '新對話', cwd: a.cwd, ts: a.at })); // 剛開、還沒寫進紀錄檔的
  // 只列還有對話的資料夾
  const folders = [...new Set([...fresh, ...items].map((x) => x.cwd))].filter((p) => !/[\\/]\.claude[\\/]worktrees[\\/]/.test(p) && isDir(p));
  return { sessions: [...fresh, ...items].map(view).sort((a, b) => b.ts - a.ts), folders, models: MODELS, modes: MODES, efforts: EFFORTS, limits, build: BUILD, pid: process.pid, version: VERSION, update, later,
    decisions: [...decisions.values()].map(({ id, sid, tool, risk, canAlways, kind, summary, detail, diff, questions }) => ({ id, sid, tool, risk, canAlways, kind, summary, detail, diff, questions })) };
}
const find = async (sid) => (await S.list()).find((x) => x.sid === sid);

// ---------- HTTP ----------
// 畫面檔在啟動時就讀進來：檔案更新了、程式還沒重新啟動時，才不會變成新畫面配舊程式（按了出現 not found）
const PAGES = new Map(fs.readdirSync(PUBLIC).map((f) => ['/' + f, fs.readFileSync(path.join(PUBLIC, f))]));
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const IMG = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const SAFE = { 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" };
function send(res, code, body, type) {
  const raw = Buffer.isBuffer(body) || typeof body === 'string';
  res.writeHead(code, { ...SAFE, 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(raw ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((ok, no) => { let n = 0; const bufs = []; req.on('data', (c) => { n += c.length; if (n > 60e6) { no(Object.assign(new Error('內容太大'), { code: 413 })); req.destroy(); } else bufs.push(c); }); req.on('end', () => { try { ok(JSON.parse(Buffer.concat(bufs).toString('utf8') || '{}')); } catch { no(Object.assign(new Error('格式不對'), { code: 400 })); } }); req.on('error', no); });
}
// 回覆裡提到的圖片：只給看附檔資料夾和對話專案資料夾裡的
async function image(res, f) {
  const type = IMG[path.extname(f).toLowerCase()]; if (!type || !path.isAbsolute(f)) return send(res, 404, { error: '不是圖片' });
  let real; try { real = await fsp.realpath(f); } catch { return send(res, 404, { error: '找不到' }); }
  const home = os.homedir().toLowerCase(), roots = [UPLOADS, ...(await S.list()).map((x) => x.cwd), ...[...agents.values()].map((a) => a.cwd)].filter((r) => path.dirname(r) !== r && path.resolve(r).toLowerCase() !== home); // 磁碟根目錄、家目錄不算
  if (!IMG[path.extname(real).toLowerCase()] || ![...new Set(roots)].some((r) => { let x = r; try { x = fs.realpathSync(r); } catch { return false; } const rel = path.relative(x, real); return rel && !rel.startsWith('..') && !path.isAbsolute(rel); })) return send(res, 403, { error: '不在專案資料夾裡' });
  return send(res, 200, await fsp.readFile(real), type);
}

// 視窗都關掉就結束程式：頁面有說再見就等 1.5 秒（重新整理會馬上連回來），沒說（斷線、當掉）等 10 秒。
// 還有對話在執行：跳出視窗問一次，確定才中斷並結束；按否就把視窗開回來。問不了（不是 Windows）就等它們做完
let seen = Date.now(), opened = RESTARTED, bye = 0, asking = false, cantAsk = false; // 重新啟動後視窗沒連回來，也會自己結束
function quit() { for (const a of agents.values()) { try { a.run.close(); } catch { /* 已關 */ } } setTimeout(() => process.exit(0), 200); }
// 叫起新的一個（它會等連接埠），成功了才能關掉自己
function respawn() {
  const args = [...new Set([...process.argv.slice(2), '--no-open', '--restarted'])];
  return new Promise((ok, no) => { const p = spawn(process.execPath, [__filename, ...args], { cwd: __dirname, detached: true, stdio: 'ignore', windowsHide: true }); p.on('error', no); p.on('spawn', () => { p.unref(); ok(); }); });
}
const busyCount = () => [...agents.values()].filter((a) => a.status !== 'idle').length + starting.size;
async function closeIdle(sid) { const a = agents.get(sid); if (!a) return; a.closing = true; a.run.close(); for (let i = 0; i < 50 && agents.get(sid) === a; i++) await new Promise((r) => setTimeout(r, 100)); }
const messagesOf = async (sid) => { // 正在執行的看記憶體裡的，其他讀紀錄檔
  const a = agents.get(sid); if (a) return { msgs: a.base.concat(a.live), ctx: a.ctx, model: a.modelUsed, partial: a.partial, title: a.title, cwd: a.cwd };
  const it = await find(sid); if (!it) return null; const f = await S.load(it.file);
  return { msgs: failed.has(sid) ? f.msgs.concat(failed.get(sid)) : f.msgs, ctx: f.ctx, model: f.model, partial: '', title: it.title, cwd: it.cwd };
};
let updating = false, pulling = null, signing = false;
// 換成新的程式：重新啟動，或先更新再重新啟動。期間不收新訊息
async function renew(kind) {
  updating = true;
  try {
    if (kind === 'update') { for (const id of [...agents.keys()]) await closeIdle(id); await updater.apply({ root: __dirname, work: path.join(DATA, 'update'), zipUrl: update.url, version: update.version }); }
    await respawn();
  } catch (err) { updating = false; throw err; }
}
// 等對話都做完再換：全部停下來滿 3 秒才算（補充的訊息會接著做，中間會停一下）
let later = '', calm = 0;
setInterval(async () => {
  if (!later || updating) return; if (busyCount() || pulling || signing) { calm = 0; return; }
  if (!calm) calm = Date.now(); if (Date.now() - calm < 3000) return;
  const kind = later; later = ''; calm = 0;
  if (kind === 'update' && !update) return emit({ t: 'state' });
  try { await renew(kind); quit(); } catch (err) { console.error(err); emit({ t: 'say', text: (kind === 'update' ? '沒有更新成功：' : '沒有重新啟動成功：') + err.message }); emit({ t: 'state' }); }
}, 500).unref();
setInterval(async () => {
  if (!opened || asking || updating || clients.size || Date.now() - seen < (bye > seen - 3000 ? 1500 : 10000)) return;
  const n = busyCount();
  if (n) {
    if (cantAsk) return;
    asking = true; const yes = await files.confirmBox(`還有 ${n} 段對話在執行，關閉會中斷它們。\n確定要關閉嗎？`).catch(() => null); asking = false;
    if (yes === null) { cantAsk = true; return; }
    if (!yes) { seen = Date.now(); bye = 0; if (!clients.size && !NO_OPEN) openWindow(); return; }
  }
  opened = false; quit();
}, 500).unref();

async function route(req, res) {
  seen = Date.now();
  if (!HOSTS.has(req.headers.host || '')) return send(res, 403, { error: 'forbidden' }); // 擋其他網站偷偷呼叫
  const url = new URL(req.url, 'http://x'), P = url.pathname;
  if (req.method === 'GET') {
    if (P === '/api/state') return send(res, 200, await state());
    if (P === '/api/messages') {
      const m = await messagesOf(url.searchParams.get('sid') || ''), from = url.searchParams.get('from'); if (!m) return send(res, 404, { error: '找不到這段對話' });
      let n = Math.min(5000, Number(url.searchParams.get('n')) || 150); if (from) { const i = m.msgs.findIndex((x) => x.ts === from); if (i >= 0) n = Math.max(n, m.msgs.length - i + 10); } // 從搜尋跳過來：至少要給到那一句
      return send(res, 200, { total: m.msgs.length, msgs: m.msgs.slice(-n), partial: m.partial, ctx: m.ctx, win: windows()[m.model] || 0 });
    }
    if (P === '/api/export') { // 匯出成 Markdown 檔
      const sid = url.searchParams.get('sid') || '', m = await messagesOf(sid); if (!m) return send(res, 404, { error: '找不到這段對話' });
      const title = prefOf(sid).title || m.title || '對話', name = title.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim().slice(0, 60) || '對話';
      res.writeHead(200, { ...SAFE, 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="chat.md"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}.md` });
      return res.end(S.toMarkdown(title, m.cwd, m.msgs));
    }
    if (P === '/api/search') { const q = (url.searchParams.get('q') || '').trim(); return send(res, 200, q.length < 2 ? [] : await S.search(q)); }
    if (P === '/api/commands') { // / 指令：對話開著就問它（含專案自己的），沒開就用一般清單
      const a = agents.get(url.searchParams.get('sid') || ''); let l = commands; if (a) { try { l = await a.run.commands(); } catch { /* 用一般清單 */ } }
      return send(res, 200, l.filter((c) => c && c.name && !c.name.startsWith('__')).map((c) => zh({ name: c.name, desc: S.clip(c.description, 120), hint: S.clip(c.argumentHint, 60) })));
    }
    if (P === '/api/files') { // @ 選檔案：只列出已知專案資料夾
      const cwd = url.searchParams.get('cwd') || ''; if (!(await state()).folders.includes(cwd) && ![...agents.values()].some((a) => a.cwd === cwd)) return send(res, 403, { error: '不是專案資料夾' });
      return send(res, 200, files.rank(await files.all(cwd), (url.searchParams.get('q') || '').replace(/\\/g, '/')));
    }
    if (P === '/api/img') return image(res, url.searchParams.get('f') || '');
    if (P === '/api/events') {
      if (req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'forbidden' });
      res.writeHead(200, { ...SAFE, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' }); res.write(': ok\n\n');
      clients.add(res); opened = true; req.on('close', () => { clients.delete(res); seen = Date.now(); }); refreshLimits(); refreshModels(); checkUpdate(); return;
    }
    const f = P === '/' ? '/index.html' : P, page = PAGES.get(f), type = TYPES[path.extname(f)];
    return page && type ? send(res, 200, page, type) : send(res, 404, { error: 'not found' });
  }
  if (req.method !== 'POST' || !ORIGINS.has(req.headers.origin || '') || !/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 403, { error: 'forbidden' });
  const b = await readBody(req), sid = String(b.sid || '');

  if (updating && P !== '/api/dirs') return send(res, 409, { error: '正在更新或重新啟動，請等一下再送' });
  if (P === '/api/send') { // 送訊息：接續舊對話，或（帶 cwd）開新對話
    const images = (Array.isArray(b.images) ? b.images : []).filter((x) => x && Object.values(IMG).includes(x.type) && typeof x.data === 'string').slice(0, 4).map(({ type, data }) => ({ type, data }));
    let a = agents.get(sid), item = null, cwd = a && a.cwd, id = sid;
    if (!a) {
      if (b.cwd) { // 新對話
        cwd = path.resolve(String(b.cwd).trim().replace(/^"|"$/g, '')); if (!path.isAbsolute(String(b.cwd).trim().replace(/^"|"$/g, '')) || !isDir(cwd)) return send(res, 400, { error: '找不到這個資料夾' });
        id = crypto.randomUUID(); config.sessions[id] = { mode: MODES.some((m) => m.id === b.mode) ? b.mode : DEFAULT_MODE, model: MODELS.some((m) => m.id === b.model) ? b.model : DEFAULT_MODEL, effort: EFFORTS.some((m) => m.id === b.effort) ? b.effort : '' };
        saveConfig();
      } else {
        item = await find(sid); if (!item) return send(res, 404, { error: '找不到這段對話' });
        if (!isDir(item.cwd)) return send(res, 409, { error: '這段對話的資料夾已經不在了，只能看紀錄' });
        if (!b.force && (await S.openElsewhere(new Set(starting.keys()))).has(sid)) return send(res, 409, { elsewhere: true, error: '這段對話正開在終端機裡。請先在終端機輸入 /exit 關掉，再從這裡接續' });
        cwd = item.cwd;
      }
    }
    const up = uploads.save(UPLOADS, b.files); if (up.error) return send(res, 400, { error: up.error });
    const text = (String(b.text || '').trim() || (images.length ? '請看附圖。' : up.paths.length ? '請看附檔。' : '')) + uploads.note(up.paths);
    if (!text) return send(res, 400, { error: '沒有內容' });
    a = await agentFor(id, cwd, item); clearTimeout(a.idle); failed.delete(id);
    if (!a.title) a.title = S.clip(text.replace(/\s+/g, ' '), 60);
    if (a.status === 'idle') { a.todos = null; a.status = 'working'; a.activity = '讀取中…'; }
    a.live.push({ r: 'u', t: text + (images.length ? `\n［附圖 ${images.length} 張］` : ''), ts: new Date().toISOString() }); a.at = Date.now();
    a.run.send(text, images); emit({ t: 'msg', sid: id }); emit({ t: 'state' });
    return send(res, 200, { ok: true, sid: id });
  }
  if (P === '/api/stop') {
    const a = agents.get(sid); if (!a || a.status === 'idle') return send(res, 404, { error: '目前沒有在執行' });
    a.stopped = true; try { await a.run.cancel(); } catch { /* 已經停了 */ }
    return send(res, 200, { ok: true });
  }
  if (P === '/api/pref') { // 換授權、換模型（執行中也會馬上套用）
    if (!S.UUID.test(sid)) return send(res, 400, { error: '對話不正確' });
    const a = agents.get(sid), p = prefOf(sid);
    try {
      if (b.mode !== undefined) { if (!MODES.some((m) => m.id === b.mode)) return send(res, 400, { error: '沒有這個授權' }); if (a) await a.run.setPermissionMode(b.mode); if (b.mode === 'plan' && p.mode !== 'plan') p.prev = p.mode; p.mode = b.mode; }
      if (b.model !== undefined) { if (!MODELS.some((m) => m.id === b.model)) return send(res, 400, { error: '沒有這個模型' }); if (a) { await a.run.setModel(b.model); a.modelUsed = ''; } p.model = b.model; }
      if (b.effort !== undefined) { if (!EFFORTS.some((m) => m.id === b.effort)) return send(res, 400, { error: '沒有這個思考程度' }); if (a) await a.run.setEffort(b.effort); p.effort = b.effort; }
    } catch (err) { return send(res, 500, { error: '沒有換成功：' + err.message }); }
    config.sessions[sid] = p; saveConfig(); emit({ t: 'state' });
    return send(res, 200, { ok: true });
  }
  if (P === '/api/limits') { await refreshLimits(true); return send(res, 200, { ok: true }); }
  if (P === '/api/label') { // 改名、釘選（只影響這裡的清單，不改 Claude Code 的紀錄）
    if (!S.UUID.test(sid)) return send(res, 400, { error: '對話不正確' });
    const p = prefOf(sid); if (typeof b.title === 'string') { const t = S.clip(b.title.trim(), 80); if (t) p.title = t; else delete p.title; } if (typeof b.pin === 'boolean') { if (b.pin) p.pin = true; else delete p.pin; }
    config.sessions[sid] = p; saveConfig(); emit({ t: 'state' }); return send(res, 200, { ok: true });
  }
  if (P === '/api/delete') { // 對話紀錄移到資源回收筒
    const it = await find(sid), a = agents.get(sid); if (!it) return send(res, 404, { error: '找不到這段對話' });
    if (a && a.status !== 'idle') return send(res, 409, { error: '這段對話還在執行，請先叫停' });
    if ((await S.openElsewhere(new Set(agents.keys()))).has(sid)) return send(res, 409, { error: '這段對話正開在終端機裡，請先關掉再刪' });
    await closeIdle(sid);
    await files.recycle(path.resolve(it.file)); delete config.sessions[sid]; saveConfig(); emit({ t: 'state' }); return send(res, 200, { ok: true });
  }
  if (P === '/api/bye') { bye = Date.now(); return send(res, 200, { ok: true }); } // 頁面要關了（或重新整理）
  if (P === '/api/dirs') return send(res, 200, await files.dirs(b.path)); // 選資料夾
  if (P === '/api/relink') { // 專案資料夾搬家了：同一個舊位置（含底下）的對話一起改到新位置
    const it = await find(sid), to = String(b.cwd || '').trim(); if (!it) return send(res, 404, { error: '找不到這段對話' });
    if (isDir(it.cwd)) return send(res, 409, { error: '原本的資料夾還在，不用重新指定' });
    if (!path.isAbsolute(to) || !isDir(to)) return send(res, 400, { error: '找不到這個資料夾' });
    const from = it.cwd, out = await S.openElsewhere(new Set(agents.keys())), skipped = []; let n = 0;
    for (const x of await S.list()) {
      const next = move.remap(x.cwd, from, path.resolve(to)); if (!next || isDir(x.cwd)) continue;
      const a = agents.get(x.sid);
      try { if (!isDir(next)) throw new Error('新位置沒有對應的資料夾'); if (out.has(x.sid)) throw new Error('正開在終端機裡'); if (a && a.status !== 'idle') throw new Error('還在執行'); await closeIdle(x.sid); await move.rehome(x.file, x.cwd, next, S.PROJECTS, (f) => files.recycle(path.resolve(f))); S.forget(x.file); n++; }
      catch (err) { console.error('改路徑失敗：', x.sid, err.message); skipped.push(`${x.title}：${err.message}`); }
    }
    emit({ t: 'state' });
    return n ? send(res, 200, { ok: true, n, skipped }) : send(res, 409, { error: '沒有改成功：' + (skipped[0] || '找不到對話') });
  }
  if (P === '/api/open') { // 用檔案總管開啟專案資料夾
    const a = agents.get(sid), it = a || (await find(sid)); if (!it || !isDir(it.cwd)) return send(res, 404, { error: '資料夾不在了' });
    spawn(process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open', [path.resolve(it.cwd)], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); return send(res, 200, { ok: true });
  }
  if (P === '/api/decide') {
    const d = decisions.get(String(b.id || '')); if (!d) return send(res, 404, { error: '這件事已經處理過了' });
    if (b.action === 'deny') d.finish({ behavior: 'deny', message: d.kind === 'question' ? '使用者沒有回答，請自行判斷或換個方式進行' : b.message ? '使用者拒絕：' + S.clip(b.message, 2000) : '使用者拒絕了這項請求，請不要執行，改用其他方式或停下來說明。' });
    else if (d.kind === 'question') {
      const answers = {}; for (const q of d.questions) { const v = b.answers && b.answers[q.question]; if (typeof v !== 'string' || !v.trim()) return send(res, 400, { error: '還有問題沒有回答' }); answers[q.question] = v.trim(); }
      d.finish({ behavior: 'allow', updatedInput: { ...d.input, answers } });
    } else if (b.action === 'allow') {
      const mode = d.tool === 'ExitPlanMode' ? afterPlan(d.sid) : ''; if (mode) keepMode(d.sid, mode);
      d.finish({ behavior: 'allow', updatedInput: d.input, ...(mode ? { updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }] } : {}) });
    }
    else if (b.action === 'always' && d.canAlways) { const m = d.suggestions.find((x) => x && x.type === 'setMode'); if (m) keepMode(d.sid, m.mode); d.finish({ behavior: 'allow', updatedInput: d.input, updatedPermissions: d.suggestions }); }
    else return send(res, 400, { error: '不支援的決定' });
    return send(res, 200, { ok: true });
  }
  if (P === '/api/quit') {
    const busy = [...agents.values()].filter((a) => a.status !== 'idle').length;
    if (busy && !b.force) return send(res, 409, { error: `還有 ${busy} 段對話在執行` });
    send(res, 200, { ok: true }); return quit();
  }
  if (P === '/api/later') { later = ['restart', 'update'].includes(b.kind) ? b.kind : ''; calm = 0; emit({ t: 'state' }); return send(res, 200, { ok: true, later }); } // 等對話都做完再自動重新啟動或更新；空的是取消
  if (P === '/api/restart') { // 先把新的叫起來（它會等連接埠），成功了才關掉自己
    const busy = busyCount(); if (busy && !b.force) return send(res, 409, { error: `還有 ${busy} 段對話在執行` });
    try { await renew('restart'); } catch (err) { return send(res, 500, { error: '沒有重新啟動成功：' + err.message }); }
    send(res, 200, { ok: true, pid: process.pid }); return quit();
  }
  if (P === '/api/login') { // 打開瀏覽器登入 GitHub。畫面按取消或關掉時，這個請求會斷，登入程式也一起停
    if (signing) return send(res, 409, { error: '已經有一個登入在進行' });
    signing = true; const stop = new AbortController(); res.on('close', () => { if (!res.writableEnded) stop.abort(); });
    try { return send(res, 200, await login(stop.signal)); } catch (err) { return send(res, 500, { error: err.message }); } finally { signing = false; }
  }
  if (P === '/api/pull') { // 抓最新：沒給 only 只檢查有沒有新版；給了就更新選的那幾個；多給 account 就是這幾個改用這個帳號再檢查
    if (pulling) return send(res, 409, { error: '正在抓取，請等一下' });
    pulling = (async () => pullAll((await state()).folders, [...agents.values()].filter((a) => a.status !== 'idle').map((a) => a.cwd), __dirname, { only: Array.isArray(b.only) ? b.only.map(String) : null, account: Array.isArray(b.only) ? String(b.account || '') : '' }))().finally(() => { pulling = null; updateAt = 0; checkUpdate(); });
    try { const list = await pulling; return send(res, 200, { list, accounts: list.some((x) => x.login) ? await accounts() : [] }); } catch (err) { return send(res, 500, { error: err.message }); }
  }
  if (P === '/api/update') { // 一鍵更新：換好檔案就重新啟動
    if (!update) return send(res, 409, { error: '目前沒有新版' });
    if (busyCount()) return send(res, 409, { error: `還有 ${busyCount()} 段對話在執行，做完再更新` });
    try { await renew('update'); }
    catch (err) { console.error(err); return send(res, 500, { error: err.message }); }
    send(res, 200, { ok: true, pid: process.pid }); return quit();
  }
  return send(res, 404, { error: 'not found' });
}

// ---------- 啟動 ----------
function openWindow(hash = '') {
  const e = process.env, u = `http://${HOST}:${PORT}/${hash}`;
  const exe = [[e['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'], [e.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'], [e.ProgramFiles, 'Google/Chrome/Application/chrome.exe'], [e.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe']].filter(([r]) => r).map(([r, p]) => path.join(r, p)).find((p) => fs.existsSync(p));
  const [cmd, args] = exe ? [exe, [`--app=${u}`, '--window-size=1200,860']] : process.platform === 'win32' ? ['cmd.exe', ['/c', 'start', '', u]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [u]];
  try { const p = spawn(cmd, args, { detached: true, stdio: 'ignore' }); p.on('error', () => {}); p.unref(); } catch { /* 可以自己開網址 */ }
}
const server = http.createServer((req, res) => { route(req, res).catch((err) => { console.error(err); if (!res.headersSent) send(res, err.code >= 400 && err.code < 600 ? err.code : 500, { error: err.message }); }); });
// 問正在跑的那一個（只連自己這台電腦）
const askRunning = (method, p) => new Promise((ok, no) => {
  const r = http.request({ host: HOST, port: PORT, path: p, method, timeout: 10000, headers: { Origin: `http://${HOST}:${PORT}`, 'Content-Type': 'application/json' } }, (res) => { let d = ''; res.setEncoding('utf8'); res.on('data', (c) => { d += c; }); res.on('end', () => { try { ok({ code: res.statusCode, body: JSON.parse(d) }); } catch (err) { no(err); } }); });
  r.on('timeout', () => r.destroy(new Error('timeout'))); r.on('error', no); r.end(method === 'POST' ? '{}' : undefined);
});
// 已經有一個在跑：一樣的版本只開視窗；舊版而且沒有對話在執行就請它關掉、換這一個；有對話在執行就不打斷
async function takeOver() {
  let hash = '';
  try {
    const { body: s } = await askRunning('GET', '/api/state');
    if (!Array.isArray(s.sessions) || !Array.isArray(s.modes)) throw new Error(`埠 ${PORT} 被別的程式佔用`);
    if (s.build !== BUILD) { if ((await askRunning('POST', '/api/quit')).code === 200) return true; hash = '#update'; }
  } catch (err) { console.error(err.message); }
  if (!NO_OPEN) openWindow(hash);
  setTimeout(() => process.exit(0), 500); return false;
}
let retry = RESTARTED ? 1 : 0; // 舊的關掉後，等它放開連接埠
server.on('error', async (err) => {
  if (err.code !== 'EADDRINUSE' || retry > 40) { console.error(err); process.exit(1); }
  if (retry || await takeOver()) { retry++; setTimeout(() => server.listen(PORT, HOST), 250); }
});
server.on('listening', () => { console.log(`Claude Chat：http://${HOST}:${PORT}/`); if (!NO_OPEN) openWindow(); });
server.listen(PORT, HOST);
