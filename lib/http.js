'use strict';
// HTTP 的共用部分：回應、讀內容、來源檢查、畫面檔、圖片
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const S = require('./sessions');
const { isDir, canRead } = require('./folders');
const { PORT, PUBLIC, UPLOADS } = require('./env');

const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ORIGINS = new Set([...HOSTS].map((h) => 'http://' + h));
const MAX_BODY = 60e6;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const IMG = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const SAFE = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
// 畫面檔在啟動時就讀進來：檔案更新了、程式還沒重新啟動時，才不會變成新畫面配舊程式
const PAGES = new Map(fs.readdirSync(PUBLIC).map((f) => ['/' + f, fs.readFileSync(path.join(PUBLIC, f))]));

// 每次啟動換一把鑰匙，只寫在畫面裡：會改東西的請求都要帶著，免得這台電腦上別的程式隨手就能代替使用者按批准。
// 擋不住特地先來讀畫面的程式（同一個使用者的程式什麼都讀得到），那種由 lib/policy.js 在執行前先問
const KEY = crypto.randomBytes(24).toString('base64url');
PAGES.set(
  '/index.html',
  Buffer.from(String(PAGES.get('/index.html')).replace('</head>', `<meta name="chat-key" content="${KEY}">\n</head>`)),
);
const isKey = (k) => k === KEY;

const oops = (code, message) => Object.assign(new Error(message), { code });

function send(res, code, body, type) {
  const raw = Buffer.isBuffer(body) || typeof body === 'string';
  res.writeHead(code, { ...SAFE, 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(raw ? body : JSON.stringify(body));
}
function sendPage(res, pathname) {
  const name = pathname === '/' ? '/index.html' : pathname;
  const type = TYPES[path.extname(name)];
  if (!type || !PAGES.has(name)) return send(res, 404, { error: 'not found' });
  return send(res, 200, PAGES.get(name), type);
}
function readBody(req) {
  return new Promise((ok, no) => {
    let size = 0;
    const parts = [];
    req.on('data', (c) => {
      size += c.length;
      if (size <= MAX_BODY) return parts.push(c);
      no(oops(413, '內容太大'));
      req.destroy();
    });
    req.on('end', () => {
      try {
        ok(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}') || {});
      } catch {
        no(oops(400, '格式不對'));
      }
    });
    req.on('error', no);
  });
}
// 只收自己畫面的請求：擋其他網站（含這台電腦上別的服務）偷偷呼叫，連清單和圖片都不能拿
function allowed(req, pathname) {
  if (!HOSTS.has(req.headers.host || '')) return false;
  const site = req.headers['sec-fetch-site'];
  if (pathname.startsWith('/api/') && site && site !== 'same-origin' && site !== 'none') return false;
  if (req.method === 'GET') return true;
  if (pathname !== '/api/bye' && !isKey(req.headers['x-chat-key'])) return false; // 關視窗時送的帶不了標頭，鑰匙放在內容裡
  return req.method === 'POST' && ORIGINS.has(req.headers.origin || '') && /^application\/json/.test(req.headers['content-type'] || '');
}

// 回覆裡提到的圖片：只給看附檔資料夾和對話專案資料夾裡的
const under = (root, file) => {
  const rel = path.relative(root, file);
  return !!rel && !/^\.\.([\\/]|$)/.test(rel) && !path.isAbsolute(rel); // 名稱以 .. 開頭的資料夾也算在裡面
};
// 一個一個問，連不到的網路資料夾不會讓整個程式停住；看起來就在裡面的先問，通常第一個就是
async function insideAny(roots, file) {
  const list = [...new Set(roots)].sort((a, b) => under(b, file) - under(a, file));
  for (const r of list) {
    if (!(await isDir(r)) || !canRead(r)) continue;
    const real = await fsp.realpath(r).catch(() => '');
    if (real && under(real, file)) return true;
  }
  return false;
}
async function sendImage(res, file, folders) {
  if (!IMG[path.extname(file).toLowerCase()] || !path.isAbsolute(file)) return send(res, 404, { error: '不是圖片' });
  if (!(await isDir(path.dirname(file))) || !canRead(file)) return send(res, 404, { error: '找不到' });
  let real;
  try {
    real = await fsp.realpath(file);
  } catch {
    return send(res, 404, { error: '找不到' });
  }
  const home = os.homedir().toLowerCase();
  const roots = [UPLOADS, ...(await S.list()).map((x) => x.cwd), ...folders].filter(
    (r) => path.dirname(r) !== r && path.resolve(r).toLowerCase() !== home,
  ); // 磁碟根目錄、家目錄不算
  const type = IMG[path.extname(real).toLowerCase()]; // 看真正的檔案，捷徑指到別種檔案不給看
  if (!type || !(await insideAny(roots, real))) return send(res, 403, { error: '不在專案資料夾裡' });
  return send(res, 200, await fsp.readFile(real), type);
}

module.exports = { IMG, SAFE, oops, send, sendPage, readBody, allowed, isKey, sendImage };
