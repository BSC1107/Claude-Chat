'use strict';
// 測試用：在暫存資料夾開一個獨立的 Claude Chat（假的 Claude、假的對話紀錄），不碰正在用的那一個
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise((ok) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
async function until(fn, what, ms = 15000) {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) {
    try {
      v = await fn();
      if (v) return v;
    } catch {
      /* 還沒好 */
    }
    await wait(100);
  }
  throw new Error('等不到：' + what);
}
// window：連開視窗、關視窗的部分也要測（不會真的開，記在 window.log）
// root：用別的資料夾裡的程式（測試壞掉的版本用）
async function open(t, { window = false, root = path.join(__dirname, '..') } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-')),
    cfg = path.join(dir, 'claude'),
    port = await freePort(),
    url = `http://127.0.0.1:${port}`;
  const chat = (proj, title, msgs, minutes) => {
    const cwd = path.join(dir, proj),
      sid = crypto.randomUUID(),
      d = path.join(cfg, 'projects', proj);
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(d, { recursive: true });
    const at = Date.now() - minutes * 60000,
      L = msgs.map((x, i) => ({
        type: i % 2 ? 'assistant' : 'user',
        cwd,
        timestamp: new Date(at + i).toISOString(),
        message: { content: i % 2 ? [{ type: 'text', text: x }] : x },
      }));
    L.push({ type: 'ai-title', aiTitle: title });
    const f = path.join(d, sid + '.jsonl');
    fs.writeFileSync(f, L.map((x) => JSON.stringify(x)).join('\n') + '\n');
    fs.utimesSync(f, at / 1000, at / 1000);
    return sid;
  };
  const env = {
    ...process.env,
    CLAUDE_CONFIG_DIR: cfg,
    CHAT_PORT: String(port),
    CHAT_DATA: path.join(dir, 'data'),
    CHAT_STOP_MS: '1500',
    CHAT_LINK_DIR: dir, // 建立圖示時不要放到真的桌面
    TEMP: path.join(dir, 'tmp'), // 刪對話會清系統暫存區裡的東西，測試不能碰到真的
    TMP: path.join(dir, 'tmp'),
    TMPDIR: path.join(dir, 'tmp'),
    NODE_OPTIONS: ['fake-claude.js', ...(window ? ['fake-window.js'] : [])]
      .map((f) => `--require "${path.join(__dirname, f).replace(/\\/g, '/')}"`)
      .join(' '),
  };
  delete env.NODE_TEST_CONTEXT;
  fs.mkdirSync(env.TEMP);
  spawn(process.execPath, ['server.js', ...(window ? [] : ['--no-open'])], {
    cwd: root,
    env,
    stdio: 'ignore',
    windowsHide: true,
  });
  const state = async () => (await fetch(url + '/api/state')).json();
  const key = async () => /name="chat-key" content="([^"]+)"/.exec(await (await fetch(url)).text())[1]; // 重新啟動後會換
  const post = async (p, body) => {
    const r = await fetch(url + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url, 'X-Chat-Key': await key() },
      body: JSON.stringify(body || {}),
    });
    return { code: r.status, ...(await r.json()) };
  };
  await until(state, '程式啟動');
  const closing = []; // 先關瀏覽器，再關程式，最後才刪資料夾
  t.after(async () => {
    for (const f of closing) await f();
    await post('/api/quit', { force: true }).catch(() => {});
    for (let i = 0; i < 40; i++) {
      await wait(250);
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        await wait(300);
        if (!fs.existsSync(dir)) return; // 還沒關好的程式會再寫回來
      } catch {
        /* 還有程式沒放開，再等一下 */
      }
    }
  });
  return {
    closing,
    dir,
    cfg,
    url,
    chat,
    state,
    key,
    post,
    // 程式結束了沒：只看連接埠，不送請求（送了它會以為還有人在用）
    gone: () =>
      new Promise((ok) => {
        const c = net.connect(port, '127.0.0.1', () => {
          c.destroy();
          ok(false);
        });
        c.on('error', () => ok(true));
      }),
    proj: (p) => path.join(dir, p),
    one: async (sid) => (await state()).sessions.find((s) => s.sid === sid),
  };
}
// 測試中途被打斷、電腦太忙時會留下暫存資料夾：超過一天的順手清掉
for (const name of fs.readdirSync(os.tmpdir()).filter((x) => x.startsWith('cc-test-'))) {
  const old = path.join(os.tmpdir(), name);
  try {
    if (Date.now() - fs.statSync(old).mtimeMs > 86400000) fs.rmSync(old, { recursive: true, force: true });
  } catch {
    /* 別的測試正在清，或還有程式在用 */
  }
}
module.exports = { open, until, wait };
