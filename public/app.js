'use strict';
const $ = (id) => document.getElementById(id);
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) { if (v == null || v === false) continue; if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v); }
  for (const kid of kids.flat(3)) if (kid != null && kid !== false && kid !== '') el.append(kid);
  return el;
}
let state = null, sel = localStorage.getItem('sel') || '', chat = null, limitN = 150, toastT;
const drafts = new Map(), unread = new Set(), openSteps = new Set();
const draft = (k = sel) => { if (!drafts.has(k)) drafts.set(k, { text: '', imgs: [], files: [] }); return drafts.get(k); };
const cur = () => state && state.sessions.find((s) => s.sid === sel);
const fresh = { cwd: localStorage.getItem('cwd') || '', mode: localStorage.getItem('mode') || 'default', model: '' }; // 新對話的設定
const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;
const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
function toast(t) { $('toast').textContent = t; $('toast').classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('show'), 4200); }
function ago(ts) { const m = Math.floor((Date.now() - ts) / 60000); return m < 1 ? '剛剛' : m < 60 ? m + ' 分鐘前' : m < 1440 ? Math.floor(m / 60) + ' 小時前' : m < 43200 ? Math.floor(m / 1440) + ' 天前' : new Date(ts).toLocaleDateString('zh-TW'); }
function confirmBox(text, okText) {
  return new Promise((res) => { let v = false; const d = h('dialog', {}, h('p', {}, text), h('div', { class: 'row' }, h('button', { onclick: () => d.close() }, '取消'), h('button', { class: 'primary', onclick: () => { v = true; d.close(); } }, okText))); d.addEventListener('close', () => { d.remove(); res(v); }); document.body.append(d); d.showModal(); });
}

// ---------- 長文字貼上自動縮小 ----------
// 超過 10 行或 700 字就收成「［貼上文字 #1：120 行・3400 字］」；送出時（post）換回全文。點兩下展開、Backspace 整段刪除
const PASTE = { store: new Map(), n: 0, re: /［貼上文字 #(\d+)：[^］]*］/g };
const pasteFull = (v) => (typeof v === 'string' && PASTE.store.size ? v.replace(PASTE.re, (m, id) => (PASTE.store.has(+id) ? PASTE.store.get(+id) : m)) : v);
function pasteAt(ta, pos, before) { for (const m of ta.value.matchAll(PASTE.re)) { const e = m.index + m[0].length; if (PASTE.store.has(+m[1]) && (before ? e === pos : m.index <= pos && pos <= e)) return { s: m.index, e, id: +m[1] }; } return null; }
$('ta').addEventListener('paste', (e) => {
  const cd = e.clipboardData; if (!cd) return;
  if (cd.files.length) { e.preventDefault(); return addFiles(cd.files); }
  const text = cd.getData('text/plain').replace(/\r\n?/g, '\n').trimEnd(), lines = text.split('\n').length;
  if (lines <= 10 && text.length <= 700) return;
  e.preventDefault(); const id = ++PASTE.n; PASTE.store.set(id, text);
  document.execCommand('insertText', false, `［貼上文字 #${id}：${lines} 行・${text.length} 字］`); // 這樣才能按 Ctrl+Z 復原
  if (!PASTE.told) { PASTE.told = true; toast('文字較長，已縮成一小段，送出時會是全文。點兩下可以展開'); }
});
$('ta').addEventListener('dblclick', (e) => { const ta = e.target, r = pasteAt(ta, ta.selectionStart); if (r) { ta.setSelectionRange(r.s, r.e); document.execCommand('insertText', false, PASTE.store.get(r.id)); } });

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body, (k, v) => pasteFull(v)) }).catch(() => { throw new Error('連不上 Claude Chat，請重新執行 start.cmd'); });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || '操作失敗'), j); return j;
}
const act = async (fn) => { try { await fn(); } catch (e) { toast(e.message); } };

// ---------- Markdown（先跳脫 HTML，再轉成少數安全標籤） ----------
const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function inline(x) {
  const keep = []; const hold = (s) => { keep.push(s); return `\u0000${keep.length - 1}\u0000`; };
  return esc(x.replace(/\u0000/g, '')).replace(/`([^`]+)`/g, (m, c) => hold('<code>' + c + '</code>'))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, t, u) => hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`)).replace(/https?:\/\/[^\s<>()，。、；：）」\u0000]+/g, (u) => hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`))
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>').replace(/~~([^~]+)~~/g, '<s>$1</s>').replace(/\u0000(\d+)\u0000/g, (m, i) => keep[i]);
}
function mdHtml(src) {
  const L = String(src || '').split('\n'), out = []; let i = 0; const LI = /^\s*([-*•]|\d+[.)])\s+/;
  while (i < L.length) {
    const l = L[i]; let m;
    if ((m = /^\s*(`{3,})/.exec(l))) { const end = new RegExp('^\\s*' + m[1]), b = []; i++; while (i < L.length && !end.test(L[i])) b.push(L[i++]); i++; out.push('<div class="pre"><pre>' + esc(b.join('\n')) + '</pre><button type="button">複製</button></div>'); continue; }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(L[i + 1] || '')) {
      const cells = (x, t) => '<tr>' + x.trim().replace(/^\||\|$/g, '').split('|').map((c) => `<${t}>${inline(c.trim())}</${t}>`).join('') + '</tr>'; let t = cells(l, 'th'); i += 2;
      while (i < L.length && /^\s*\|.*\|\s*$/.test(L[i])) t += cells(L[i++], 'td'); out.push('<div class="tw"><table>' + t + '</table></div>'); continue;
    }
    if ((m = /^\s*(#{1,6})\s+(.*)$/.exec(l))) { out.push(`<div class="h h${m[1].length}">${inline(m[2])}</div>`); i++; continue; }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (LI.test(l)) { const n = /^\s*(\d+)/.exec(l); let t = ''; while (i < L.length && LI.test(L[i])) { t += `<li${/^\s{2,}/.test(L[i]) ? ' class="sub"' : ''}>${inline(L[i].replace(LI, ''))}</li>`; i++; } out.push(n ? `<ol start="${n[1]}">${t}</ol>` : `<ul>${t}</ul>`); continue; }
    if (/^\s*>/.test(l)) out.push('<blockquote>' + inline(l.replace(/^\s*>\s?/, '')) + '</blockquote>'); else out.push(l.trim() ? '<p>' + inline(l) + '</p>' : '<div class="gap"></div>');
    i++;
  }
  return out.join('');
}
document.addEventListener('click', (e) => { const b = e.target.closest('.pre button'); if (b) navigator.clipboard.writeText(b.previousSibling.textContent).then(() => { b.textContent = '已複製'; setTimeout(() => { b.textContent = '複製'; }, 1500); }, () => toast('複製失敗')); });
function md(t, cls) { const d = h('div', { class: cls }); d.innerHTML = mdHtml(t); return d; }
function shots(t) { // 回覆裡寫到的圖檔路徑直接顯示；不能看的就不顯示
  const ps = [...new Set(t.match(/[A-Za-z]:[\\/][^\s<>"'`|*?]+?\.(?:png|jpe?g|gif|webp)(?![\w.])/gi) || [])].slice(0, 12); if (!ps.length) return null;
  return h('div', { class: 'shots' }, ps.map((p) => { const im = h('img', { src: '/api/img?f=' + encodeURIComponent(p), alt: p, title: p, onclick: () => zoom(im.src), onerror: () => im.remove() }); return im; }));
}
function zoom(src) { const d = h('dialog', { class: 'zoom', onclick: () => d.close() }, h('img', { src, alt: '' })); d.addEventListener('close', () => d.remove()); document.body.append(d); d.showModal(); }

// ---------- 訊息 ----------
const diffBox = (d) => h('pre', { class: 'diff' }, h('div', {}, d.file), d.edits.map(([a, b]) => [a ? a.split('\n').map((x) => h('div', { class: 'd' }, '- ' + x)) : null, b.split('\n').map((x) => h('div', { class: 'i' }, '+ ' + x))]));
function stepsNode(list, key) {
  const last = list[list.length - 1], bad = list.filter((x) => x.err).length;
  const el = h('details', { class: 'steps', open: openSteps.has(key) }, h('summary', {}, `做了 ${list.length} 步・${last.t}` + (bad ? `（${bad} 步失敗）` : '')),
    h('div', {}, list.map((m) => m.diff || m.d || m.err ? h('details', {}, h('summary', { class: m.err ? 'err' : '' }, m.t), m.diff ? diffBox(m.diff) : m.d ? h('pre', {}, m.d) : null, m.err ? h('pre', { class: 'err' }, m.err) : null) : h('div', {}, m.t))));
  el.addEventListener('toggle', () => { el.open ? openSteps.add(key) : openSteps.delete(key); }); return el;
}
function msgNode(m) {
  if (m.r === 's') return h('div', { class: 'msg s' }, m.t);
  if (m.r === 'a') { const d = md(m.t, 'msg a md'), g = shots(m.t); if (g) d.append(g); return d; }
  const n = m.t.split('\n').length; if (n <= 10 && m.t.length <= 700) return h('div', { class: 'msg u' }, m.t);
  return h('div', { class: 'msg u' }, h('details', {}, h('summary', {}, clip(m.t.replace(/\s+/g, ' '), 120), h('span', {}, `（共 ${n} 行，點一下展開）`)), m.t));
}
function blocks() { // 連續的工具步驟收成一行
  const out = [];
  for (const m of chat.msgs) {
    const p = out[out.length - 1];
    if (m.r === 't') { if (p && p.steps) { p.steps.push(m); p.key = `${p.id}|${p.steps.length}|${p.steps.filter((x) => x.err).length}`; } else { const id = 't' + m.ts + m.t; out.push({ id, steps: [m], key: `${id}|1|${m.err ? 1 : 0}` }); } }
    else out.push({ m, key: m.r + m.ts + m.t.length });
  }
  return out;
}
let atEnd = true; const log = $('log');
log.addEventListener('scroll', () => { atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40; }, { passive: true });
const toEnd = () => { if (atEnd) log.scrollTop = log.scrollHeight; };
new ResizeObserver(toEnd).observe($('msgs')); new ResizeObserver(toEnd).observe(log);
function drawMsgs() {
  const box = $('msgs');
  if (!sel) { if (!box.querySelector('.start')) box.replaceChildren(startNode()); $('partial').replaceChildren(); return; }
  if (!chat) return box.replaceChildren(h('div', { class: 'empty' }, '讀取中…'));
  const want = blocks(); if (chat.total > chat.msgs.length) want.unshift({ key: 'more' + chat.total, more: 1 });
  const have = [...box.children]; let i = 0; while (i < want.length && i < have.length && have[i]._k === want[i].key) i++; // 前面沒變的不重畫，選取的文字和展開狀態才會留著
  have.slice(i).forEach((x) => x.remove());
  for (const b of want.slice(i)) { const el = b.more ? h('button', { class: 'more', onclick: () => { limitN += 300; atEnd = false; fetchChat(); } }, `顯示更早的（還有 ${chat.total - chat.msgs.length} 則）`) : b.steps ? stepsNode(b.steps, b.id) : msgNode(b.m); el._k = b.key; box.append(el); }
  drawPartial(); toEnd();
}
let pT = 0; function drawPartial() { if (pT) return; pT = requestAnimationFrame(() => { pT = 0; $('partial').innerHTML = chat && chat.partial ? mdHtml(chat.partial) : ''; toEnd(); }); }
let fetchN = 0;
async function fetchChat() {
  const sid = sel, n = ++fetchN; if (!sid) return;
  try { const r = await fetch(`/api/messages?n=${limitN}&sid=${encodeURIComponent(sid)}`), j = await r.json(); if (sel !== sid || n !== fetchN) return; if (!r.ok) { select(''); return; } chat = j; drawMsgs(); } catch { /* 斷線時等重新連上再抓 */ }
}

// ---------- 新對話 ----------
function startNode() {
  const box = h('div', { class: 'start' }, h('h2', {}, '開始新對話'), h('p', {}, '選一個專案資料夾，然後在下面輸入。'));
  const own = h('input', { type: 'text', placeholder: '或貼上資料夾的完整路徑，例如 D:\\Projects\\MyApp', oninput: () => { fresh.cwd = own.value.trim() || pick.value; } });
  const pick = h('select', { 'aria-label': '專案資料夾', onchange: () => { fresh.cwd = pick.value; own.value = ''; } }, state.folders.map((f) => h('option', { value: f, selected: f === fresh.cwd }, `${base(f)}　${f}`)));
  if (!state.folders.includes(fresh.cwd)) fresh.cwd = state.folders[0] || '';
  if (state.folders.length) box.append(pick); box.append(own); return box;
}

// ---------- 等你批准 ----------
function card(d) {
  const go = (body) => act(async () => { await post('/api/decide', { id: d.id, ...body }); load(); });
  if (d.kind === 'question') {
    const f = h('form', { class: 'card', onsubmit: (e) => {
      e.preventDefault(); const answers = {};
      for (const [i, q] of d.questions.entries()) { const v = [...f.querySelectorAll(`[name=q${i}]:checked`)].map((x) => x.value), o = f.querySelector(`[name=o${i}]`).value.trim(); if (o) v.push(o); if (!v.length) return toast('還有問題沒有回答'); answers[q.question] = v.join(', '); }
      go({ action: 'answer', answers });
    } }, d.questions.map((q, i) => h('div', { class: 'qa' }, h('b', {}, q.question), (q.options || []).map((o) => h('label', {}, h('input', { type: q.multiSelect ? 'checkbox' : 'radio', name: 'q' + i, value: o.label }), h('span', {}, o.label, o.description ? h('small', {}, '　' + o.description) : null))),
      h('input', { type: 'text', name: 'o' + i, placeholder: '其他（自己寫）', autocomplete: 'off', oninput: (e) => { if (!q.multiSelect && e.target.value.trim()) f.querySelectorAll(`[name=q${i}]:checked`).forEach((x) => { x.checked = false; }); } }))),
    h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, '回覆'), h('button', { type: 'button', onclick: () => go({ action: 'deny' }) }, '不回答，讓它自行判斷')));
    return f;
  }
  const why = h('input', { type: 'text', placeholder: '拒絕的理由或改做什麼（可不填）', autocomplete: 'off' }), plan = d.tool === 'ExitPlanMode';
  return h('div', { class: 'card' + (d.risk ? ' risk' : '') }, d.risk ? h('div', { class: 'rk' }, '高風險：' + d.risk) : null, h('b', {}, plan ? '計畫寫好了，要照這樣做嗎？' : '想要' + d.summary),
    plan ? md(d.detail, 'plan md') : d.diff ? diffBox(d.diff) : h('pre', {}, d.detail),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => go({ action: 'allow' }) }, '批准'), d.canAlways ? h('button', { onclick: () => go({ action: 'always' }) }, '批准，以後同類不用問') : null, h('button', { class: 'danger', onclick: () => go({ action: 'deny', message: why.value }) }, '拒絕'), why));
}

// ---------- 畫面 ----------
function drawSide() {
  const q = $('q').value.trim().toLowerCase(), f = $('folder').value, el = $('folder'), sig = state.folders.join('|');
  if (el._s !== sig) { el._s = sig; el.replaceChildren(h('option', { value: '' }, '所有專案'), ...state.folders.map((p) => h('option', { value: p, title: p }, base(p)))); el.value = state.folders.includes(f) ? f : ''; }
  const hit = state.sessions.filter((s) => (!el.value || s.cwd === el.value) && (!q || (s.title + ' ' + s.cwd).toLowerCase().includes(q))), rows = hit.slice(0, 200);
  const s2 = JSON.stringify([sel, hit.length, rows.map((s) => [s.sid, s.title, s.status, ago(s.ts), s.elsewhere, unread.has(s.sid)])]);
  if ($('list')._s !== s2) { $('list')._s = s2; $('list').replaceChildren(...rows.map((s) => h('button', { class: 'it' + (s.sid === sel ? ' on' : ''), title: s.title + '\n' + s.cwd, onclick: () => select(s.sid) }, h('i', { class: 'dot ' + (unread.has(s.sid) && s.status !== 'working' && s.status !== 'waiting' ? 'new' : s.status) }), h('b', {}, s.title), h('small', {}, `${base(s.cwd)}・${s.status === 'waiting' ? '等你批准' : s.status === 'working' ? '執行中' : s.elsewhere ? '開在終端機' : ago(s.ts)}`))), hit.length > rows.length ? h('div', { class: 'more' }, `還有 ${hit.length - rows.length} 段，用搜尋找`) : ''); }
  $('limits').replaceChildren(...state.limits.map((x) => h('span', { class: x.left < 15 ? 'low' : '', title: x.resets ? '重置：' + new Date(x.resets).toLocaleString('zh-TW', { hour12: false }) : '' }, x.label + ' 剩 ', h('b', {}, x.left + '%'))));
}
const busy = (s) => !!(s && (s.status === 'working' || s.status === 'waiting'));
function drawHead() {
  const s = cur(), p = s || fresh, sig = JSON.stringify([sel, s && [s.title, s.cwd, s.mode, s.model, s.modelUsed, s.elsewhere, s.gone], fresh.mode, fresh.model, state.models]);
  if ($('head')._s === sig) return; $('head')._s = sig;
  const set = (k, v) => { if (!s) { fresh[k] = v; if (k === 'mode') localStorage.setItem('mode', v); return drawHead(); } act(async () => { await post('/api/pref', { sid: s.sid, [k]: v }); }).then(load); };
  const opt = (x, v) => h('option', { value: x.id, selected: x.id === v }, x.label);
  const opts = (list, v) => { const old = list.filter((x) => x.latest === false); return [...list.filter((x) => x.latest !== false).map((x) => opt(x, v)), v && !list.some((x) => x.id === v) ? opt({ id: v, label: v }, v) : null, old.length ? h('optgroup', { label: '指定版本' }, old.map((x) => opt(x, v))) : null]; };
  const pick = (label, list, v, k) => h('select', { 'aria-label': label, title: label, onchange: (e) => set(k, e.target.value) }, opts(list, v));
  $('head').replaceChildren(h('div', { class: 'ti' }, h('b', {}, s ? s.title : '新對話'), s ? h('small', { title: s.cwd }, s.cwd + (s.modelUsed ? '・' + s.modelUsed : '') + (s.gone ? '・資料夾已不在，只能看紀錄' : s.elsewhere ? '・正開在終端機' : '')) : ''), pick('授權', state.modes, p.mode, 'mode'), pick('模型', state.models, p.model, 'model'));
}
function drawFoot() {
  const s = cur(), ta = $('ta'), d = draft(), b = busy(s), empty = !ta.value.trim() && !d.imgs.length && !d.files.length, stop = b && empty;
  ta.disabled = !!(s && s.gone); ta.placeholder = s && s.gone ? '資料夾已不在，只能看紀錄' : b ? '補充說明…（不用等它做完）' : '輸入訊息…';
  $('send').classList.toggle('stop', stop); $('send').textContent = stop ? '■' : '↑'; $('send').title = stop ? '叫停（Esc）' : '送出（Enter）'; $('send').disabled = empty && !stop;
}
function drawPend() {
  const mine = state.decisions.filter((d) => d.sid === sel), sig = mine.map((d) => d.id).join(), s = cur();
  if ($('pend')._s !== sig + sel) { $('pend')._s = sig + sel; $('pend').replaceChildren(...mine.map(card)); if (mine.length) atEnd = true; }
  const td = (s && busy(s) && s.todos) || [], mark = { completed: '✔ ', in_progress: '▶ ' };
  $('prog').replaceChildren(...(s && s.status === 'working' ? [h('div', {}, (s.activity || '執行中') + '…'.repeat(/…$/.test(s.activity) ? 0 : 1))] : []), ...(td.length ? [h('ul', {}, td.map((t) => h('li', { class: t.s }, (mark[t.s] || '○ ') + t.t)))] : [])); toEnd();
}
function draw() { if (!state) return; drawSide(); drawHead(); drawFoot(); drawPend(); if (!sel) drawMsgs(); const n = state.decisions.length + unread.size; document.title = (n ? `(${n}) ` : '') + 'Claude Chat'; }
function chips() {
  const d = draft(), rm = (l, i) => h('button', { class: 'ghost', title: '移除', 'aria-label': '移除', onclick: () => { l.splice(i, 1); chips(); } }, '✕');
  $('chips').replaceChildren(...d.imgs.map((x, i) => h('div', { class: 'chip' }, h('img', { src: `data:${x.type};base64,${x.data}`, alt: '附圖' }), rm(d.imgs, i))), ...d.files.map((x, i) => h('div', { class: 'chip', title: x.name }, h('span', {}, x.name), rm(d.files, i)))); drawFoot();
}
function grow() { const ta = $('ta'); ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; }
function select(sid) {
  draft().text = $('ta').value; sel = sid; localStorage.setItem('sel', sid); unread.delete(sid); chat = null; limitN = 150; atEnd = true; $('msgs').replaceChildren(); $('partial').replaceChildren();
  $('ta').value = draft().text; grow(); chips(); draw(); drawMsgs(); fetchChat(); $('ta').focus();
}
async function addFiles(list) {
  const d = draft();
  for (const f of list) {
    const img = /^image\/(png|jpeg|gif|webp)$/.test(f.type);
    if (img ? d.imgs.length >= 4 : d.files.length >= 5) { toast(img ? '一次最多附 4 張圖' : '一次最多附 5 個檔案'); continue; }
    if (f.size > (img ? 4.5e6 : 10485760)) { toast(`${f.name} 太大（圖片上限 4.5 MB、檔案上限 10 MB）`); continue; }
    try { const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = no; r.readAsDataURL(f); }); (img ? d.imgs : d.files).push(img ? { type: f.type, data } : { name: f.name, data }); } catch { toast(`讀不到 ${f.name}（資料夾不能附加）`); }
  }
  chips();
}
const stop = () => act(() => post('/api/stop', { sid: sel }));
let sending = false;
async function submit(force) {
  const ta = $('ta'), from = sel, d = draft(), s = cur(), text = ta.value.trim(); if (sending || (s && s.gone) || (!text && !d.imgs.length && !d.files.length)) return;
  if (!from && !fresh.cwd) return toast('請先選一個專案資料夾');
  sending = true; const body = { text, images: d.imgs, files: d.files, force }; if (from) body.sid = from; else Object.assign(body, { cwd: fresh.cwd, mode: fresh.mode, model: fresh.model });
  ta.value = ''; grow(); atEnd = true; drafts.set(from, { text: '', imgs: [], files: [] }); chips();
  try { const r = await post('/api/send', body); if (!from) { localStorage.setItem('cwd', fresh.cwd); await load(); if (sel === '') select(r.sid); } else load(); }
  catch (e) {
    const back = { text, imgs: d.imgs, files: d.files }; drafts.set(from, back); if (sel === from) { ta.value = text; grow(); chips(); } // 沒送成功：內容放回輸入框
    if (e.elsewhere) { sending = false; if (await confirmBox('這段對話看起來還開在終端機裡。兩邊同時用，紀錄會互相打架。請先在終端機輸入 /exit 關掉。', '已經關了，繼續送出') && sel === from) submit(true); return; }
    toast(e.message);
  } finally { sending = false; }
}
$('ta').addEventListener('input', () => { grow(); drawFoot(); });
$('ta').addEventListener('keydown', (e) => {
  const ta = e.target, s = cur(); if (e.isComposing) return;
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  else if (e.key === 'Escape' && busy(s)) { e.preventDefault(); stop(); }
  else if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); const m = $('head').querySelector('select'), n = (m.selectedIndex + 1) % m.options.length; m.selectedIndex = n; m.dispatchEvent(new Event('change')); }
  else if (e.key === 'Backspace' && ta.selectionStart === ta.selectionEnd) { const r = pasteAt(ta, ta.selectionStart, true); if (r) ta.setSelectionRange(r.s, r.e); }
});
$('send').onclick = () => ($('send').classList.contains('stop') ? stop() : submit());
$('attach').onclick = () => { const i = h('input', { type: 'file', multiple: true, onchange: () => addFiles(i.files) }); i.click(); };
$('main').addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); $('main').classList.add('drop'); } });
$('main').addEventListener('dragleave', (e) => { if (!$('main').contains(e.relatedTarget)) $('main').classList.remove('drop'); });
$('main').addEventListener('drop', (e) => { $('main').classList.remove('drop'); if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });
$('new').onclick = () => { const s = cur(); if (s && !s.gone) fresh.cwd = s.cwd; select(''); };
$('q').oninput = $('folder').onchange = () => drawSide();
const light = (on) => { document.documentElement.classList.toggle('light', on); localStorage.setItem('light', on ? '1' : ''); };
light(localStorage.getItem('light') === null ? matchMedia('(prefers-color-scheme: light)').matches : !!localStorage.getItem('light')); $('theme').onclick = () => light(!document.documentElement.classList.contains('light'));
$('quit').onclick = async () => { const n = state ? state.sessions.filter(busy).length : 0; if (!(await confirmBox(n ? `還有 ${n} 段對話在執行，結束會中斷它們。` : '要結束 Claude Chat 嗎？之後再執行 start.cmd 就能打開。', '結束程式'))) return; act(async () => { await post('/api/quit', { force: true }); es.close(); document.body.replaceChildren(h('div', { class: 'empty' }, '已結束，可以關掉這個視窗。')); }); };

// ---------- 即時更新 ----------
let loading = null, again = false;
function load() { if (loading) { again = true; return loading; } loading = (async () => { try { do { again = false; const r = await fetch('/api/state'); if (r.ok) state = await r.json(); } while (again); if (sel && !cur()) { sel = ''; chat = null; } draw(); } catch { /* 斷線：等重新連上 */ } finally { loading = null; } })(); return loading; }
const es = new EventSource('/api/events');
es.onopen = () => { load().then(() => { fetchChat(); if (!sel) drawMsgs(); }); };
es.onerror = () => { if (es.readyState !== 1) toast('連線中斷，正在重新連線…'); };
es.onmessage = (ev) => {
  const e = JSON.parse(ev.data);
  if (e.t === 'state') load();
  else if (e.t === 'delta') { if (e.sid === sel && chat) { chat.partial += e.text; drawPartial(); } }
  else if (e.t === 'msg') { if (e.sid === sel) fetchChat(); }
  else if (e.t === 'note' && (e.sid !== sel || document.hidden)) { unread.add(e.sid); const s = state && state.sessions.find((x) => x.sid === e.sid); if (e.sid !== sel) toast(`${s ? clip(s.title, 20) : '對話'}：${e.text}`); draw(); }
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) { unread.delete(sel); load(); } });
setInterval(() => { if (!document.hidden) load(); }, 15000); // 終端機那邊的新對話
