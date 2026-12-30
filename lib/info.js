'use strict';
// 畫面上的背景資料：剩餘額度、可以選的模型、有沒有新版。只在有人看著畫面時查
const fs = require('fs');
const claude = require('../runtime/claude');
const { DATA } = require('./env');
const { newer } = require('./core');
const { clients, emit } = require('./events');

const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;
const REPO = 'BSC1107/Claude-Chat';
const VERSION = require('../package.json').version;
const EFFORTS = [
  { id: '', label: '思考：預設' },
  { id: 'low', label: '思考：低' },
  { id: 'medium', label: '思考：中' },
  { id: 'high', label: '思考：高' },
  { id: 'xhigh', label: '思考：很高' },
  { id: 'max', label: '思考：最高' },
];
// 會變的資料放在這裡，用的時候直接讀 info.models、info.limits…
const info = {
  models: ['Opus', 'Sonnet', 'Haiku'].map((x) => ({ id: x.toLowerCase(), label: x + '（最新版）', latest: true })), // 還沒查到帳號的清單前先用這份
  known: false, // models 是帳號真正的清單，不是上面那份先用的
  commands: [],
  limits: { items: [], ts: 0 },
  login: null, // Claude 帳號：{ state: 'ok' | 'none' | 'offline', name }；null 是還沒查到
  update: null, // 有新版時是 { version, url }
};

// ---------- 剩餘額度（最多 5 分鐘一次） ----------
let limitsBusy = false;
function limitItems(r) {
  const items = [];
  const add = (label, w) => {
    if (w && typeof w.utilization === 'number')
      items.push({ label, left: Math.max(0, 100 - Math.round(w.utilization)), resets: w.resets_at || '' });
  };
  if (!r) return items;
  add('5 小時', r.five_hour);
  add('本週', r.seven_day);
  for (const m of r.model_scoped || []) add('本週 ' + m.display_name, m);
  return items;
}
function extraUsage(x) {
  if (!x || !x.is_enabled || typeof x.used_credits !== 'number') return '';
  const money = (n) => (n / 10 ** (x.decimal_places || 2)).toFixed(2);
  const max = x.monthly_limit ? ' / ' + money(x.monthly_limit) : '';
  return `加購用量：已用 ${money(x.used_credits)}${max} ${x.currency || ''}`.trim();
}
// 查額度時順便知道帳號連不連得上
async function loginOf(u) {
  const a = (u && u.account) || {};
  const name = a.email || a.organization || '';
  if (name || (u && u.rate_limits)) return { state: 'ok', name };
  const { login } = await claude.health().catch(() => ({}));
  return { state: login ? 'offline' : 'none', name: login && info.login ? info.login.name : '' };
}
async function refreshLimits(force) {
  const wait = force === true ? 15000 : 5 * MINUTE;
  if (limitsBusy || !clients.size || Date.now() - info.limits.ts < wait) return;
  limitsBusy = true;
  try {
    fs.mkdirSync(DATA, { recursive: true });
    const u = (await claude.rateLimits(DATA)) || {};
    info.login = await loginOf(u);
    const items = limitItems(u.rate_limits);
    const note = items.length ? '' : u.rate_limits_available === false ? '這個帳號沒有額度上限可以顯示' : '目前沒有額度資料';
    info.limits = { items, extra: extraUsage(u.rate_limits && u.rate_limits.extra_usage), ts: Date.now(), note };
  } catch (err) {
    console.error('查不到剩餘額度：' + err.message);
    info.login = await loginOf(null);
    info.limits = { ...info.limits, ts: Date.now(), note: info.limits.items.length ? '' : '暫時查不到額度' };
  } finally {
    limitsBusy = false;
  }
  emit({ t: 'state' });
}

// ---------- 可以選的模型和 / 指令（開畫面時查一次，之後每天更新） ----------
let modelsAt = 0;
async function refreshModels(force) {
  if (force !== true && Date.now() - modelsAt < DAY) return;
  modelsAt = Date.now();
  try {
    fs.mkdirSync(DATA, { recursive: true });
    const found = await claude.catalog(DATA);
    info.commands = found.commands || [];
    if (!found.models.length) return;
    info.models = found.models;
    info.known = true;
    emit({ t: 'state' });
  } catch (err) {
    modelsAt = Date.now() - DAY + 5 * MINUTE;
    console.error('查不到模型清單，5 分鐘後再試：' + err.message);
  }
}

// ---------- 有沒有新版（一天到 GitHub 看一次；只讀，不送任何資料） ----------
// 只認正式發佈的版本（Releases）：平常推到 main 的東西不會變成大家的更新
let updateAt = 0;
// GitHub 的「最新版本」網址會轉到 …/releases/tag/v2.1.0；草稿和測試版不算，還沒發佈過的轉到 …/releases
// 不用 api.github.com：那裡同一個網路一小時只能查 60 次，公司共用網路很容易用完
function updateOf(location, now) {
  const [, version] = /\/releases\/tag\/v(\d+\.\d+\.\d+)$/.exec(String(location || '')) || [];
  if (!version || !newer(version, now)) return null;
  return { version, url: `https://github.com/${REPO}/archive/refs/tags/v${version}.zip` };
}

async function checkUpdate(force) {
  if (!clients.size || (force !== true && Date.now() - updateAt < DAY)) return;
  updateAt = Date.now();
  try {
    const r = await fetch(`https://github.com/${REPO}/releases/latest`, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    const to = r.headers.get('location');
    if (!to) throw new Error('HTTP ' + r.status);
    info.update = updateOf(to, VERSION);
    emit({ t: 'state' });
  } catch (err) {
    updateAt = Date.now() - DAY + 60 * MINUTE;
    console.error('查不到有沒有新版，1 小時後再試：' + err.message);
  }
}
setInterval(refreshLimits, MINUTE).unref();
setInterval(checkUpdate, 10 * MINUTE).unref();

module.exports = { updateOf, info, EFFORTS, VERSION, refreshLimits, refreshModels, checkUpdate };
