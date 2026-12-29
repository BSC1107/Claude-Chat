'use strict';
// Claude Code 的 Provider Adapter：整個專案只有這個檔案直接使用 Claude Agent SDK。
// server.js 透過 start() 拿到一個 run，送訊息、讀正規化事件、取消、換模型、換授權都經過它。
// SDK 用哪一個版本由 lib/core.js 決定（內附的，或使用者自己更新的）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const core = require('../lib/core');

const ID = 'claude-code';

// 能力表：其他 provider 不支援的能力要誠實標 false，server 依此決定能不能用
const CAPABILITIES = Object.freeze({
  streaming: true, // 文字邊產生邊送
  nativeResume: true, // 可用 session id 接續原本的對話
  interactiveApproval: true, // 動作前可以停下來等使用者批准（canUseTool）
  cancellation: true, // 可以叫停進行中的工作
  workspaceWrite: true,
  structuredOutput: true,
  usageReporting: true, // 每輪回報 token 用量；成本是估算值
  toolEvents: true,
  modelSelection: true,
  liveModelSwitch: true, // 工作中換模型
  livePermissionSwitch: true, // 工作中換授權模式
  customTools: true,
  rateLimits: true, // 方案剩餘額度（SDK 標為實驗性）
  preToolPolicy: true, // 工具執行前由平台決定擋不擋（PreToolUse hook），授權模式是 acceptEdits／auto 也有效
});
const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto']; // 刻意不含 bypassPermissions、dontAsk

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']; // 思考程度；模型不支援的，Claude Code 會自己降下來

// 換了核心之後，新開始的對話就用新的；已經在執行的不受影響
const loaded = new Map(); // 資料夾 → 載入中的 SDK
function loadSdk() {
  const { folder } = core.current();
  if (!loaded.has(folder)) {
    const entry = pathToFileURL(path.join(core.sdkIn(folder), 'sdk.mjs')).href;
    loaded.set(
      folder,
      import(entry).catch((err) => {
        loaded.delete(folder); // 下次再試，不要一直記著失敗
        throw err;
      }),
    );
  }
  return loaded.get(folder);
}

// 更新後的檢查：載得起來，這台電腦要用的執行檔也在（npm 下載它失敗時不會報錯）
async function ready() {
  await loadSdk();
  const sdk = core.sdkIn(core.current().folder);
  const { optionalDependencies = {} } = JSON.parse(fs.readFileSync(path.join(sdk, 'package.json'), 'utf8'));
  const name = `${core.NAME}-${process.platform}-${process.arch}`;
  if (process.platform === 'win32' && optionalDependencies[name] && !fs.existsSync(path.join(sdk, '..', '..', name)))
    throw new Error('Error: Claude 核心沒有下載完整，請檢查網路後再試');
}

// 可以一邊執行一邊塞新訊息進去的輸入佇列（SDK 的 streaming input）
function makeInbox() {
  const items = [];
  let wake = null;
  let closed = false;
  return {
    push(m) {
      items.push(m);
      if (wake) wake();
    },
    close() {
      closed = true;
      if (wake) wake();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (items.length) yield items.shift();
        if (closed) return;
        await new Promise((r) => {
          wake = r;
        });
        wake = null;
      }
    },
  };
}

// 看不懂的新格式：當作有動靜，記一筆，不能讓對話中斷
const odd = new Set();
function safely(m) {
  try {
    return normalize(m);
  } catch (err) {
    const kind = `${m && m.type}/${(m && m.subtype) || ''}`;
    if (!odd.has(kind)) console.error('看不懂 Claude 的訊息，略過：', kind, err.message);
    odd.add(kind);
    return [{ type: 'Activity' }];
  }
}
// SDK 訊息 → 正規化事件（純函式，tests/ 直接測它）
// 事件：Activity（有動靜）、Thinking、OutputDelta、ModelReported、Text、ToolStarted、ToolFinished、MessageDone、RunCompleted、RunFailed
// working: true 代表「這個訊息表示他正在工作」
function normalize(m) {
  if (!m || typeof m !== 'object') return [];
  if (m.parent_tool_use_id) return [{ type: 'Activity' }]; // 子代理的內部訊息：只算有動靜，不顯示
  if (m.type === 'stream_event') {
    const ev = m.event || {};
    if (ev.type === 'content_block_start' && ev.content_block && ev.content_block.type === 'thinking')
      return [{ type: 'Thinking', working: true }];
    if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta')
      return [{ type: 'OutputDelta', text: ev.delta.text, working: true }];
    return [{ type: 'Activity', working: true }];
  }
  if (m.type === 'assistant') {
    const out = [];
    if (m.message && m.message.model) out.push({ type: 'ModelReported', model: m.message.model, working: true });
    for (const b of (m.message && m.message.content) || []) {
      if (b.type === 'text' && b.text && b.text.trim()) out.push({ type: 'Text', text: b.text.trim(), working: true });
      else if (b.type === 'tool_use') out.push({ type: 'ToolStarted', id: b.id || '', name: b.name, input: b.input || {}, working: true });
    }
    const u = (m.message && m.message.usage) || {};
    out.push({
      type: 'MessageDone',
      working: true,
      context: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
    }); // context：這段對話目前有多長（token）
    return out;
  }
  if (m.type === 'user' && m.message && Array.isArray(m.message.content)) {
    // 工具執行結果
    const out = [];
    for (const b of m.message.content)
      if (b && b.type === 'tool_result') {
        const text =
          typeof b.content === 'string'
            ? b.content
            : Array.isArray(b.content)
              ? b.content
                  .filter((x) => x && x.type === 'text')
                  .map((x) => x.text)
                  .join('\n')
              : '';
        out.push({ type: 'ToolFinished', id: b.tool_use_id || '', isError: !!b.is_error, output: text.slice(0, 2000) });
      }
    return out.length ? out : [{ type: 'Activity' }];
  }
  // 還在背景跑的工作（每次都是完整清單）；ambient 是一直掛著的監看，不算在做事
  if (m.type === 'system' && m.subtype === 'background_tasks_changed')
    return [
      {
        type: 'Background',
        tasks: (m.tasks || [])
          .filter((t) => t && t.task_id && !t.ambient)
          .map((t) => ({ id: t.task_id, text: String(t.description || '') })),
      },
    ];
  if (m.type === 'system' && m.subtype === 'compact_boundary')
    return [{ type: 'Compacted', context: (m.compact_metadata && m.compact_metadata.post_tokens) || 0 }];
  if (m.type === 'result') {
    const ok = m.subtype === 'success' && !m.is_error;
    const u = m.usage || {};
    return [
      {
        type: ok ? 'RunCompleted' : 'RunFailed',
        ok,
        reason: ok ? '' : String((typeof m.result === 'string' && m.result) || m.subtype || 'error'),
        windows: Object.fromEntries(
          Object.entries(m.modelUsage || {})
            .filter(([, v]) => v && v.contextWindow)
            .map(([k, v]) => [k, v.contextWindow]),
        ), // 各模型的對話長度上限
        usage: {
          input: u.input_tokens || 0,
          output: u.output_tokens || 0,
          cacheWrite: u.cache_creation_input_tokens || 0,
          cacheRead: u.cache_read_input_tokens || 0,
        },
        costUsd: typeof m.total_cost_usd === 'number' ? m.total_cost_usd : null, // 估算值，不是帳單
      },
    ];
  }
  return [{ type: 'Activity' }];
}

// 自訂工具：[{ name, description, schema(zod shape), handler(args) → 文字 }] → SDK 的 MCP server
async function buildCustomTools(spec) {
  const sdk = await loadSdk();
  // handler 回傳文字；或 { text, image: { type: 'image/png', data: base64 } }，讓 AI 也看得到圖（例如截圖）
  const out = (t) =>
    t && typeof t === 'object' && t.image
      ? {
          content: [
            { type: 'text', text: String(t.text || '') },
            { type: 'image', data: t.image.data, mimeType: t.image.type },
          ],
        }
      : { content: [{ type: 'text', text: String(t) }] };
  const server = sdk.createSdkMcpServer({
    name: spec.server,
    version: '1.0.0',
    tools: spec.tools.map((t) => sdk.tool(t.name, t.description, t.schema, async (args) => out(await t.handler(args || {})))),
  });
  return { mcpServers: { [spec.server]: server }, allowedTools: spec.tools.map((t) => `mcp__${spec.server}__${t.name}`) };
}
// 平台的工具政策 → SDK 的 PreToolUse hook。onPreTool(name, input, { cwd, id }) 回傳 { deny: 理由 } 就擋下、{ ask: 理由 } 就一定請示（授權模式再寬也一樣）；檢查出錯時也請示，不默默放行
function preToolHook(onPreTool) {
  return async (input) => {
    let r = null;
    try {
      r = await onPreTool(input.tool_name, input.tool_input || {}, { cwd: input.cwd || '', id: input.tool_use_id || '' }); // cwd：這時真正的位置，Claude 用過 cd 就和一開始不同
    } catch {
      r = { ask: '安全檢查出錯，請自己確認' };
    }
    if (r && r.deny)
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: String(r.deny) } };
    if (r && r.ask)
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: String(r.ask) } };
    return {};
  };
}
const READONLY_TOOLS = ['Read', 'Grep', 'Glob', 'AskUserQuestion'];

/**
 * 開始（或接續）一段對話。
 * o: { sessionId, resume, cwd, permissionMode, model, effort, onApproval(name, input, opts) → Promise<決定>,
 *      extraDirs[], appendSystemPrompt, customTools: { server, tools[] }, toolPolicy: 'readonly' }
 * 回傳 run：send / events / cancel / setModel / setEffort / setPermissionMode / endInput / close
 */
async function start(o) {
  const sdk = await loadSdk();
  const inbox = makeInbox();
  const options = {
    cwd: o.cwd,
    permissionMode: PERMISSION_MODES.includes(o.permissionMode) ? o.permissionMode : 'default',
    includePartialMessages: true,
    stderr: () => {},
    canUseTool: (name, input, opts) => o.onApproval(name, input, opts || {}),
  };
  if (o.resume) options.resume = o.sessionId;
  else options.sessionId = o.sessionId;
  if (o.temporary)
    options.persistSession = false; // 只是檢查用的對話，不留紀錄
  else options.enableFileCheckpointing = true; // 改檔前先備份，才能復原
  if (o.model) options.model = o.model;
  if (EFFORTS.includes(o.effort)) options.effort = o.effort; // 沒給就用模型的預設
  if (o.extraDirs && o.extraDirs.length) options.additionalDirectories = [...o.extraDirs];
  if (o.appendSystemPrompt) options.systemPrompt = { type: 'preset', preset: 'claude_code', append: o.appendSystemPrompt };
  if (o.toolPolicy === 'readonly') options.tools = READONLY_TOOLS;
  if (o.customTools) Object.assign(options, await buildCustomTools(o.customTools));
  if (o.onPreTool)
    options.hooks = {
      PreToolUse: [{ ...(o.preToolMatcher ? { matcher: o.preToolMatcher } : {}), hooks: [preToolHook(o.onPreTool)] }], // 沒給 matcher 就是每個工具都檢查，以後新增的也不會漏
    };
  const q = sdk.query({ prompt: inbox, options });
  return {
    provider: ID,
    // id：這句話的編號，之後要復原到這句之前時用
    send(text, images, id) {
      const imgs = Array.isArray(images) ? images : [];
      const content = imgs.length
        ? [{ type: 'text', text }, ...imgs.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.type, data: im.data } }))]
        : text;
      inbox.push({
        type: 'user',
        ...(id ? { uuid: id } : {}),
        message: { role: 'user', content },
        parent_tool_use_id: null,
        session_id: o.sessionId,
        origin: { kind: 'human' },
      });
    },
    async *events() {
      for await (const m of q) for (const e of safely(m)) yield e;
    },
    cancel: () => q.interrupt(),
    stopTask: (id) => q.stopTask(id), // 停掉一項背景工作
    // 把檔案還原到某句話之前。dry：只看會動到哪些檔案。回傳 { ok, files, error, skipped }
    async rewind(id, dry) {
      const r = await q.rewindFiles(id, { dryRun: !!dry });
      return { ok: !!r.canRewind, files: r.filesChanged || [], error: r.error || '', skipped: r.skippedLinks || 0 };
    },
    setModel: (m) => q.setModel(m || undefined),
    setPermissionMode: (m) => q.setPermissionMode(m),
    setEffort: (e) => q.applyFlagSettings({ effortLevel: e || null }), // 下一則訊息起生效；空的是回到模型預設
    commands: () => q.supportedCommands(),
    endInput: () => inbox.close(), // 不再送新訊息：手上的做完就結束程序
    close() {
      try {
        q.close();
      } catch {
        /* 已經停了 */
      }
      inbox.close();
    },
  };
}

// 方案剩餘額度（SDK 實驗性介面；SDK 升級時要重測）。回傳 SDK 原始結果
async function rateLimits(cwd) {
  const sdk = await loadSdk();
  let wake;
  const idle = new Promise((r) => {
    wake = r;
  });
  const inbox = {
    [Symbol.asyncIterator]() {
      return { next: () => idle.then(() => ({ done: true, value: undefined })) };
    },
  };
  const q = sdk.query({ prompt: inbox, options: { cwd, tools: [], settingSources: [] } });
  (async () => {
    try {
      for await (const m of q) void m;
    } catch {
      /* 查完就關 */
    }
  })();
  try {
    const ask = async () => {
      const usage = await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
      return { ...usage, account: await q.accountInfo().catch(() => null) }; // 登入的是哪個帳號；查不到不影響額度
    };
    return await Promise.race([ask(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 30000))]);
  } finally {
    wake();
    try {
      q.close();
    } catch {
      /* 已關 */
    }
  }
}

// 這個帳號可以選的模型，和可以用的 / 指令（不送訊息、不花額度）。latest：true 是「最新版」別名，false 是指定的舊版本
async function catalog(cwd) {
  const sdk = await loadSdk();
  let wake;
  const idle = new Promise((r) => {
    wake = r;
  });
  const q = sdk.query({
    prompt: {
      [Symbol.asyncIterator]() {
        return { next: () => idle.then(() => ({ done: true, value: undefined })) };
      },
    },
    options: { cwd },
  });
  (async () => {
    try {
      for await (const m of q) void m;
    } catch {
      /* 查完就關 */
    }
  })();
  try {
    const [list, commands] = await Promise.race([
      Promise.all([q.supportedModels(), q.supportedCommands()]),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 30000)),
    ]);
    return {
      commands,
      models: list
        .filter((m) => m && m.value && m.value !== 'default')
        .map((m) => ({
          id: m.value,
          label: m.displayName || m.value,
          latest: !m.overflow,
          efforts: m.supportsEffort ? m.supportedEffortLevels || EFFORTS : [],
        })),
    };
  } finally {
    wake();
    try {
      q.close();
    } catch {
      /* 已關 */
    }
  }
}

// 健康檢查：SDK 裝了沒、版本、載不載得起來、這台電腦有沒有登入（看登入檔或環境變數，不送任何請求、不花用量）
async function health() {
  const out = { id: ID, name: 'Claude Code', ok: false, version: '', login: false, detail: '' };
  out.version = core.current().version;
  if (!out.version) {
    out.detail = '找不到 Claude 核心（請在專案資料夾執行 npm install）';
    return out;
  }
  try {
    await loadSdk();
  } catch (err) {
    out.detail = 'SDK 載入失敗：' + err.message;
    return out;
  }
  const home = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  out.login =
    !!(process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN) || fs.existsSync(path.join(home, '.credentials.json'));
  out.ok = true;
  out.detail = out.login
    ? '可以使用'
    : '沒找到登入資料（Windows／Linux 看 ~/.claude/.credentials.json；macOS 存在鑰匙圈，這裡看不到也可能正常）';
  return out;
}

module.exports = {
  ready,
  health,
  preToolHook,
  id: ID,
  capabilities: CAPABILITIES,
  permissionModes: PERMISSION_MODES,
  start,
  normalize,
  safely,
  rateLimits,
  catalog,
  makeInbox,
};
