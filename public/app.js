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
// input 有給：可以輸入文字，回傳輸入的字（取消是 false）
function confirmBox(text, okText, input) {
  return new Promise((res) => { let v = false; const inp = input === undefined ? null : h('input', { type: 'text', value: input, 'aria-label': text }), yes = () => { v = inp ? inp.value : true; d.close(); }; const d = h('dialog', {}, h('p', {}, text), inp, h('div', { class: 'row' }, h('button', { onclick: () => d.close() }, '取消'), h('button', { class: 'primary', onclick: yes }, okText))); if (inp) inp.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); yes(); } }; d.addEventListener('close', () => { d.remove(); res(v); }); document.body.append(d); d.showModal(); });
}

// ---------- 長文字貼上自動縮小 ----------
// 超過 10 行或 700 字就收成「［貼上文字 #1：120 行・3400 字］」；送出時（post）換回全文。點兩下展開、Backspace 整段刪除
const PASTE = { store: new Map(), n: 0, re: /［貼上文字 #(\d+)：[^］]*］/g };
const pasteFull = (v) => (typeof v === 'string' && PASTE.store.size ? v.replace(PASTE.re, (m, id) => (PASTE.store.has(+id) ? PASTE.store.get(+id) : m)) : v);
const isLong = (t) => t.length > 700 || t.split('\n').length > 10;
function fold(t) { const id = ++PASTE.n; PASTE.store.set(id, t); return `［貼上文字 #${id}：${t.split('\n').length} 行・${t.length} 字］`; }
function pasteAt(ta, pos, before) { for (const m of ta.value.matchAll(PASTE.re)) { const e = m.index + m[0].length; if (PASTE.store.has(+m[1]) && (before ? e === pos : m.index <= pos && pos <= e)) return { s: m.index, e, id: +m[1] }; } return null; }
$('ta').addEventListener('paste', (e) => {
  const cd = e.clipboardData; if (!cd) return;
  if (cd.files.length) { e.preventDefault(); return addFiles(cd.files); }
  const text = cd.getData('text/plain').replace(/\r\n?/g, '\n').trimEnd();
  if (!isLong(text)) return;
  e.preventDefault(); document.execCommand('insertText', false, fold(text)); // 這樣才能按 Ctrl+Z 復原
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
const copy = (t, b) => navigator.clipboard.writeText(t).then(() => { if (!b) return toast('已複製'); b.textContent = '已複製'; setTimeout(() => { b.textContent = '複製'; }, 1500); }, () => toast('複製失敗'));
document.addEventListener('click', (e) => { const b = e.target.closest('.pre button'); if (b) copy(b.previousSibling.textContent, b); });
function md(t, cls) { const d = h('div', { class: cls }); d.innerHTML = mdHtml(t); return d; }
function shotPaths(t, cwd) { // 完整路徑、相對於專案的路徑、![說明](路徑)、`含空格的 路徑`；網址不算
  const X = '\\.(?:png|jpe?g|gif|webp)', out = [], add = (p) => { p = p.trim().replace(/^<|>$/g, ''); if (/^[a-z][a-z\d+.-]+:|^[\\/]{2}/i.test(p)) return; if (!/^[A-Za-z]:[\\/]/.test(p)) { if (!cwd) return; p = cwd.replace(/[\\/]+$/, '') + '/' + p.replace(/^\.?[\\/]+/, ''); } out.push(p.replace(/\\/g, '/')); };
  const rest = t.replace(/https?:\/\/[^\s)>]+/g, ' ').replace(new RegExp('!?\\[[^\\]\\n]*\\]\\(([^()\\n]+?' + X + ')\\)|`([^`\\n]+?' + X + ')`', 'gi'), (m, a, b) => { add(a || b); return ' '; });
  for (const p of rest.match(new RegExp('(?:[A-Za-z]:[\\\\/])?[^\\s<>"\'`|*?:()（）「」，。、；：]+?' + X + '(?![\\w.])', 'gi')) || []) add(p);
  return [...new Set(out)].slice(0, 12);
}
function shots(t, cwd) { // 回覆裡寫到的圖檔直接顯示；不能看的就不顯示
  const ps = shotPaths(t, cwd); if (!ps.length) return null;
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
  if (m.r === 's' || m.r === 'n') return h('div', { class: 'msg ' + m.r }, m.t);
  if (m.r === 'a') { const d = md(m.t, 'msg a md'), g = shots(m.t, (cur() || {}).cwd); if (g) d.append(g); d.append(h('button', { class: 'cp', title: '複製整則回覆', onclick: (e) => copy(m.t, e.target) }, '複製')); return d; }
  const n = m.t.split('\n').length; if (!isLong(m.t)) return h('div', { class: 'msg u' }, m.t);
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
  try { const r = await fetch(`/api/messages?n=${limitN}&sid=${encodeURIComponent(sid)}`), j = await r.json(); if (sel !== sid || n !== fetchN) return; if (!r.ok) { select(''); return; } chat = j; drawMsgs(); drawHead(); } catch { /* 斷線時等重新連上再抓 */ }
}

// ---------- 新對話 ----------
function startNode() {
  const box = h('div', { class: 'start' }, h('h2', {}, '開始新對話'), h('p', {}, '選一個專案資料夾，然後在下面輸入。'));
  const list = [...new Set([...picked, ...state.folders])]; if (!list.includes(fresh.cwd)) fresh.cwd = list[0] || '';
  const pick = h('select', { 'aria-label': '專案資料夾', onchange: () => { fresh.cwd = pick.value; } }, list.map((f) => h('option', { value: f, selected: f === fresh.cwd }, `${base(f)}　${f}`)));
  const browse = h('button', { type: 'button', onclick: () => act(async () => { // 跳出系統的選擇資料夾視窗
    browse.disabled = true; let r; try { r = await post('/api/pickdir', { start: fresh.cwd }); } finally { browse.disabled = false; }
    if (!r.path) return; if (!picked.includes(r.path)) picked.unshift(r.path); fresh.cwd = r.path; box.replaceWith(startNode()); $('ta').focus();
  }) }, list.length ? '選其他資料夾…' : '選擇資料夾…');
  box.append(h('div', { class: 'pickrow' }, list.length ? pick : null, browse)); return box;
}
const picked = []; // 這次用選的挑過、還沒開過對話的資料夾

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
  const inF = (s) => !el.value || s.cwd === el.value, hit = state.sessions.filter((s) => inF(s) && (!q || (s.title + ' ' + s.cwd).toLowerCase().includes(q))).sort((a, b) => b.pin - a.pin), me = cur(), rows = hit.filter((s) => s !== me).slice(0, 200), rest = hit.length - (hit.includes(me) ? 1 : 0); // 正在用的那一段固定在最上面，不受搜尋和專案篩選影響
  const deep = q && found.q === q ? found.list.map((x) => ({ x, s: state.sessions.find((s) => s.sid === x.sid) })).filter((y) => y.s && inF(y.s) && !hit.includes(y.s)) : [];
  const s2 = JSON.stringify([sel, hit.length, [...(me ? [me] : []), ...rows].map((s) => [s.sid, s.title, s.status, ago(s.ts), s.elsewhere, s.pin, unread.has(s.sid)]), found.busy, deep.map((y) => y.x)]);
  const row = (s, snip) => h('button', { class: 'it' + (s.sid === sel ? ' on' : ''), title: s.title + '\n' + s.cwd, onclick: () => select(s.sid), oncontextmenu: (e) => { e.preventDefault(); more(s, e.clientX, e.clientY); } }, h('i', { class: 'dot ' + (unread.has(s.sid) && s.status !== 'working' && s.status !== 'waiting' ? 'new' : s.status) }), h('b', {}, (s.pin ? '📌 ' : '') + s.title), snip ? h('small', { class: 'sn' }, snip) : h('small', {}, `${base(s.cwd)}・${s.status === 'waiting' ? '等你批准' : s.status === 'working' ? '執行中' : s.elsewhere ? '開在終端機' : ago(s.ts)}`));
  if ($('list')._s !== s2) { $('list')._s = s2; $('list').replaceChildren(me ? h('div', { class: 'now' }, h('div', { class: 'sec' }, '正在使用'), row(me)) : '', ...rows.map((s) => row(s)), ...(deep.length ? [h('div', { class: 'sec' }, '對話內容有提到'), ...deep.map((y) => row(y.s, y.x.snip))] : []), found.busy ? h('div', { class: 'sec' }, '正在找對話內容…') : q && !hit.length && !deep.length ? h('div', { class: 'sec' }, '找不到') : '', rest > rows.length ? h('div', { class: 'more' }, `還有 ${rest - rows.length} 段，用搜尋找`) : ''); }
  const U = state.update; $('update').hidden = !U; if (U && $('update')._v !== U.version) { $('update')._v = U.version; $('update').href = U.url; $('update').title = `目前是 ${state.version}。下載後解壓縮，蓋過原本的資料夾，再點 start.cmd`; $('update').textContent = `有新版 ${U.version}，點這裡下載`; }
  const L = state.limits, s3 = JSON.stringify([L, Math.floor(Date.now() / 60000)]); if ($('limits')._s === s3) return; $('limits')._s = s3;
  if (!L.ts) return $('limits').replaceChildren(h('span', {}, '正在查剩餘額度…'));
  $('limits').replaceChildren(h('div', { class: 'lh' }, h('span', {}, '剩餘額度'), h('button', { class: 'ghost', title: `${ago(L.ts)}更新，點一下重新查`, 'aria-label': '重新查額度', onclick: () => act(() => post('/api/limits', {})) }, '↻')),
    ...L.items.map((x) => h('div', { class: x.left < 15 ? 'low' : x.left < 40 ? 'mid' : '' }, h('div', { class: 'lr' }, h('span', {}, x.label, ' ', h('b', {}, x.left + '%')), h('span', {}, until(x.resets))), h('div', { class: 'bar' }, h('i', { style: `width:${x.left}%` })))), L.note ? h('span', {}, L.note) : '', L.extra ? h('span', {}, L.extra) : '');
}
function until(t) { // 距離重置還有多久
  const m = Math.round((new Date(t) - Date.now()) / 60000); if (!t || !(m > 0)) return '';
  return (m < 60 ? m + ' 分鐘' : m < 1440 ? Math.floor(m / 60) + ' 小時' : Math.floor(m / 1440) + ' 天') + '後重置';
}
// 搜尋對話內容：停下打字才查
let found = { q: '', list: [], busy: false }, findT = 0;
function deepFind() {
  clearTimeout(findT); const q = $('q').value.trim().toLowerCase(); found = { q: '', list: [], busy: q.length > 1 }; drawSide(); if (q.length < 2) return;
  findT = setTimeout(async () => { let list = []; try { list = await (await fetch('/api/search?q=' + encodeURIComponent(q))).json(); } catch { /* 斷線 */ } if ($('q').value.trim().toLowerCase() === q) { found = { q, list, busy: false }; drawSide(); } }, 350);
}
// 對話的更多操作（標題列 ⋯，或在左邊清單按右鍵）
function more(s, x, y) {
  document.querySelectorAll('.pop').forEach((p) => p.remove());
  const it = (t, fn, cls) => h('button', { class: cls, onclick: () => { p.remove(); fn(); } }, t), lab = (b) => act(async () => { await post('/api/label', { sid: s.sid, ...b }); load(); });
  const p = h('div', { class: 'pop' }, it(s.pin ? '取消釘選' : '釘選在最上面', () => lab({ pin: !s.pin })), it('改名…', async () => { const t = await confirmBox('對話名稱（清空就用回原本的）', '改名', s.title); if (t !== false) lab({ title: t }); }),
    s.gone ? null : it('開啟專案資料夾', () => act(() => post('/api/open', { sid: s.sid }))), it('複製「回終端機接續」的指令', () => copy(`cd "${s.cwd}"; claude --resume ${s.sid}`)),
    it('刪除…', async () => { if (await confirmBox(`要刪除「${clip(s.title, 40)}」嗎？會移到資源回收筒，終端機也會看不到這段對話。`, '刪除')) act(async () => { await post('/api/delete', { sid: s.sid }); if (sel === s.sid) select(''); toast('已移到資源回收筒'); load(); }); }, 'danger'));
  document.body.append(p); p.style.left = Math.max(6, Math.min(x, innerWidth - p.offsetWidth - 6)) + 'px'; p.style.top = Math.max(6, Math.min(y, innerHeight - p.offsetHeight - 6)) + 'px'; p.firstChild.focus();
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.pop')) document.querySelectorAll('.pop').forEach((p) => p.remove()); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelectorAll('.pop').forEach((p) => p.remove()); if (e.altKey && e.code === 'KeyN') { e.preventDefault(); $('new').click(); } });
const kilo = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : Math.round(n / 1000) + 'K');
async function compact() { if (busy(cur())) return toast('等它做完再壓縮'); if (await confirmBox('把前面的對話整理成摘要，之後每次回覆會比較省額度，但細節可能會少一些。整理本身會用一點額度。', '壓縮對話')) act(async () => { await post('/api/send', { sid: sel, text: '/compact' }); load(); }); }
const busy = (s) => !!(s && (s.status === 'working' || s.status === 'waiting'));
function drawHead() {
  const s = cur(), p = s || fresh, sig = JSON.stringify([sel, s && [s.title, s.cwd, s.mode, s.model, s.modelUsed, s.elsewhere, s.gone], fresh.mode, fresh.model, state.models, s && chat && [chat.ctx, chat.win]]);
  if ($('head')._s === sig) return; $('head')._s = sig;
  const set = (k, v) => { if (!s) { fresh[k] = v; if (k === 'mode') localStorage.setItem('mode', v); return drawHead(); } act(async () => { await post('/api/pref', { sid: s.sid, [k]: v }); }).then(load); };
  const opt = (x, v) => h('option', { value: x.id, selected: x.id === v }, x.label);
  const opts = (list, v) => { const old = list.filter((x) => x.latest === false); return [...list.filter((x) => x.latest !== false).map((x) => opt(x, v)), v && !list.some((x) => x.id === v) ? opt({ id: v, label: v }, v) : null, old.length ? h('optgroup', { label: '指定版本' }, old.map((x) => opt(x, v))) : null]; };
  const pick = (label, list, v, k) => h('select', { 'aria-label': label, title: label, onchange: (e) => set(k, e.target.value) }, opts(list, v));
  $('head').replaceChildren(h('div', { class: 'ti' }, h('b', {}, s ? s.title : '新對話'), s ? h('small', { title: s.cwd }, s.cwd + (s.modelUsed ? '・' + s.modelUsed : '') + (s.gone ? '・資料夾已不在，只能看紀錄' : s.elsewhere ? '・正開在終端機' : '')) : ''), s && !s.gone && chat && chat.ctx >= 1000 ? h('button', { class: 'ctx' + (chat.ctx > 200000 || (chat.win && chat.ctx / chat.win > 0.7) ? ' hot' : ''), title: `這段對話目前的長度：${chat.ctx.toLocaleString()} token${chat.win ? `，上限 ${kilo(chat.win)}` : ''}。越長，每次回覆用的額度越多。點一下可以壓縮`, onclick: compact }, `長度 ${kilo(chat.ctx)}${chat.win ? `（${Math.round(chat.ctx / chat.win * 100)}%）` : ''}`) : '', pick('授權', state.modes, p.mode, 'mode'), pick('模型', state.models, p.model, 'model'), s ? h('button', { class: 'ghost', title: '更多操作', 'aria-label': '更多操作', onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); more(cur(), r.right - 210, r.bottom + 4); } }, '⋯') : '');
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
  closeMenu(); if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); // 做完或等批准時，視窗不在前面才跳通知
  sending = true; const body = { text, images: d.imgs, files: d.files, force }; if (from) body.sid = from; else Object.assign(body, { cwd: fresh.cwd, mode: fresh.mode, model: fresh.model });
  ta.value = ''; grow(); atEnd = true; drafts.set(from, { text: '', imgs: [], files: [] }); chips();
  try { const r = await post('/api/send', body); if (!from) { localStorage.setItem('cwd', fresh.cwd); await load(); if (sel === '') select(r.sid); } else load(); }
  catch (e) {
    const back = { text, imgs: d.imgs, files: d.files }; drafts.set(from, back); if (sel === from) { ta.value = text; grow(); chips(); } // 沒送成功：內容放回輸入框
    if (e.elsewhere) { sending = false; if (await confirmBox('這段對話看起來還開在終端機裡。兩邊同時用，紀錄會互相打架。請先在終端機輸入 /exit 關掉。', '已經關了，繼續送出') && sel === from) submit(true); return; }
    toast(e.message);
  } finally { sending = false; }
}
// ---------- / 指令、@ 檔案 ----------
const menu = { items: [], i: 0, s: 0, n: 0 }; const cmdCache = new Map();
const LOCAL = [{ name: 'clear', desc: '開新對話（同一個專案）', run: () => $('new').click() }, { name: 'compact', desc: '壓縮對話：前面的內容整理成摘要，比較省額度', run: () => sel && compact() }];
const closeMenu = () => { menu.n++; menu.items = []; $('menu').hidden = true; };
async function openMenu() {
  const ta = $('ta'), pos = ta.selectionStart, left = ta.value.slice(0, pos), n = ++menu.n; let m, items = [];
  try {
    if ((m = /^\/([\w:-]*)$/.exec(left))) {
      if (!cmdCache.has(sel)) { const l = await (await fetch('/api/commands?sid=' + encodeURIComponent(sel))).json(); if (l.length) cmdCache.set(sel, l); }
      const q = m[1].toLowerCase(), all = [...LOCAL, ...(cmdCache.get(sel) || []).filter((c) => !LOCAL.some((x) => x.name === c.name))];
      items = all.filter((c) => c.name.toLowerCase().includes(q)).sort((a, b) => b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)).slice(0, 40).map((c) => ({ t: '/' + c.name, d: c.desc + (c.hint ? '　' + c.hint : ''), put: '/' + c.name + ' ', run: c.run }));
    } else if ((m = /(^|\s)@([^\s@]*)$/.exec(left))) {
      const cwd = cur() ? cur().cwd : fresh.cwd, r = await fetch(`/api/files?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(m[2])}`); if (r.ok) items = (await r.json()).map((f) => ({ t: base(f), d: f, put: '@' + (/\s/.test(f) ? `"${f}"` : f) + ' ' }));
      m = [m[0].slice(m[1].length)];
    }
  } catch { items = []; }
  if (n !== menu.n) return; // 已經又打了別的字
  if (!items.length) return closeMenu();
  menu.items = items; menu.i = 0; menu.s = pos - m[0].length; menu.e = pos; $('menu').hidden = false;
  $('menu').replaceChildren(...items.map((x, i) => h('button', { role: 'option', tabindex: -1, onpointerdown: (e) => { e.preventDefault(); menu.i = i; pickMenu(); } }, h('b', {}, x.t), h('span', {}, x.d)))); markMenu();
}
function markMenu() { [...$('menu').children].forEach((b, i) => { b.classList.toggle('on', i === menu.i); b.setAttribute('aria-selected', i === menu.i); if (i === menu.i) b.scrollIntoView({ block: 'nearest' }); }); }
function pickMenu() { const x = menu.items[menu.i], ta = $('ta'), { s, e } = menu; closeMenu(); ta.focus(); ta.setSelectionRange(s, e); if (x.run) { document.execCommand('delete'); x.run(); } else document.execCommand('insertText', false, x.put); }
function menuKey(e) {
  if (!menu.items.length) return false; const n = menu.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { menu.i = (menu.i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; markMenu(); }
  else if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) { const x = menu.items[menu.i]; if (e.key === 'Enter' && $('ta').value.trim() === x.t && !x.run) { closeMenu(); return false; } pickMenu(); } // 已經打完整個指令：直接送出
  else if (e.key === 'Escape') closeMenu(); else return false;
  e.preventDefault(); return true;
}
// ↑ ↓：叫回之前說過的話（輸入框是空的，或正在翻的時候）
const hist = { i: 0, text: null };
function recall(dir) {
  const ta = $('ta'), said = [...new Set(((chat && chat.msgs) || []).filter((m) => m.r === 'u').map((m) => m.t.replace(/\n*［附(圖|檔) [\s\S]*$/, '').trim()).filter(Boolean).reverse())];
  if (ta.value !== '' && ta.value !== hist.text) return false; if (ta.value === '') hist.i = 0;
  const i = hist.i + dir; if (i < 0 || i > said.length || (!said.length)) return false;
  hist.i = i; hist.text = i ? (isLong(said[i - 1]) ? fold(said[i - 1]) : said[i - 1]) : ''; ta.value = hist.text; ta.setSelectionRange(ta.value.length, ta.value.length); grow(); drawFoot(); return true;
}
$('ta').addEventListener('blur', () => setTimeout(closeMenu, 100));
$('ta').addEventListener('input', () => { grow(); drawFoot(); openMenu(); });
$('ta').addEventListener('keydown', (e) => {
  const ta = e.target, s = cur(); if (e.isComposing || menuKey(e)) return;
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && recall(e.key === 'ArrowUp' ? 1 : -1)) return e.preventDefault();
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
$('q').oninput = deepFind; $('folder').onchange = () => drawSide();
const light = (on) => { document.documentElement.classList.toggle('light', on); localStorage.setItem('light', on ? '1' : ''); };
light(localStorage.getItem('light') === null ? matchMedia('(prefers-color-scheme: light)').matches : !!localStorage.getItem('light')); $('theme').onclick = () => light(!document.documentElement.classList.contains('light'));
// 關視窗就是結束程式：跟程式說一聲，它才不用等很久；還有對話在執行時，它會跳出視窗問要不要中斷
addEventListener('pagehide', () => { navigator.sendBeacon('/api/bye', new Blob(['{}'], { type: 'application/json' })); });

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
  else if (e.t === 'note' && (e.sid !== sel || !document.hasFocus())) {
    unread.add(e.sid); const s = state && state.sessions.find((x) => x.sid === e.sid);
    if (!document.hasFocus() && 'Notification' in window && Notification.permission === 'granted') { const n = new Notification(s ? clip(s.title, 40) : 'Claude Chat', { body: e.text, tag: e.sid, icon: 'icon.svg' }); n.onclick = () => { window.focus(); select(e.sid); n.close(); }; }
    if (e.sid !== sel) toast(`${s ? clip(s.title, 20) : '對話'}：${e.text}`); draw(); }
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
addEventListener('focus', () => { if (unread.delete(sel)) draw(); });
setInterval(() => { if (!document.hidden) load(); }, 15000); // 終端機那邊的新對話
if (location.hash === '#update') { history.replaceState(null, '', '/'); toast('有新版：還有對話在執行，先不更換。做完後再點一次 start.cmd'); }
