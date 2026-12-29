'use strict';
// Claude Chat：Claude Code 的對話視窗。只在這台電腦上開（127.0.0.1），用的是你自己登入的 Claude Code 帳號。
// 這裡只管啟動和分派請求；功能在 lib/routes.js，執行對話在 lib/agents.js，和 Claude 溝通在 runtime/claude.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA, UPLOADS, HOST, PORT, NO_OPEN, RESTARTED, TRIAL } = require('./lib/env');
const { fail, started } = require('./lib/log').install(DATA, NO_OPEN || TRIAL); // 要最先，後面的錯誤才記得到
const { send, sendPage, readBody, allowed, oops } = require('./lib/http');
const { GET, POST, WHILE_UPDATING } = require('./lib/routes');
const { life, openWindow, watch } = require('./lib/life');
const uploads = require('./lib/uploads');
const purge = require('./lib/purge');
const core = require('./lib/core');
const claude = require('./runtime/claude');

// 啟動當下的程式內容：再點一次 start.cmd 時，用來分辨正在跑的是不是舊版
const BUILD = (() => {
  const hash = crypto.createHash('sha1');
  for (const dir of ['.', 'lib', 'runtime', 'public']) {
    const names = fs.readdirSync(path.join(__dirname, dir)).filter((x) => /^(package-lock\.json|.*\.(js|css|html|svg))$/.test(x));
    for (const name of names.sort())
      hash.update(`${dir}/${name}\n` + fs.readFileSync(path.join(__dirname, dir, name), 'utf8').replace(/\r/g, ''));
  }
  return hash.digest('hex').slice(0, 12);
})();

async function handle(req, res) {
  life.seen = Date.now();
  const url = new URL(req.url, 'http://x');
  const pathname = url.pathname;
  if (!allowed(req, pathname)) return send(res, 403, { error: '程式更新或重新啟動過了，請按 F5 重新整理這個視窗' });
  const routes = req.method === 'GET' ? GET : POST;
  if (!Object.hasOwn(routes, pathname)) return req.method === 'GET' ? sendPage(res, pathname) : send(res, 404, { error: 'not found' });

  const body = req.method === 'POST' ? await readBody(req) : {};
  if (req.method === 'POST' && life.updating && !WHILE_UPDATING.has(pathname)) throw oops(409, '正在更新或重新啟動，請等一下再送');
  const out = await routes[pathname]({ req, res, url, body, sid: String(body.sid || ''), build: BUILD });
  if (out !== undefined && !res.headersSent) send(res, 200, out);
}
const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    const known = err.code >= 400 && err.code < 600;
    if (!known || err.code >= 500) console.error(`${req.method} ${req.url.split('?')[0]}：`, err);
    if (!res.headersSent) send(res, known ? err.code : 500, { ...err.more, error: err.message });
    else res.end();
  });
});

// ---------- 啟動 ----------
// 問正在跑的那一個（只連自己這台電腦）
function askRunning(method, pathname, key = '') {
  return new Promise((ok, no) => {
    const headers = { Origin: `http://${HOST}:${PORT}`, 'Content-Type': 'application/json', 'X-Chat-Key': key };
    const req = http.request({ host: HOST, port: PORT, path: pathname, method, timeout: 10000, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        try {
          ok({ code: res.statusCode, body: pathname === '/' ? text : JSON.parse(text) });
        } catch (err) {
          no(err);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', no);
    req.end(method === 'POST' ? '{}' : undefined);
  });
}
// 已經有一個在跑：一樣的版本只開視窗；舊版而且沒有對話在執行就請它關掉、換這一個；有對話在執行就不打斷
let gone = 0;
async function takeOver() {
  let hash = '';
  try {
    const { body } = await askRunning('GET', '/api/state');
    if (!body || !Array.isArray(body.sessions) || !Array.isArray(body.modes)) throw new Error('不是 Claude Chat');
    if (body.build !== BUILD) {
      const page = (await askRunning('GET', '/')).body;
      const [, key] = /<meta name="chat-key" content="([\w-]+)">/.exec(page) || []; // 1.9.0 以前沒有，也不用
      if ((await askRunning('POST', '/api/quit', key)).code === 200) return true;
      hash = '#update';
    }
  } catch (err) {
    if (/ECONNREFUSED|ECONNRESET/.test(err.code) && !gone++) return true; // 剛好關掉：再試一次
    return fail(
      err.message === 'timeout'
        ? new Error('Claude Chat 已經開著，但是沒有回應。請重新開機，再點一次 start.cmd')
        : new Error(`連接埠 ${PORT} 被別的程式用掉了。請關掉那個程式或重新開機，再點一次 start.cmd`),
    );
  }
  if (!NO_OPEN) openWindow(hash);
  setTimeout(() => process.exit(0), 500);
  return false;
}
let retry = RESTARTED ? 1 : 0; // 舊的關掉後，等它放開連接埠
server.on('error', async (err) => {
  if (err.code !== 'EADDRINUSE' || retry > 40 || TRIAL) return fail(err);
  if (retry || (await takeOver())) {
    retry++;
    setTimeout(() => server.listen(PORT, HOST), 250);
  }
});
server.on('listening', () => {
  started();
  console.log(`Claude Chat：http://${HOST}:${PORT}/`);
  if (TRIAL) return void setTimeout(() => process.exit(0), 60000); // 叫起試跑的那個會來關；它不在了就自己結束
  watch();
  uploads.clean(UPLOADS);
  core.clean();
  purge.finish().catch((err) => console.error('上次沒刪完的：', err.message));
  if (!NO_OPEN && !RESTARTED) openWindow();
});
const listen = () => server.listen(PORT, HOST);
// 更新後的試跑：Claude 核心也要載得起來。只是重新啟動就不檢查，核心壞了也要能進來修（健康檢查 → 更新核心）
if (TRIAL === 'update' && claude.ready) claude.ready().then(listen, fail);
else listen();
