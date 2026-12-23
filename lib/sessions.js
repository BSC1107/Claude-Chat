'use strict';
// 讀 Claude Code 自己的對話紀錄（~/.claude/projects/<專案>/<對話 id>.jsonl）。只讀，不修改。
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const readline = require('readline');

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const PROJECTS = path.join(CLAUDE_DIR, 'projects');
const RUNNING = path.join(CLAUDE_DIR, 'sessions');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEAD = 256 * 1024, TAIL = 64 * 1024;

const clip = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + '…' : s; };
// Claude Code 夾在訊息裡的系統標籤，不是使用者打的字
const TAGS = /<(local-command-caveat|command-name|command-message|command-args|local-command-stdout|local-command-stderr|system-reminder|system-note|role-briefing|task-notification|bash-input|bash-stdout|bash-stderr|ide_opened_file|ide_selection)>[\s\S]*?<\/\1>/g;
const strip = (t) => String(t || '').replace(TAGS, '').trim();
const baseName = (p) => String(p || '').split(/[\\/]/).pop();

function describe(name, i) {
  i = i || {};
  switch (name) {
    case 'Bash': case 'PowerShell': return '執行指令：' + clip(String(i.command || '').replace(/\s+/g, ' '), 120);
    case 'Read': return '閱讀 ' + baseName(i.file_path);
    case 'Edit': case 'Write': case 'MultiEdit': case 'NotebookEdit': return '修改 ' + baseName(i.file_path || i.notebook_path);
    case 'Grep': case 'Glob': return '搜尋 ' + clip(i.pattern, 80);
    case 'Agent': case 'Task': return '找助手幫忙：' + clip(i.description, 80);
    case 'WebSearch': return '上網查：' + clip(i.query, 80);
    case 'WebFetch': return '閱讀網頁 ' + clip(i.url, 80);
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return '更新待辦清單';
    case 'AskUserQuestion': return '有問題要問你';
    case 'ExitPlanMode': return '提出計畫，等你核准';
    case 'Skill': return '使用技能 ' + clip(i.skill, 40);
    default: return '使用 ' + String(name).replace(/^mcp__/, '').replace(/__/g, ' / ');
  }
}
// 工具步驟 → 畫面用的資料；改檔的附上前後內容，點開看得到改了什麼
function stepOf(name, i, ts) {
  i = i || {};
  const m = { r: 't', t: describe(name, i), ts };
  if (name === 'Edit') m.diff = { file: i.file_path, edits: [[clip(i.old_string, 4000), clip(i.new_string, 4000)]] };
  else if (name === 'MultiEdit' && Array.isArray(i.edits)) m.diff = { file: i.file_path, edits: i.edits.slice(0, 20).map((e) => [clip(e.old_string, 2000), clip(e.new_string, 2000)]) };
  else if (name === 'Write') m.diff = { file: i.file_path, edits: [['', clip(i.content, 6000)]] };
  else if ((name === 'Bash' || name === 'PowerShell') && String(i.command || '').length > 100) m.d = clip(i.command, 4000);
  return m;
}

// 一行紀錄 → 0～多則訊息：{ r: 'u' | 'a' | 't', t, ts }
function parseLine(line) {
  if (!/"type":"(user|assistant)"/.test(line)) return [];
  let o; try { o = JSON.parse(line); } catch { return []; }
  if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain || o.isMeta || o.isCompactSummary) return [];
  const c = o.message && o.message.content, ts = o.timestamp || '';
  if (o.type === 'user') {
    if (o.toolUseResult !== undefined) return [];
    const blocks = Array.isArray(c) ? c : [{ type: 'text', text: c }];
    if (blocks.some((b) => b && b.type === 'tool_result')) return [];
    const text = strip(blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n')), imgs = blocks.filter((b) => b && b.type === 'image').length;
    const t = [text, imgs ? `［附圖 ${imgs} 張］` : ''].filter(Boolean).join('\n');
    return t ? [{ r: 'u', t, ts }] : [];
  }
  const out = [];
  for (const b of Array.isArray(c) ? c : []) {
    if (b && b.type === 'text' && b.text && b.text.trim()) out.push({ r: 'a', t: b.text.trim(), ts });
    else if (b && b.type === 'tool_use') out.push(stepOf(b.name, b.input, ts));
  }
  return out;
}

// 讀整段對話；檔案沒變就用上次的結果
const full = new Map();
async function messages(file) {
  const st = await fsp.stat(file), hit = full.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.msgs;
  const msgs = [];
  for await (const line of readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity })) msgs.push(...parseLine(line));
  full.delete(file); full.set(file, { size: st.size, mtimeMs: st.mtimeMs, msgs });
  while (full.size > 8) full.delete(full.keys().next().value); // 只留最近看過的 8 段，省記憶體
  return msgs;
}

// 清單用的摘要：只讀檔頭和檔尾，對話再長也很快
async function summary(file, st) {
  const fh = await fsp.open(file, 'r');
  try {
    const read = async (pos, len) => { const b = Buffer.alloc(len), r = await fh.read(b, 0, len, pos); return b.subarray(0, r.bytesRead).toString('utf8'); };
    const head = await read(0, Math.min(HEAD, st.size)), tail = st.size > HEAD ? await read(Math.max(HEAD, st.size - TAIL), Math.min(TAIL, st.size - HEAD)) : '';
    const out = { cwd: '', first: '', custom: '', ai: '' };
    for (const line of (head + '\n' + tail).split('\n')) {
      if (!line) continue;
      if (!out.cwd) { const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(line); if (m) try { out.cwd = JSON.parse(m[1]); } catch { /* 讀到一半的行 */ } }
      if (/"type":"(custom-title|agent-name|ai-title)"/.test(line)) { try { const o = JSON.parse(line); if (o.type === 'ai-title') out.ai = o.aiTitle || out.ai; else out.custom = o.customTitle || o.agentName || o.title || out.custom; } catch { /* 同上 */ } }
      else if (!out.first && /"type":"user"/.test(line)) { const m = parseLine(line).find((x) => x.r === 'u'); if (m) out.first = clip(m.t.replace(/\s+/g, ' '), 80); }
    }
    return { cwd: out.cwd, title: clip(out.custom || out.ai || out.first, 80) };
  } finally { await fh.close(); }
}

const cache = new Map(); // file → { size, mtimeMs, item }
async function list() {
  const out = [], seen = new Set();
  let dirs = []; try { dirs = (await fsp.readdir(PROJECTS, { withFileTypes: true })).filter((d) => d.isDirectory()); } catch { return out; }
  for (const d of dirs) {
    let names = []; try { names = await fsp.readdir(path.join(PROJECTS, d.name)); } catch { continue; }
    for (const n of names) {
      const sid = n.slice(0, -6); if (!n.endsWith('.jsonl') || !UUID.test(sid)) continue;
      const file = path.join(PROJECTS, d.name, n);
      try {
        const st = await fsp.stat(file); seen.add(file);
        let c = cache.get(file);
        if (!c || c.size !== st.size || c.mtimeMs !== st.mtimeMs) { c = { size: st.size, mtimeMs: st.mtimeMs, item: await summary(file, st) }; cache.set(file, c); }
        if (c.item.title && c.item.cwd) out.push({ sid, file, cwd: c.item.cwd, title: c.item.title, ts: st.mtimeMs, size: st.size });
      } catch { /* 剛好被移走 */ }
    }
  }
  for (const f of cache.keys()) if (!seen.has(f)) cache.delete(f);
  return out.sort((a, b) => b.ts - a.ts);
}

// 正開在別的地方（終端機、其他工具）的對話：Claude Code 會在 ~/.claude/sessions/<pid>.json 登記。mine：在這裡執行的，不算
async function openElsewhere(mine) {
  const out = new Set();
  let names = []; try { names = await fsp.readdir(RUNNING); } catch { return out; }
  for (const n of names) {
    if (!/^\d+\.json$/.test(n)) continue;
    let j; try { j = JSON.parse(await fsp.readFile(path.join(RUNNING, n), 'utf8')); } catch { continue; }
    if (!j.sessionId || !j.pid || mine.has(j.sessionId)) continue;
    try { process.kill(j.pid, 0); } catch (err) { if (err.code !== 'EPERM') continue; } // 訊號 0 只檢查程序還在不在
    out.add(j.sessionId);
  }
  return out;
}

module.exports = { list, messages, parseLine, stepOf, describe, strip, clip, openElsewhere, UUID, CLAUDE_DIR };
