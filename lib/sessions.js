'use strict';
// 讀 Claude Code 自己的對話紀錄（~/.claude/projects/<專案>/<對話 id>.jsonl）。這裡只讀，不修改（搬家改路徑在 lib/move.js）。
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const readline = require('readline');

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const PROJECTS = path.join(CLAUDE_DIR, 'projects');
const RUNNING = path.join(CLAUDE_DIR, 'sessions');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEAD = 256 * 1024,
  TAIL = 64 * 1024;

const clip = (s, n) => {
  s = String(s == null ? '' : s);
  return s.length > n ? s.slice(0, n) + '…' : s;
};
// Claude Code 夾在訊息裡的系統標籤，不是使用者打的字
const TAGS =
  /<(local-command-caveat|command-name|command-message|command-args|local-command-stdout|local-command-stderr|system-reminder|system-note|role-briefing|task-notification|bash-input|bash-stdout|bash-stderr|ide_opened_file|ide_selection)>[\s\S]*?<\/\1>/g;
const strip = (t) =>
  String(t || '')
    .replace(TAGS, '')
    .trim();
const baseName = (p) =>
  String(p || '')
    .split(/[\\/]/)
    .pop();

function describe(name, i) {
  i = i || {};
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return '執行指令：' + clip(String(i.command || '').replace(/\s+/g, ' '), 120);
    case 'Monitor':
      return '在背景監看：' + clip(i.description || i.command, 120);
    case 'Read':
      return '閱讀 ' + baseName(i.file_path);
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit':
      return '修改 ' + baseName(i.file_path || i.notebook_path);
    case 'Grep':
    case 'Glob':
      return '搜尋 ' + clip(i.pattern, 80);
    case 'Agent':
    case 'Task':
      return '找助手幫忙：' + clip(i.description, 80);
    case 'WebSearch':
      return '上網查：' + clip(i.query, 80);
    case 'WebFetch':
      return '閱讀網頁 ' + clip(i.url, 80);
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return '更新待辦清單';
    case 'AskUserQuestion':
      return '有問題要問你';
    case 'ExitPlanMode':
      return '提出計畫，等你核准';
    case 'Skill':
      return '使用技能 ' + clip(i.skill, 40);
    default:
      return (
        '使用 ' +
        String(name)
          .replace(/^mcp__/, '')
          .replace(/__/g, ' / ')
      );
  }
}
// 工具步驟 → 畫面用的資料；改檔的附上前後內容，點開看得到改了什麼
function stepOf(name, i, ts) {
  i = i || {};
  const m = { r: 't', t: describe(name, i), ts };
  if (name === 'Edit') m.diff = { file: i.file_path, edits: [[clip(i.old_string, 4000), clip(i.new_string, 4000)]] };
  else if (name === 'MultiEdit' && Array.isArray(i.edits))
    m.diff = { file: i.file_path, edits: i.edits.slice(0, 20).map((e) => [clip(e.old_string, 2000), clip(e.new_string, 2000)]) };
  else if (name === 'Write') m.diff = { file: i.file_path, edits: [['', clip(i.content, 6000)]] };
  else if ((name === 'Bash' || name === 'PowerShell') && String(i.command || '').length > 100) m.d = clip(i.command, 4000);
  return m;
}

// 一行紀錄 → 0～多則訊息：{ r: 'u' | 'a' | 't', t, ts }
// meta（可不給）：順便記下對話長度 ctx 和用的模型
function parseLine(line, meta) {
  if (!/"type":\s*"(user|assistant)"|"compact_boundary"|"queued_command"/.test(line)) return [];
  try {
    return parse(line, meta);
  } catch {
    return []; // 以後的新格式看不懂：略過這一行，其他照樣看得到
  }
}
const resultText = (c) =>
  clip(typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x && x.type === 'text' && x.text) || '').join('\n') : '', 1500) ||
  '失敗';
function parse(line, meta) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return [];
  }
  if (o.type === 'system' && o.subtype === 'compact_boundary') {
    if (meta) meta.ctx = (o.compactMetadata && o.compactMetadata.postTokens) || 0;
    return [{ r: 'n', t: '對話已壓縮，前面的內容整理成摘要', ts: o.timestamp || '' }];
  }
  const q = o.type === 'attachment' && o.attachment;
  if (q && q.type === 'queued_command' && q.commandMode === 'prompt' && q.origin && q.origin.kind === 'human') {
    // 它在忙的時候你插進來說的話，存成另一種格式
    o = { ...o, type: 'user', uuid: q.source_uuid || o.uuid, message: { content: q.prompt } };
  }
  if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain || o.isMeta || o.isCompactSummary) return [];
  const c = o.message && o.message.content,
    ts = o.timestamp || '';
  if (o.type === 'user') {
    if (meta && meta.bad && Array.isArray(c))
      for (const b of c) if (b && b.type === 'tool_result' && b.is_error) meta.bad.set(b.tool_use_id, resultText(b.content));
    if (o.toolUseResult !== undefined) return [];
    const blocks = Array.isArray(c) ? c : [{ type: 'text', text: c }];
    if (blocks.some((b) => b && b.type === 'tool_result')) return [];
    const text = strip(
        blocks
          .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('\n'),
      ),
      imgs = blocks.filter((b) => b && b.type === 'image').length;
    const t = [text, imgs ? `［附圖 ${imgs} 張］` : ''].filter(Boolean).join('\n');
    return t ? [{ r: 'u', t, ts, ...(o.uuid ? { id: o.uuid } : {}), ...(imgs ? { pics: imgs } : {}) }] : [];
  }
  const u = o.message && o.message.usage;
  if (meta && u) {
    const n = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    if (n) {
      meta.ctx = n;
      meta.model = o.message.model || '';
    }
  }
  const out = [];
  for (const b of Array.isArray(c) ? c : [{ type: 'text', text: c }]) {
    if (b && b.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.push({ r: 'a', t: b.text.trim(), ts });
    else if (b && b.type === 'tool_use') out.push({ ...stepOf(b.name, b.input, ts), ...(b.id ? { id: b.id } : {}) });
  }
  return out;
}

// 你附上的圖：id 是那句話的編號，i 是第幾張。找不到是 null
async function picture(file, id, i) {
  for await (const line of readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
    if (!line.includes(id) || !line.includes('"image"')) continue;
    try {
      const o = JSON.parse(line);
      const q = o.attachment && o.attachment.source_uuid === id && o.attachment.prompt;
      const c = q || (o.type === 'user' && o.uuid === id && o.message.content);
      const im = Array.isArray(c) && c.filter((b) => b && b.type === 'image')[i];
      if (im && im.source && im.source.type === 'base64') return { type: im.source.media_type, data: im.source.data };
    } catch {
      /* 讀到一半的行 */
    }
  }
  return null;
}

// 讀整段對話；檔案沒變就用上次的結果
const full = new Map();
async function load(file) {
  const st = await fsp.stat(file),
    hit = full.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit;
  const msgs = [],
    meta = { ctx: 0, model: '', bad: new Map() }, // bad：失敗的步驟 → 原因
    saved = new Set(); // 有留改檔備份的那幾句話
  for await (const line of readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
    const m = /^\{"type":"file-history-snapshot","messageId":"([\w-]+)"/.exec(line);
    if (m) saved.add(m[1]);
    else msgs.push(...parseLine(line, meta));
  }
  for (const m of msgs) {
    if (m.r === 't' && meta.bad.has(m.id)) m.err = meta.bad.get(m.id);
    if (m.r === 'u' && saved.has(m.id)) m.back = true;
  }
  full.delete(file);
  full.set(file, { size: st.size, mtimeMs: st.mtimeMs, msgs, ctx: meta.ctx, model: meta.model });
  while (full.size > 8) full.delete(full.keys().next().value); // 只留最近看過的 8 段，省記憶體
  return full.get(file);
}

// 整段對話改過哪些檔案：[{ file, edits, at }]，照最後改的時間，新的在前。沒成功的不算
function changesOf(msgs) {
  const out = new Map();
  for (const m of msgs) {
    if (m.r !== 't' || !m.diff || !m.diff.file || m.err) continue;
    const k = path.resolve(m.diff.file).toLowerCase();
    const x = out.get(k) || { file: m.diff.file, edits: [], n: 0 };
    out.delete(k);
    out.set(k, { ...x, n: x.n + 1, at: m.ts, edits: [...x.edits, ...m.diff.edits].slice(-40) });
  }
  return [...out.values()].reverse();
}

// 這一行自己的專案資料夾。同一行裡面還可能夾著別的 cwd（例如 Git Bash 寫法的 /c/Users/…），不能拿錯
function cwdOf(line) {
  try {
    const { cwd } = JSON.parse(line);
    return typeof cwd === 'string' ? cwd : '';
  } catch {
    return ''; // 讀到一半的行
  }
}

const winPath = (p) =>
  process.platform === 'win32' ? p.replace(/^\/([a-z])(\/|$)/i, (m, d) => d.toUpperCase() + ':/').replace(/\//g, '\\') : p; // /c/x → C:\x

// 清單用的摘要：只讀檔頭和檔尾，對話再長也很快
async function summary(file, st) {
  const fh = await fsp.open(file, 'r');
  try {
    const read = async (pos, len) => {
      const b = Buffer.alloc(len),
        r = await fh.read(b, 0, len, pos);
      return b.subarray(0, r.bytesRead).toString('utf8');
    };
    const head = await read(0, Math.min(HEAD, st.size)),
      tail = st.size > HEAD ? await read(Math.max(HEAD, st.size - TAIL), Math.min(TAIL, st.size - HEAD)) : '';
    const out = { cwd: '', guess: '', first: '', custom: '', ai: '' };
    for (const line of (head + '\n' + tail).split('\n')) {
      if (!line) continue;
      if (!out.cwd && line.includes('"cwd"')) {
        out.cwd = cwdOf(line);
        const m = !out.guess && /"cwd":("(?:[^"\\]|\\.)*")/.exec(line); // 整行太長被切斷、解不開時才用
        if (m) out.guess = winPath(JSON.parse(m[1]));
      }
      if (/"type":"(custom-title|agent-name|ai-title)"/.test(line)) {
        try {
          const o = JSON.parse(line);
          if (o.type === 'ai-title') out.ai = o.aiTitle || out.ai;
          else out.custom = o.customTitle || o.agentName || o.title || out.custom;
        } catch {
          /* 同上 */
        }
      } else if (!out.first && /"type":"user"/.test(line)) {
        const m = parseLine(line).find((x) => x.r === 'u');
        if (m) out.first = clip(m.t.replace(/\s+/g, ' '), 80);
      }
    }
    return { cwd: out.cwd || out.guess, title: clip(out.custom || out.ai || out.first, 80) };
  } finally {
    await fh.close();
  }
}

// 搜尋用：每段對話裡你和 Claude 說過的話。讀過的留在記憶體，沒變的不用再讀；變長的只讀後面新增的
const said = new Map(); // file → { size, mtimeMs, at, mark, msgs, last }
const SAID_MAX = 40e6; // 全部最多留這麼多字，超過就先丟掉最久沒用的
const MARK = 64; // 接著讀之前，先核對前面這幾個位元組還一樣
const TALK = /"type":\s*"(?:user|assistant)"|"queued_command"/;
const talkIn = (buf) => {
  const raw = buf.toString('latin1'); // 位置和位元組一樣，先挑出要看的行，再解析那幾行
  const out = [];
  for (let from = 0; from < raw.length;) {
    const end = raw.indexOf('\n', from);
    const to = end < 0 ? raw.length : end;
    const line = raw.slice(from, to);
    if (TALK.test(line) && !line.includes(',"toolUseResult":'))
      // 工具結果不顯示，也不找
      for (const m of parseLine(buf.toString('utf8', from, to))) if (m.r === 'u' || m.r === 'a') out.push({ r: m.r, ts: m.ts, t: m.t });
    from = to + 1;
  }
  return out;
};
async function markAt(file, at) {
  const fh = await fsp.open(file, 'r');
  try {
    const b = Buffer.alloc(Math.min(MARK, at));
    await fh.read(b, 0, b.length, at - b.length);
    return b.toString('latin1');
  } finally {
    await fh.close();
  }
}
async function talkOf({ file, size, ts }) {
  const old = said.get(file);
  said.delete(file); // 重新放到最後面：最近用過的
  if (old && old.size === size && old.mtimeMs === ts) {
    said.set(file, old);
    return old.msgs.concat(old.last);
  }
  const more = !!old && size > old.size && old.at > 0 && (await markAt(file, old.at)) === old.mark;
  const msgs = more ? old.msgs : [];
  let at = more ? old.at : 0;
  let rest = Buffer.alloc(0);
  for await (const chunk of fs.createReadStream(file, { start: at, highWaterMark: 4 << 20 })) {
    const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    const end = buf.lastIndexOf(10) + 1;
    if (end) msgs.push(...talkIn(buf.subarray(0, end)));
    at += end;
    rest = buf.subarray(end);
  }
  const last = rest.length ? talkIn(rest) : []; // 還沒寫完的那一行，下次重讀
  said.set(file, { size, mtimeMs: ts, at, mark: await markAt(file, at), msgs, last, n: msgs.reduce((n, m) => n + m.t.length, 0) });
  let total = [...said.values()].reduce((n, x) => n + x.n, 0);
  for (const [f, x] of said) {
    if (total <= SAID_MAX) break;
    said.delete(f);
    total -= x.n;
  }
  return msgs.concat(last);
}
// 在所有對話的內容裡找字（不分大小寫）：每段回傳第一個符合的地方，新的在前
async function find(q, limit) {
  const need = q.toLowerCase();
  const out = [];
  if (!need.trim()) return out;
  for (const it of await list()) {
    let m;
    try {
      m = (await talkOf(it)).find((x) => x.t.toLowerCase().includes(need));
    } catch {
      continue; // 剛好被移走
    }
    if (!m) continue;
    const i = m.t.toLowerCase().indexOf(need);
    out.push({
      sid: it.sid,
      r: m.r,
      ts: m.ts,
      snip: (i > 24 ? '…' : '') + clip(m.t.slice(Math.max(0, i - 24)).replace(/\s+/g, ' '), 90),
    });
    if (out.length >= limit) break;
  }
  return out;
}
// 一次只找一個：打字時連續送來的，不會同時讀同一個檔案
let finding = Promise.resolve();
function search(q, limit = 40) {
  const now = finding.then(() => find(q, limit));
  finding = now.catch(() => {});
  return now;
}

const cache = new Map(); // file → { size, mtimeMs, item }
async function list() {
  const out = [],
    seen = new Set();
  let dirs = [];
  try {
    dirs = (await fsp.readdir(PROJECTS, { withFileTypes: true })).filter((d) => d.isDirectory());
  } catch {
    return out;
  }
  for (const d of dirs) {
    let names = [];
    try {
      names = await fsp.readdir(path.join(PROJECTS, d.name));
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      names = [...cache.keys()].filter((f) => path.dirname(f) === path.join(PROJECTS, d.name)).map((f) => path.basename(f)); // 暫時讀不到
    }
    for (const n of names) {
      const sid = n.slice(0, -6);
      if (!n.endsWith('.jsonl') || !UUID.test(sid)) continue;
      const file = path.join(PROJECTS, d.name, n);
      try {
        const st = await fsp.stat(file);
        seen.add(file);
        let c = cache.get(file);
        if (!c || c.size !== st.size || c.mtimeMs !== st.mtimeMs) {
          c = { size: st.size, mtimeMs: st.mtimeMs, item: await summary(file, st) };
          cache.set(file, c);
        }
        if (c.item.title && c.item.cwd) out.push({ sid, file, cwd: c.item.cwd, title: c.item.title, ts: st.mtimeMs, size: st.size });
      } catch (err) {
        // 剛好被移走的不列；還在、只是暫時被別的程式鎖住的，先用上次的，不能從清單上消失
        const c = err.code !== 'ENOENT' && cache.get(file);
        if (!c) continue;
        seen.add(file);
        if (c.item.title && c.item.cwd) out.push({ sid, file, cwd: c.item.cwd, title: c.item.title, ts: c.mtimeMs, size: c.size });
      }
    }
  }
  for (const f of cache.keys()) if (!seen.has(f)) forget(f);
  return out.sort((a, b) => b.ts - a.ts);
}

// 正開在別的地方（終端機、其他工具）的對話：Claude Code 會在 ~/.claude/sessions/<pid>.json 登記。mine：在這裡執行的，不算
async function openElsewhere(mine) {
  const out = new Set();
  let names = [];
  try {
    names = await fsp.readdir(RUNNING);
  } catch {
    return out;
  }
  for (const n of names) {
    if (!/^\d+\.json$/.test(n)) continue;
    let j;
    try {
      j = JSON.parse(await fsp.readFile(path.join(RUNNING, n), 'utf8'));
    } catch {
      continue;
    }
    if (!j.sessionId || !j.pid || mine.has(j.sessionId)) continue;
    try {
      process.kill(j.pid, 0);
    } catch (err) {
      if (err.code !== 'EPERM') continue;
    } // 訊號 0 只檢查程序還在不在
    out.add(j.sessionId);
  }
  return out;
}

// 整段對話 → Markdown（匯出用）；工具步驟只留一行說明
function toMarkdown(title, cwd, msgs) {
  const when = (ts) => (ts && !isNaN(new Date(ts)) ? '　' + new Date(ts).toLocaleString('zh-TW', { hour12: false }) : ''),
    out = [`# ${title}`, '', `專案資料夾：\`${cwd}\``];
  let who = '';
  for (const m of msgs) {
    if (m.r === 't') {
      out.push(...(who === 't' ? [] : ['']), `- ${m.t}`);
      who = 't';
      continue;
    }
    if (m.r === 'u' || m.r === 'a') {
      if (m.r === 'u' || who === 'u' || who === '') out.push('', `## ${m.r === 'u' ? '你' : 'Claude'}${when(m.ts)}`);
      out.push('', m.t);
      who = m.r;
    } else {
      out.push('', `*${m.t}*`);
      who = m.r;
    }
  }
  return out.join('\n') + '\n';
}

const forget = (file) => {
  cache.delete(file);
  full.delete(file);
  said.delete(file);
}; // 改過內容但時間沒變：下次要重讀

module.exports = {
  picture,
  changesOf,
  forget,
  toMarkdown,
  PROJECTS,
  list,
  load,
  search,
  parseLine,
  stepOf,
  describe,
  strip,
  clip,
  openElsewhere,
  UUID,
  CLAUDE_DIR,
};
