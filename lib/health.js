'use strict';
// 健康檢查：把會影響使用的東西看一遍，寫明怎麼處理。可以複製成文字，找人幫忙時用
const fs = require('fs');
const os = require('os');
const path = require('path');
const claude = require('../runtime/claude');
const core = require('./core');
const purge = require('./purge');
const { status } = require('./pull');
const { DATA } = require('./env');
const { VERSION } = require('./info');

const DAY = 24 * 3600000;
const LABEL = { ok: '正常', warn: '注意', bad: '有問題' };
const hideHome = (s) => s.split(os.homedir()).join('~'); // 報告會貼給別人看，不帶使用者名稱

async function login() {
  const h = await claude.health();
  const fix = '打開終端機，輸入 claude 按 Enter，再輸入 /login 登入';
  if (!h.ok) return ['bad', h.detail, '按下面的「更新核心」；還是不行就重新下載 Claude Chat'];
  if (!h.login) return ['bad', '這台電腦沒有登入 Claude', fix];
  try {
    fs.mkdirSync(DATA, { recursive: true }); // 剛裝好時還沒有
    const { account } = (await claude.rateLimits(DATA)) || {};
    const who = account && (account.email || account.organization);
    return Object.assign(['ok', '已登入，連得上帳號'], { who: who ? String(who) : '' }); // 帳號只給畫面看，不寫進報告
  } catch (err) {
    return ['warn', '有登入資料，但查不到帳號：' + err.message, '先確認能不能對話。不能的話：' + fix];
  }
}
// 抓最新和推送用的帳號。沒登入不算問題，有的人用不到
async function github() {
  const { tool, list } = await status();
  if (!list.length) return ['ok', tool ? '沒有登入，用不到就不用理它' : '找不到 Git 的登入工具，用不到就不用理它'];
  const old = list.filter((x) => x.state === 'expired');
  if (old.length) return ['warn', '登入過期', '關掉這個視窗，點左下角的 GitHub 重新登入'];
  const good = list.filter((x) => x.state === 'ok');
  if (!good.length) return ['warn', '現在連不上 GitHub', '檢查網路，晚點再試'];
  return Object.assign(['ok', '已連接'], { who: good.map((x) => x.name).join('、') });
}
// 有回應就好，內容不重要。偶爾斷一下很正常，試三次都不行才算
async function network(get = fetch) {
  let why = '';
  for (let i = 0; i < 3; i++) {
    try {
      await get('https://api.anthropic.com/', { method: 'HEAD', signal: AbortSignal.timeout(8000) });
      return ['ok', '連得到 Anthropic'];
    } catch (err) {
      why = (err.cause && err.cause.code) || err.message;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return ['bad', `連不到 Anthropic（${why}）`, '檢查網路、VPN 或防火牆'];
}
async function engine() {
  const c = core.status();
  const now = `${c.version || '找不到'}${c.own ? '（內附的）' : ''}`;
  try {
    c.latest = await core.latest();
  } catch {
    return [['ok', `${now}，查不到有沒有新版`], c];
  }
  if (!core.newer(c.latest, c.version)) return [['ok', `${now}，是最新版`], c];
  return [['ok', `${now}，有新版 ${c.latest}`, '能正常使用就不用急著更新。選不到新模型，或對話一直失敗時再更新'], c];
}
function disk() {
  const mb = core.freeMB(fs.existsSync(DATA) ? DATA : os.homedir());
  if (mb === Infinity) return ['ok', '查不到剩餘空間'];
  const gb = (mb / 1000).toFixed(1) + ' GB';
  if (mb < 500) return ['bad', `只剩 ${gb}`, '清出一些空間，不然對話紀錄會存不進去'];
  return mb < 3000 ? ['warn', `剩 ${gb}`, '快滿了，找時間清一下'] : ['ok', `剩 ${gb}`];
}
function settings() {
  const f = path.join(DATA, 'write-test.tmp');
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(f, 'x');
    fs.rmSync(f);
    return ['ok', '存得進去', 'Claude Chat 自己記的東西：每段對話的名稱、釘選、授權和模型。對話內容不在這裡'];
  } catch (err) {
    return ['bad', '存不進去：' + err.message, `確認 ${DATA} 這個資料夾可以寫入`];
  }
}
// Claude Code 會自動刪掉太久沒用的對話（沒設定就是 30 天）
function keeping() {
  const days = purge.keepDays();
  if (days >= 365) return ['ok', `${days >= 3650 ? '一直留著' : `${days} 天沒用才會刪`}`];
  return ['warn', `Claude Code 會自動刪掉 ${days} 天沒用的對話`, '想一直留著就按「不要自動刪」', 'keep'];
}
async function leftovers() {
  const n = (await purge.orphans()).length;
  if (!n) return ['ok', '沒有'];
  return ['warn', `${n} 個`, '以前刪掉的對話留下的備份和暫存，用不到了，可以清掉', 'sweep'];
}
// 最近 7 天的錯誤：一筆是「時間 內容」開頭的那一行
function errors(file = path.join(DATA, 'error.log'), now = Date.now()) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8').slice(-200000);
  } catch {
    /* 沒有錯誤紀錄 */
  }
  const list = text.split('\n').filter((x) => now - Date.parse((/^\d{4}-\d\d-\d\dT[\d:.]+Z(?= )/.exec(x) || [])[0]) < 7 * DAY);
  return list.slice(-200);
}

async function health() {
  const safe = async (f) => {
    try {
      return await f();
    } catch (err) {
      return ['warn', '檢查不了：' + err.message];
    }
  };
  const [a, g, b, d, e, [c, engineInfo]] = await Promise.all([
    safe(login),
    safe(github),
    safe(network),
    safe(keeping),
    safe(leftovers),
    engine(),
  ]);
  if (b[0] === 'bad' && a[0] === 'ok') b.splice(0, 3, 'ok', '連得到 Anthropic'); // 帳號都查得到了，網路就是通的
  const logs = errors();
  const items = [
    ['Claude 帳號', a],
    ['GitHub 帳號', g],
    ['網路', b],
    ['Claude 核心', c],
    ['對話保留', d],
    ['刪除後的殘留', e],
    ['設定檔', settings()],
    ['硬碟空間', disk()],
    [
      '最近 7 天的錯誤',
      logs.length ? ['warn', `${logs.length} 筆`, '用起來正常就不用理它；有問題時按「複製報告」找人幫忙'] : ['ok', '沒有'],
    ],
  ].map(([name, r]) => {
    const [state, text, fix = '', action = ''] = r;
    return { name, state, text, fix, action, who: r.who || '' };
  });
  const report = [
    `Claude Chat ${VERSION}，${new Date().toLocaleString('zh-TW', { hour12: false })}`,
    `Windows ${os.release()}，Node ${process.version}`.replace('Windows', process.platform === 'win32' ? 'Windows' : process.platform),
    '',
    ...items.map((x) => `[${LABEL[x.state]}] ${x.name}：${x.text}`),
    ...(logs.length ? ['', '最近的錯誤：', ...logs.slice(-15).map((x) => x.slice(0, 400))] : []),
  ].join('\n');
  return { items, core: engineInfo, report: hideHome(report) };
}

module.exports = { health, errors, network };
