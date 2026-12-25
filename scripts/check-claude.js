'use strict';
// 用真的 Claude 檢查核心能不能用：npm run check-claude
// 平常只查登入、模型、/ 指令和剩餘額度，不送訊息、不花額度。
// 加上 --chat（更新核心時）會再送一則很短的訊息，確認能對話，而且要跑指令時真的會先問過
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const claude = require('../runtime/claude');

const CHAT = process.argv.includes('--chat');
const need = (ok, why) => {
  if (!ok) throw new Error(why);
};
const within = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(what)), ms))]);

// 請它跑一個無害的指令，規則是「一定要問」，再拒絕它。問都沒問就代表危險操作會攔不住，不能換上
async function chat(cwd, model) {
  const seen = { hook: false, asked: false, text: false, done: false, model: false };
  const run = await claude.start({
    sessionId: crypto.randomUUID(),
    cwd,
    model,
    permissionMode: 'auto',
    temporary: true,
    onPreTool: (name, input) => {
      if (typeof input.command !== 'string') return null;
      seen.hook = true;
      return { ask: '測試' };
    },
    onApproval: async (name, input) => {
      if (typeof input.command === 'string') seen.asked = true;
      return { behavior: 'deny', message: '這是測試，不用執行。請直接回覆 OK' };
    },
  });
  try {
    run.send('這是連線測試。請用執行指令的工具執行一次：echo claude-chat-check 。被拒絕也沒關係，最後只回覆 OK。');
    await within(
      (async () => {
        for await (const e of run.events()) {
          if (e.type === 'Text') seen.text = true;
          if (e.type === 'ModelReported') seen.model = true;
          if (e.type === 'RunFailed') throw new Error(e.reason);
          if (e.type === 'RunCompleted') {
            seen.done = true;
            break;
          }
        }
      })(),
      120000,
      '等太久沒有回覆',
    );
  } finally {
    run.close();
  }
  need(seen.done && seen.text && seen.model, '沒有收到完整的回覆');
  return seen;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-check-'));
  let bad = 0;
  const check = async (name, fn, must = true) => {
    try {
      console.log(`正常　${name}：${await fn()}`);
    } catch (err) {
      if (must) bad++;
      console.log(`${must ? '失敗' : '注意'}　${name}：${err.message}`);
    }
  };
  let models = [];
  await check('登入', async () => {
    const h = await claude.health();
    need(h.ok && h.login, h.detail);
    return `核心 ${h.version}，${h.detail}`;
  });
  await check('模型和指令', async () => {
    const c = await claude.catalog(dir);
    models = c.models;
    need(models.length && c.commands.length, '清單不完整');
    return `${models.length} 個模型、${c.commands.length} 個指令`;
  });
  await check(
    '剩餘額度',
    async () => {
      const u = await claude.rateLimits(dir);
      need(u && (u.rate_limits_available === false || (u.rate_limits && (u.rate_limits.five_hour || u.rate_limits.seven_day))), '格式變了');
      return '讀得到';
    },
    !CHAT, // 看不到額度還是能用，不擋更新
  );
  if (CHAT && !bad)
    await check('對話和危險操作攔截', async () => {
      const model = models.some((m) => m.id === 'haiku') ? 'haiku' : undefined; // 最省的
      let seen = await chat(dir, model);
      if (!seen.hook) seen = await chat(dir, model); // 它沒有照做就再試一次
      need(seen.hook, '執行指令前沒有經過安全檢查');
      need(seen.asked, '危險操作沒有先問');
      return '會先問';
    });
  await new Promise((r) => setTimeout(r, 1500)); // 等背後的程序放開資料夾
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 暫存資料夾，留著也沒關係 */
  }
  process.exit(bad ? 1 : 0);
}
main();
