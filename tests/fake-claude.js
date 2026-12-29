'use strict';
// 測試用的假 Claude：用 NODE_OPTIONS=--require 先載入，蓋掉 runtime/claude.js。不連網、不花額度。
// 訊息裡有「慢」：一直執行到收到「好了」；「卡住」：叫停也沒反應；「改檔」：把這句話寫進 cart.js（有「還原會失敗」的，復原時會失敗）；「出錯」：丟出沒人接的錯誤；「當掉」：做到一半程序不見；「怪事」：夾一則看不懂的內容；「過期」：登入過期；「背景」：先回覆、背景繼續做，收到「做好了」才結束；「批准」：要跑一般指令；「危險」：要跑高風險指令；其他：直接回覆
const fs = require('fs');
const path = require('path');
const backups = new Map(); // 訊息編號 → [檔案, 改之前的內容]
const file = path.join(__dirname, '..', 'runtime', 'claude.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function start(o) {
  let stuck = false;
  const q = [];
  let wake = () => {},
    closed = false;
  const push = (...e) => {
    q.push(...e);
    wake();
  };
  const say = (t) =>
      push(
        { type: 'OutputDelta', text: t, working: true },
        { type: 'Text', text: t, working: true },
        { type: 'MessageDone', context: 84000, working: true },
      ),
    end = () => push({ type: 'RunCompleted', ok: true });
  const run = async (text, id) => {
    await wait(30);
    if (text.includes('出錯')) {
      setTimeout(() => {
        throw new Error('測試用的錯誤一');
      });
      Promise.reject(new Error('測試用的錯誤二'));
    }
    if (text.includes('當掉')) {
      push({ type: 'ToolStarted', id: 't0', name: 'Read', input: { file_path: 'D:/x/a.js' }, working: true });
      closed = true;
      return wake();
    }
    if (text.includes('改檔')) {
      const f = path.join(o.cwd, 'cart.js');
      const was = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
      backups.set(id, [f, was, text.includes('還原會失敗')]);
      fs.writeFileSync(f, text);
      push({
        type: 'ToolStarted',
        id: 'e' + id,
        name: 'Edit',
        input: { file_path: f, old_string: was || '', new_string: text },
        working: true,
      });
    }
    if (text.includes('怪事')) push({ type: 'ToolStarted', id: 't0', name: 'TodoWrite', input: { todos: [null] }, working: true });
    if (text.includes('過期')) return push({ type: 'RunFailed', ok: false, reason: 'API Error: 401 Please run /login' });
    stuck = text.includes('卡住');
    if (text.includes('慢') || stuck)
      return push(
        { type: 'ToolStarted', id: 't1', name: 'Read', input: { file_path: 'D:/x/cart.js' }, working: true },
        { type: 'MessageDone', context: 84000, working: true },
      );
    if (text.includes('背景')) {
      push({ type: 'Background', tasks: [{ id: 'b1', text: '產生報表' }] });
      say('先回你');
      return end();
    }
    if (text.includes('做好了')) push({ type: 'Background', tasks: [] });
    const command = text.includes('危險') ? 'git push origin main' : text.includes('批准') ? 'npm test' : '';
    if (command) {
      push({ type: 'ToolStarted', id: 't2', name: 'Bash', input: { command }, working: true });
      const r = await o.onApproval('Bash', { command }, { suggestions: [{ type: 'addRules' }] });
      say(r.behavior === 'allow' ? '已批准' : '被拒絕：' + r.message);
      return end();
    }
    say('收到：' + text);
    end();
  };
  return {
    send: (t, images, id) => {
      run(t, id);
    },
    rewind: async (id, dry) => {
      if (!backups.has(id)) return { ok: false, files: [], error: 'No file checkpoint' };
      const [f, was, bad] = backups.get(id);
      if (bad && !dry) return { ok: false, files: [], error: '測試用的失敗' };
      if (!dry) was === null ? fs.rmSync(f, { force: true }) : fs.writeFileSync(f, was);
      return { ok: true, files: [f], error: '', skipped: 0 };
    },
    async *events() {
      while (!closed) {
        while (q.length) yield q.shift();
        if (!closed)
          await new Promise((r) => {
            wake = r;
          });
      }
    },
    cancel: async () => {
      if (stuck) return new Promise(() => {});
      push({ type: 'RunFailed', ok: false, reason: 'stop' });
    },
    stopTask: async () => push({ type: 'Background', tasks: [] }),
    setModel: async () => {},
    setPermissionMode: async () => {},
    setEffort: async () => {},
    commands: async () => [],
    endInput() {
      closed = true;
      wake();
    },
    close() {
      closed = true;
      wake();
    },
  };
}
require('../lib/pull').site.cmd = 'no-such-tool'; // 不查這台電腦真的 GitHub 帳號
const exports_ = {
  start,
  health: async () => ({ ok: true, version: '0.0.1', login: true, detail: '可以使用' }),
  rateLimits: async () => ({
    account: { email: 'bear@example.com' },
    rate_limits: {
      five_hour: { utilization: 38, resets_at: new Date(Date.now() + 7.2e6).toISOString() },
      seven_day: { utilization: 69, resets_at: new Date(Date.now() + 3e8).toISOString() },
    },
  }),
  catalog: async () => ({
    commands: [{ name: 'context', description: 'x' }],
    models: [
      { id: 'opus', label: 'Opus', latest: true, efforts: ['low', 'high'] },
      { id: 'haiku', label: 'Haiku', latest: true, efforts: [] },
    ],
  }),
};
require.cache[file] = { id: file, filename: file, loaded: true, exports: exports_, children: [], paths: [] };
