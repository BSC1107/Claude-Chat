'use strict';
// 升級 Claude Agent SDK 後跑一次：npm run check-claude
// 用真的 Claude 查登入、模型、/ 指令和剩餘額度。不送訊息、不花額度
const fs = require('fs');
const os = require('os');
const path = require('path');
const claude = require('../runtime/claude');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-check-'));
  let bad = 0;
  const check = async (name, fn) => {
    try {
      console.log(`正常　${name}：${await fn()}`);
    } catch (err) {
      bad++;
      console.log(`失敗　${name}：${err.message}`);
    }
  };
  const need = (ok, why) => {
    if (!ok) throw new Error(why);
  };
  await check('登入', async () => {
    const h = await claude.health();
    need(h.ok, h.detail);
    return `SDK ${h.version}，${h.detail}`;
  });
  await check('模型和指令', async () => {
    const c = await claude.catalog(dir);
    need(c.models.some((m) => m.id === 'opus') && c.commands.length, '清單不完整');
    return `${c.models.length} 個模型、${c.commands.length} 個指令`;
  });
  await check('剩餘額度', async () => {
    const u = await claude.rateLimits(dir);
    need(u && (u.rate_limits_available === false || (u.rate_limits && (u.rate_limits.five_hour || u.rate_limits.seven_day))), '格式變了');
    return '讀得到';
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
