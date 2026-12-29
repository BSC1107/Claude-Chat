'use strict';
// 程式的開和關：開視窗、關視窗就結束、重新啟動、更新、等對話做完再換
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const vm = require('vm');
const { spawn } = require('child_process');
const files = require('./files');
const folders = require('./folders');
const updater = require('./update');
const core = require('./core');
const A = require('./agents');
const { info } = require('./info');
const { clients, emit } = require('./events');
const { ROOT, DATA, HOST, PORT, NO_OPEN, RESTARTED } = require('./env');

const life = {
  seen: Date.now(), // 上次收到請求
  opened: RESTARTED, // 有開過畫面才會因為關視窗而結束。重新啟動後視窗沒連回來，也會自己結束
  bye: 0, // 頁面說再見的時間
  sure: 0, // 關視窗前已經問過、確定要關的時間
  updating: false, // 正在換新的程式：不收新訊息
  pulling: null, // 正在抓最新
  signing: false, // 正在登入 GitHub
  later: '', // 等對話都做完再 'restart' 或 'update'
};

function openWindow(hash = '') {
  const e = process.env;
  const url = `http://${HOST}:${PORT}/${hash}`;
  const browsers = [
    [e['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'],
    [e.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'],
    [e.ProgramFiles, 'Google/Chrome/Application/chrome.exe'],
    [e.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'],
  ];
  const exe = browsers
    .filter(([root]) => root)
    .map(([root, p]) => path.join(root, p))
    .find((p) => fs.existsSync(p));
  if (exe) run(exe, [`--app=${url}`, '--window-size=1200,860']);
  else if (process.platform === 'win32') run('cmd.exe', ['/c', 'start', '', url]);
  else run(process.platform === 'darwin' ? 'open' : 'xdg-open', [url]);
}
// 開一個不相干的程式；開不了也沒關係，使用者可以自己開
function run(cmd, args) {
  try {
    const p = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    p.on('error', () => {});
    p.unref();
  } catch {
    /* 同上 */
  }
}
function quit() {
  A.closeAll();
  // 還在等網路資料夾回答時，正常結束要等到它回答完，連接埠會一直佔著：直接結束
  setTimeout(() => (folders.waiting() ? process.kill(process.pid, 'SIGKILL') : process.exit(0)), 200);
}
const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer().on('error', no);
    s.listen(0, HOST, () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
const get = (port, pathname) =>
  new Promise((ok, no) => {
    const req = http.get({ host: HOST, port, path: pathname, timeout: 20000 }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => (res.statusCode === 200 ? ok(text) : no(new Error('HTTP ' + res.statusCode))));
      res.on('error', no);
    });
    req.on('timeout', () => req.destroy(new Error('沒有回應')));
    req.on('error', no);
  });
// 畫面用到的檔案都要拿得到，程式沒有寫壞。接成一整份再檢查，不同檔案用了同樣的名字也看得出來
async function checkPage(port, page) {
  const names = [...page.matchAll(/<(?:script src|link [^>]*href)="([^":]+)"/g)].map((m) => m[1]);
  let all = '';
  for (const name of names) {
    const text = await get(port, '/' + name);
    if (!name.endsWith('.js')) continue;
    new vm.Script(text, { filename: name });
    all += text + '\n;\n';
  }
  if (!page.includes('Claude Chat') || !all) throw new Error('畫面的內容不對');
  new vm.Script(all, { filename: 'public' });
}
// 先用另一個連接埠試跑硬碟上的程式：畫面和清單都拿得到才算打得開。舊的這時還在，打不開也不影響使用
const TRIAL_MS = 30000;
async function trial(kind = 'restart') {
  const port = await freePort();
  const p = spawn(process.execPath, [path.join(ROOT, 'server.js'), '--no-open'], {
    cwd: ROOT,
    env: { ...process.env, CHAT_PORT: String(port), CHAT_NO_OPEN: '1', CHAT_TRIAL: kind },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let said = '';
  let over = false;
  p.stderr.setEncoding('utf8').on('data', (c) => (said = (said + c).slice(0, 4000)));
  const closed = new Promise((ok) => {
    p.on('error', (err) => ok((said += err.message)));
    p.on('close', ok);
  }).then(() => (over = true));
  let why = '等太久沒有回應';
  try {
    for (const end = Date.now() + TRIAL_MS; Date.now() < end && !over; await new Promise((r) => setTimeout(r, 150))) {
      let page;
      try {
        page = await get(port, '/');
      } catch {
        continue; // 還沒起來
      }
      try {
        await checkPage(port, page);
        if (Array.isArray(JSON.parse(await get(port, '/api/state')).sessions)) return;
        why = '清單的內容不對';
      } catch (err) {
        why = `${err.name}: ${err.message}`;
      }
      break; // 已經起來了，再試也一樣
    }
  } finally {
    if (!over) p.kill();
    await Promise.race([closed, new Promise((r) => setTimeout(r, 3000))]); // 放開檔案了才能還原
  }
  console.error('試跑沒有過：', said || why);
  const line = said.split('\n').find((x) => /\w*Error\b.*:/.test(x)) || why;
  throw new Error(`新的程式打不開（${line.trim().slice(0, 200)}）`);
}
// 叫起新的一個（它會等連接埠），成功了才能關掉自己
function respawn() {
  const args = [...process.argv.slice(2).filter((x) => x !== '--no-open' && x !== '--restarted'), '--restarted'];
  const env = { ...process.env, ...(NO_OPEN ? { CHAT_NO_OPEN: '1' } : {}) };
  return new Promise((ok, no) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'server.js'), ...args], {
      cwd: ROOT,
      env,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    p.on('error', no);
    p.on('spawn', () => {
      p.unref();
      ok();
    });
  });
}
// 換成新的程式：重新啟動，或先更新再重新啟動。試跑過了才換，沒過就留在原本的。成功後呼叫的人要接著 quit()
async function renew(kind) {
  life.updating = true;
  try {
    if (kind === 'update') {
      for (const sid of [...A.agents.keys()]) await A.closeIdle(sid);
      await updater.apply({
        root: ROOT,
        work: path.join(DATA, 'update'),
        zipUrl: info.update.url,
        version: info.update.version,
        check: () => trial('update'),
      });
    } else await trial();
    await respawn();
  } catch (err) {
    life.updating = false;
    throw err;
  }
}

// ---------- 等對話都做完再換 ----------
const CALM_MS = 3000; // 全部停下來滿 3 秒才算：補充的訊息會接著做，中間會停一下
let calm = 0;
function setLater(kind) {
  life.later = kind === 'restart' || kind === 'update' ? kind : '';
  calm = 0;
  emit({ t: 'state' });
}
async function checkLater() {
  if (!life.later || life.updating) return;
  if (A.activeCount() || life.pulling || life.signing || core.busy()) {
    calm = 0;
    return;
  }
  calm = calm || Date.now();
  if (Date.now() - calm < CALM_MS) return;
  const kind = life.later;
  setLater('');
  if (kind === 'update' && !info.update) return;
  try {
    await renew(kind);
    quit();
  } catch (err) {
    console.error(err);
    emit({ t: 'say', text: (kind === 'update' ? '沒有更新成功：' : '沒有重新啟動成功：') + err.message });
    emit({ t: 'state' });
  }
}

// ---------- 視窗都關掉就結束程式 ----------
// 頁面有說再見就等 1.5 秒（重新整理會馬上連回來），沒說（斷線、當掉）等 10 秒。
// 還有對話在執行：畫面在關掉之前就會先問。沒問到的（例如視窗當掉），這裡跳出視窗補問一次，按否就把視窗開回來。問不了（不是 Windows）就等它們做完
let asking = false;
let cantAsk = false;
async function checkClosed() {
  if (!life.opened || asking || life.updating || clients.size) return;
  if (Date.now() - life.seen < (life.bye > life.seen - 3000 ? 1500 : 10000)) return;
  const n = A.activeCount();
  if (n && !(life.sure > life.seen - 3000)) {
    if (cantAsk) return;
    asking = true;
    const yes = await files.confirmBox(`還有 ${n} 段對話在執行，關閉會中斷它們。\n確定要關閉嗎？`).catch(() => null);
    asking = false;
    if (yes === null) {
      cantAsk = true;
      return;
    }
    if (!yes) {
      life.seen = Date.now();
      life.bye = 0;
      if (!clients.size && !NO_OPEN) openWindow();
      return;
    }
  }
  life.opened = false;
  quit();
}
function watch() {
  setInterval(checkLater, 500).unref();
  setInterval(checkClosed, 500).unref();
}

module.exports = { life, openWindow, run, quit, renew, setLater, watch };
