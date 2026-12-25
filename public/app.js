'use strict';
const $ = (id) => document.getElementById(id);
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) { if (v == null || v === false) continue; if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v); }
  for (const kid of kids.flat(3)) if (kid != null && kid !== false && kid !== '') el.append(kid);
  return el;
}
// 圖示：同一套線條，跟著文字顏色走
const ICONS = { gear: '<path d="M2.5 4.5h6M12 4.5h1.5M2.5 11.5H4M7.5 11.5h6"/><circle cx="10.2" cy="4.5" r="1.7"/><circle cx="5.8" cy="11.5" r="1.7"/>', find: '<circle cx="7" cy="7" r="4.25"/><path d="m10.2 10.2 3.3 3.3"/>', shield: '<path d="M8 2 3.5 3.8v3.7c0 3 1.9 5.2 4.5 6.5 2.6-1.3 4.5-3.5 4.5-6.5V3.8z"/>', keys: '<rect x="1.5" y="4" width="13" height="8.5" rx="1.5"/><path d="M4.5 7h.01M8 7h.01M11.5 7h.01M5.5 9.8h5"/>', pull: '<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/>', warn: '<path d="M8 3v6.5M8 12.8v.1"/>', minus: '<path d="M4 8h8"/>', plus: '<path d="M8 3v10M3 8h10"/>', up: '<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/>', down: '<path d="M8 3v10M3.5 8.5 8 13l4.5-4.5"/>', stop: '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/>', x: '<path d="m4 4 8 8M12 4l-8 8"/>', more: '<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" stroke-width="2.4"/>', menu: '<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>', refresh: '<path d="M13 8a5 5 0 1 1-1.5-3.5L13 6M13 2.5V6H9.5"/>', pin: '<path d="M6 2.5h4M6.5 2.5v4L4.5 9.5h7l-2-3v-4M8 9.5v4"/>', folder: '<path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>', sun: '<circle cx="8" cy="8" r="2.75"/><path d="M8 1.5v1M8 13.5v1M1.5 8h1M13.5 8h1M3.4 3.4l.7.7M11.9 11.9l.7.7M12.6 3.4l-.7.7M4.1 11.9l-.7.7"/>', moon: '<path d="M13.5 9.5A5.75 5.75 0 0 1 6.5 2.5a5.75 5.75 0 1 0 7 7z"/>', caret: '<path d="m4.5 6.5 3.5 3.5 3.5-3.5"/>', check: '<path d="m3 8.5 3.5 3.5L13 4.5"/>', play: '<path d="M5.5 3.5 12 8l-6.5 4.5z" fill="currentColor"/>', ring: '<circle cx="8" cy="8" r="4.5"/>' };
function icon(name) { const t = document.createElement('template'); t.innerHTML = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`; return t.content.firstChild; }
document.querySelectorAll('[data-icon]').forEach((x) => x.replaceWith(icon(x.dataset.icon)));
let state = null, sel = localStorage.getItem('sel') || '', chat = null, limitN = 150, toastT;
const drafts = new Map(), unread = new Set(), openSteps = new Set();
try { for (const x of JSON.parse(localStorage.getItem('unread') || '[]')) unread.add(x); } catch { /* 當作都看過了 */ } // 剛完成、還沒看的：重新啟動後還在
const draft = (k = sel) => { if (!drafts.has(k)) drafts.set(k, { text: '', imgs: [], files: [] }); return drafts.get(k); };
const cur = () => state && state.sessions.find((s) => s.sid === sel);
const fresh = { cwd: localStorage.getItem('cwd') || '', mode: localStorage.getItem('newMode') || 'auto', model: 'opus', effort: localStorage.getItem('newEffort') || '' }; // 新對話的設定
const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;
const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
const clock = (ts) => { const d = new Date(ts); if (!ts || isNaN(d)) return ''; const t = d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }); return d.toDateString() === new Date().toDateString() ? t : `${d.getMonth() + 1}/${d.getDate()} ${t}`; };
const store = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 空間滿了：不影響使用 */ } };
// 提示。給了 sid 就可以點：直接到那段對話，也留久一點
function toast(t, sid) {
  const el = $('toast'), hide = () => { el.classList.remove('show'); clearTimeout(toastT); toastT = setTimeout(() => el.matches(':popover-open') && el.hidePopover(), 200); };
  el.replaceChildren(h('span', {}, t), sid ? h('button', { type: 'button' }, '前往') : ''); el.onclick = sid ? () => { hide(); select(sid); } : null; el.classList.toggle('go', !!sid); el._ask = false;
  if (el.matches(':popover-open')) el.hidePopover(); el.showPopover(); el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(hide, sid ? 9000 : 4200); // popover：對話框開著時也看得到
}
function ago(ts) { const m = Math.floor((Date.now() - ts) / 60000); return m < 1 ? '剛剛' : m < 60 ? m + ' 分鐘前' : m < 1440 ? Math.floor(m / 60) + ' 小時前' : m < 43200 ? Math.floor(m / 1440) + ' 天前' : new Date(ts).toLocaleDateString('zh-TW'); }
// input 有給：可以輸入文字，回傳輸入的字（取消是 false）
function confirmBox(text, okText, input) {
  return new Promise((res) => { let v = false; const inp = input === undefined ? null : h('input', { type: 'text', value: input, 'aria-label': text }), yes = () => { v = inp ? inp.value : true; d.close(); }; const d = h('dialog', {}, h('p', {}, text), inp, h('div', { class: 'row' }, h('button', { onclick: () => d.close() }, '取消'), h('button', { class: /^刪除/.test(okText) ? 'primary del' : 'primary', onclick: yes }, okText))); if (inp) inp.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); yes(); } }; d.addEventListener('close', () => { d.remove(); res(v); }); document.body.append(d); d.showModal(); });
}

// 幾個選項選一個：[文字, 值, 樣式]；按 Esc 是空的
const choose = (text, list) => new Promise((res) => { let v = ''; const d = h('dialog', { class: 'ask3' }, h('p', {}, text), h('div', { class: 'row' }, list.map(([t, x, cls]) => h('button', { class: cls, onclick: () => { v = x; d.close(); } }, t)))); d.addEventListener('close', () => { d.remove(); res(v); }); document.body.append(d); d.showModal(); (d.querySelector('.primary') || d.querySelector('button')).focus(); });
const tell = (text) => new Promise((res) => { const d = h('dialog', {}, h('p', {}, text), h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => d.close() }, '知道了'))); d.addEventListener('close', () => { d.remove(); res(); }); document.body.append(d); d.showModal(); }); // 比較長、需要看清楚的說明
// 選資料夾：回傳路徑，取消是空字串
function pickFolder(title, start) {
  return new Promise((res) => {
    let at = '', out = '', n = 0; const where = h('input', { type: 'text', 'aria-label': '目前位置', spellcheck: 'false', placeholder: '也可以直接貼上路徑，按 Enter 前往' }), list = h('div', { class: 'dirs' }), up = h('button', { type: 'button' }, icon('up'), '上一層'), ok = h('button', { class: 'primary', type: 'button', onclick: () => { out = at; d.close(); } }, '選這個資料夾');
    const go = async (p) => { const k = ++n; let j; try { j = await post('/api/dirs', { path: p }); } catch (e) { return toast(e.message); } if (k !== n) return;
      at = j.path; where.value = at; ok.disabled = !at; up.disabled = j.parent === null; up.onclick = () => go(j.parent);
      list.replaceChildren(...(j.dirs.length ? j.dirs.map((x) => h('button', { type: 'button', onclick: () => go(x.path) }, icon('folder'), x.name)) : [h('p', {}, j.error || '裡面沒有其他資料夾')])); list.scrollTop = 0; };
    where.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(where.value.trim().replace(/^"|"$/g, '')); } };
    const d = h('dialog', { class: 'pick' }, h('b', {}, title), h('div', { class: 'row' }, up, where), list, h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => d.close() }, '取消'), ok));
    d.addEventListener('close', () => { d.remove(); res(out); }); document.body.append(d); d.showModal(); go(start || '');
  });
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

async function post(url, body, signal) {
  const r = await fetch(url, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body, (k, v) => pasteFull(v)) }).catch(() => { throw new Error('連不上 Claude Chat，請重新執行 start.cmd'); });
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
// 收起來時的一句話：改了哪些檔案最重要，其他只說做了幾次
function stepText(list) {
  if (list.length === 1) return list[0].t;
  const of = (re) => list.filter((x) => re.test(x.t)).length, files = [...new Set(list.filter((x) => /^修改 /.test(x.t)).map((x) => x.t.slice(3)))], cmd = of(/^執行指令/), look = of(/^(閱讀|搜尋) /), web = of(/^(上網查|閱讀網頁)/), helper = of(/^找助手/);
  const known = [files.length && '改了 ' + files.slice(0, 2).join('、') + (files.length > 2 ? ` 等 ${files.length} 個檔案` : ''), cmd && `執行 ${cmd} 個指令`, look && `看了 ${look} 處`, web && `上網查 ${web} 次`, helper && `找助手 ${helper} 次`].filter(Boolean);
  return known.length ? known.join('・') : `做了 ${list.length} 步・${list[list.length - 1].t}`;
}
function stepsNode(list, key) {
  const bad = list.filter((x) => x.err).length;
  const el = h('details', { class: 'steps', open: openSteps.has(key) }, h('summary', { title: `共 ${list.length} 步，點開看細節` }, icon('caret'), h('span', {}, stepText(list)), bad ? h('span', { class: 'err' }, `${bad} 步失敗`) : null),
    h('div', {}, list.map((m) => m.diff || m.d || m.err ? h('details', {}, h('summary', { class: m.err ? 'err' : '' }, m.t), m.diff ? diffBox(m.diff) : m.d ? h('pre', {}, m.d) : null, m.err ? h('pre', { class: 'err' }, m.err) : null) : h('div', {}, m.t))));
  el.addEventListener('toggle', () => { el.open ? openSteps.add(key) : openSteps.delete(key); }); return el;
}
function msgNode(m) {
  if (m.r === 's' || m.r === 'n') return h('div', { class: 'msg ' + m.r }, m.t);
  if (m.r === 'a') { const d = md(m.t, 'msg a md'), g = shots(m.t, (cur() || {}).cwd); if (g) d.append(g); d.append(h('button', { class: 'cp', title: '複製整則回覆', onclick: (e) => copy(m.t, e.target) }, '複製')); return d; }
  const n = m.t.split('\n').length; const when = h('time', { datetime: m.ts || null }, clock(m.ts)); // 你交代的事：一段工作的標題，底下接著步驟和回覆
  if (!isLong(m.t)) return h('div', { class: 'msg u' + (n === 1 && m.t.length <= 80 ? ' hd' : '') }, h('div', {}, m.t), when);
  return h('div', { class: 'msg u' }, h('details', {}, h('summary', {}, clip(m.t.replace(/\s+/g, ' '), 120), h('span', {}, `（共 ${n} 行，點一下展開）`)), m.t), when);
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
let atEnd = true, below = false, lastKey = ''; const log = $('log'); // below：往上看的時候，下面有新內容
function drawLatest() {
  if (atEnd) below = false; const el = $('latest'), ask = $('pend').childElementCount > 0; el.hidden = atEnd || !sel || !chat; const text = ask ? '有事等你處理' : below ? '有新內容' : '回到最新';
  if (el._t !== text) { el._t = text; el.firstChild.replaceChildren(icon('down'), text); } el.classList.toggle('new', below && !ask); el.classList.toggle('ask', ask);
}
log.addEventListener('scroll', () => { atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40; drawLatest(); drawAsk(); }, { passive: true });
// 捲到長回覆中間時，上方留著「這是在回哪一句」，點一下回到那句
let askT = 0; function drawAsk() {
  if (askT) return; askT = requestAnimationFrame(() => {
    askT = 0; const top = log.getBoundingClientRect().top, us = sel ? $('msgs').querySelectorAll(':scope > .msg.u') : [], el = $('ask'); let at = null;
    for (let i = us.length - 1; i >= 0; i--) if (us[i].getBoundingClientRect().top <= top + 8) { at = us[i]; break; }
    if (at && at.getBoundingClientRect().bottom > top + 24) at = null; el.hidden = !at; if (at && el._m !== at) el.replaceChildren(h('span', {}, clip(at._m.t.replace(/\s+/g, ' '), 160)), h('time', {}, clock(at._m.ts))); el._m = at;
  });
}
$('ask').onclick = () => { const m = $('ask')._m; if (m) m.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
$('latest').firstChild.onclick = () => { atEnd = true; toEnd(); drawLatest(); };
const toEnd = () => { if (atEnd) log.scrollTop = log.scrollHeight; };
new ResizeObserver(toEnd).observe($('msgs')); new ResizeObserver(toEnd).observe(log);
function drawMsgs() {
  const box = $('msgs');
  if (!sel) { drawAsk(); if (!box.querySelector('.start')) box.replaceChildren(startNode()); $('partial').replaceChildren(); return; }
  if (!chat) return box.replaceChildren(h('div', { class: 'empty' }, '讀取中…'));
  const want = blocks(); if (chat.total > chat.msgs.length) want.unshift({ key: 'more' + chat.total, more: 1 });
  const have = [...box.children]; let i = 0; while (i < want.length && i < have.length && have[i]._k === want[i].key) i++; // 前面沒變的不重畫，選取的文字和展開狀態才會留著
  have.slice(i).forEach((x) => x.remove());
  for (const b of want.slice(i)) { const el = b.more ? h('button', { class: 'more', onclick: () => { limitN += 300; atEnd = false; fetchChat(); } }, `顯示更早的（還有 ${chat.total - chat.msgs.length} 則）`) : b.steps ? stepsNode(b.steps, b.id) : msgNode(b.m); el._k = b.key; if (b.m) el._m = b.m; box.append(el); }
  const k = want.length ? want[want.length - 1].key : ''; if (lastKey && k !== lastKey && !atEnd) below = true; lastKey = k;
  drawPartial(); toEnd(); drawLatest(); drawAsk();
}
// 從搜尋結果跳到那一句
let jump = null;
function doJump() {
  const j = jump; if (!j || j.sid !== sel) return; jump = null;
  const el = [...$('msgs').children].find((x) => x._m && x._m.ts === j.ts && x._m.r === j.r && x._m.t.toLowerCase().includes(j.q)); if (!el) return;
  el.querySelectorAll('details').forEach((x) => { x.open = true; }); let to = el;
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); while (w.nextNode()) { const i = w.currentNode.data.toLowerCase().indexOf(j.q); if (i < 0 || w.currentNode.parentElement.closest('summary,button')) continue; to = w.currentNode.parentElement; if (window.Highlight) { const r = new Range(); r.setStart(w.currentNode, i); r.setEnd(w.currentNode, i + j.q.length); CSS.highlights.set('hit', new Highlight(r)); } break; }
  atEnd = false; to.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 2500); drawLatest();
}
let pT = 0; function drawPartial() { if (pT) return; pT = requestAnimationFrame(() => { pT = 0; $('partial').innerHTML = chat && chat.partial ? mdHtml(chat.partial) : ''; if (chat && chat.partial && !atEnd) below = true; toEnd(); drawLatest(); }); }
let fetchN = 0;
async function fetchChat() {
  const sid = sel, n = ++fetchN, from = jump && jump.sid === sid ? '&from=' + encodeURIComponent(jump.ts) : ''; if (!sid) return;
  try { const r = await fetch(`/api/messages?n=${limitN}&sid=${encodeURIComponent(sid)}${from}`), j = await r.json(); if (sel !== sid || n !== fetchN) return; if (!r.ok) { select(''); return; } chat = j; if (from) { limitN = Math.max(limitN, j.msgs.length); atEnd = false; } drawMsgs(); drawHead(); if (from) doJump(); } catch { /* 斷線時等重新連上再抓 */ }
}

// ---------- 新對話 ----------
function startNode() {
  const box = h('div', { class: 'start' }, h('h2', {}, '開始新對話'), h('p', {}, '選專案資料夾，然後交代要做的事。'));
  const list = [...new Set([...chosen, ...state.folders])]; if (!list.includes(fresh.cwd)) fresh.cwd = list[0] || '';
  const redo = (p) => { fresh.cwd = p; box.replaceWith(startNode()); drawFoot(); $('ta').focus(); };
  const show = list.slice(0, 5); if (fresh.cwd && !show.includes(fresh.cwd)) show[show.length < 5 ? show.length : 4] = fresh.cwd; const rest = list.filter((f) => !show.includes(f)); // 最近用過的直接列出來，其他的收在選單
  const info = (f) => { const l = state.sessions.filter((s) => s.cwd === f); return l.length ? `${l.length} 段對話・${ago(Math.max(...l.map((s) => s.ts)))}` : '還沒有對話'; };
  const pick = h('select', { 'aria-label': '其他專案', onchange: () => redo(pick.value) }, h('option', { value: '' }, `其他專案（${rest.length}）`), rest.map((f) => h('option', { value: f }, `${base(f)}　${f}`)));
  const browse = h('button', { type: 'button', onclick: async () => { const p = await pickFolder('選一個專案資料夾', fresh.cwd); if (!p) return; if (!chosen.includes(p)) chosen.unshift(p); redo(p); } }, icon('folder'), list.length ? '選其他資料夾…' : '選擇資料夾…');
  box.append(h('div', { class: 'projs', role: 'group', 'aria-label': '專案資料夾' }, show.map((f) => h('button', { type: 'button', 'aria-pressed': String(f === fresh.cwd), title: f, onclick: () => redo(f) }, icon(f === fresh.cwd ? 'check' : 'folder'), h('b', {}, base(f)), h('small', {}, f), h('time', {}, info(f))))),
    h('div', { class: 'pickrow' }, rest.length ? pick : null, browse)); return box;
}
const chosen = []; // 這次用選的挑過、還沒開過對話的資料夾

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
  return h('div', { class: 'card perm' + (d.risk ? ' risk' : '') }, d.risk ? h('div', { class: 'rk' }, '高風險：' + d.risk) : null, h('b', {}, plan ? '計畫寫好了，要照這樣做嗎？' : /^(Bash|PowerShell)$/.test(d.tool) ? '要執行這個指令嗎？' : '想要' + d.summary),
    plan ? md(d.detail, 'plan md') : d.diff ? diffBox(d.diff) : h('pre', {}, d.detail),
    h('div', { class: 'row' }, h('button', { class: 'primary', 'data-key': d.risk ? null : 'KeyY', title: d.risk ? '高風險操作只能用滑鼠按' : 'Alt+Y', onclick: () => go({ action: 'allow' }) }, '批准', d.risk ? null : h('kbd', {}, 'Alt+Y')), d.canAlways ? h('button', { 'data-key': 'KeyA', title: 'Alt+A', onclick: () => go({ action: 'always' }) }, '以後同類都批准', h('kbd', {}, 'Alt+A')) : null, h('button', { class: 'danger', 'data-key': 'KeyX', title: 'Alt+X', onclick: () => go({ action: 'deny', message: why.value }) }, '拒絕', h('kbd', {}, 'Alt+X')), why),
    d.risk ? h('small', {}, '請看清楚再決定。高風險操作只能用滑鼠按批准。') : null);
}
// 批准快捷鍵：按畫面上第一張卡片的按鈕。剛跳出來半秒內不算，免得按到還沒看到的
let pendAt = 0;
document.addEventListener('keydown', (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || !['KeyY', 'KeyA', 'KeyX'].includes(e.code) || document.querySelector('dialog[open]')) return;
  const c = $('pend').querySelector('.card.perm'); if (!c) return; e.preventDefault(); if (Date.now() - pendAt < 500) return;
  const b = c.querySelector(`[data-key=${e.code}]`); if (b) b.click(); else toast(c.classList.contains('risk') ? '這是高風險操作，請看清楚後用滑鼠按批准' : '這一項沒有「以後都批准」');
});

// ---------- 畫面 ----------
// 清單分組：執行中 → 釘選 → 依日期
function groupOf(s) {
  if (s.status === 'working') return '執行中'; if (s.pin) return '釘選';
  const d = new Date(); d.setHours(0, 0, 0, 0); const day = Math.ceil((d - s.ts) / 86400000); return day <= 0 ? '今天' : day === 1 ? '昨天' : day <= 7 ? '7 天內' : day <= 30 ? '30 天內' : '更早';
}
const popped = new Set(), justDone = (s) => unread.has(s.sid) && !busy(s); // 做完了、還沒點開看的；popped：已經跳出來過，重畫時不再播動畫
const waitText = (s) => { const d = state.decisions.find((x) => x.sid === s.sid); return !d ? '等你批准' : d.kind === 'question' ? '等你回答問題' : `等你批准：${d.summary}`; }; // 清單上直接看得到在等什麼
function drawSide() {
  const q = $('q').value.trim().toLowerCase(), f = $('folder').value, el = $('folder'), sig = state.folders.join('|');
  if (el._s !== sig) { el._s = sig; el.replaceChildren(h('option', { value: '' }, '所有專案'), ...state.folders.map((p) => h('option', { value: p, title: p }, base(p)))); el.value = state.folders.includes(f) ? f : ''; }
  const inF = (s) => !el.value || s.cwd === el.value, hit = state.sessions.filter((s) => inF(s) && (!q || (s.title + ' ' + s.cwd).toLowerCase().includes(q))).sort((a, b) => (b.status === 'working') - (a.status === 'working') || b.pin - a.pin), me = cur(), wait = state.sessions.filter((s) => s !== me && s.status === 'waiting'), done = state.sessions.filter((s) => s !== me && justDone(s)), top = [me, ...wait, ...done].filter(Boolean), others = hit.filter((s) => !top.includes(s)), rows = others.slice(0, 200), rest = others.length; // 正在用的、等你處理的、剛做完還沒看的固定在最上面，不受搜尋和專案篩選影響
  const deep = q && found.q === q ? found.list.map((x) => ({ x, s: state.sessions.find((s) => s.sid === x.sid) })).filter((y) => y.s && inF(y.s) && !hit.includes(y.s)) : [];
  for (const id of picked) if (!state.sessions.some((s) => s.sid === id)) picked.delete(id);
  drawBulk([...hit.filter((s) => top.includes(s)), ...rows]); document.body.classList.toggle('attn', wait.length + done.length > 0); const s2 = JSON.stringify([picking && [...picked], sel, hit.length, [...top, ...rows].map((s) => [s.status === 'waiting' && waitText(s), groupOf(s), s.sid, s.title, s.status, ago(s.ts), s.elsewhere, s.pin, unread.has(s.sid)]), found.busy, deep.map((y) => y.x)]);
  const pickOne = (s) => { if (busy(s)) return toast('這段對話還在執行，不能刪'); picked.has(s.sid) ? picked.delete(s.sid) : picked.add(s.sid); drawSide(); };
  const row = (s, snip, x) => h('div', { class: 'itw' + (s.status === 'waiting' ? ' wait' : s !== me && justDone(s) ? ' done' : '') + (s !== me && top.includes(s) && !popped.has(s.sid + s.status) ? ' in' : '') }, picking ? h('input', { type: 'checkbox', 'aria-label': '選取 ' + s.title, checked: picked.has(s.sid), onclick: (e) => { e.preventDefault(); setTimeout(() => pickOne(s)); } }) : null, itemOf(s, snip, x), picking ? null : h('button', { class: 'mo ghost', title: '更多操作', 'aria-label': '更多操作：' + s.title, onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); more(s, r.left, r.bottom + 2); } }, icon('more')));
  const itemOf = (s, snip, x) => h('button', { class: 'it' + (s.sid === sel ? ' on' : ''), title: s.title + '\n' + s.cwd, onclick: () => (picking ? pickOne(s) : select(s.sid, x && { sid: s.sid, ts: x.ts, r: x.r, q })), oncontextmenu: (e) => { e.preventDefault(); more(s, e.clientX, e.clientY); } }, h('i', { class: 'dot ' + (unread.has(s.sid) && s.status !== 'working' && s.status !== 'waiting' ? 'new' : s.status) }), h('b', {}, s.pin ? icon('pin') : null, s.title), snip ? h('small', { class: 'sn' }, snip) : h('small', { 'data-act': s.status === 'working' ? s.sid : null }, s.status === 'waiting' ? waitText(s) : `${base(s.cwd)}・${s.status === 'working' ? '執行中' : s !== me && justDone(s) ? '已完成，點一下看回覆' : s.elsewhere ? '開在終端機' : ago(s.ts)}`));
  if ($('list')._s !== s2) { $('list')._s = s2; $('list').replaceChildren(top.length ? h('div', { class: 'now' }, me ? [h('div', { class: 'sec' }, '正在使用'), row(me)] : null, wait.length ? [h('div', { class: 'sec warn' }, `等你處理（${wait.length}）`), wait.map((s) => row(s))] : null, done.length ? [h('div', { class: 'sec ok' }, `剛完成（${done.length}）`), done.map((s) => row(s))] : null) : '', ...rows.flatMap((s, i) => (!q && (i === 0 || groupOf(rows[i - 1]) !== groupOf(s)) ? [h('div', { class: 'sec' }, groupOf(s)), row(s)] : [row(s)])), ...(deep.length ? [h('div', { class: 'sec' }, '對話內容有提到'), ...deep.map((y) => row(y.s, y.x.snip, y.x))] : []), found.busy ? h('div', { class: 'sec' }, '正在找對話內容…') : q && !hit.length && !deep.length ? h('div', { class: 'sec' }, '找不到符合的對話') : !q && !state.sessions.length ? h('div', { class: 'sec' }, '還沒有對話，在右邊輸入就能開始') : '', rest > rows.length ? h('div', { class: 'more' }, `還有 ${rest - rows.length} 段，用搜尋找`) : ''); }
  for (const el of $('list').querySelectorAll('[data-act]')) { const s = state.sessions.find((x) => x.sid === el.dataset.act), t = s && `${base(s.cwd)}・${s.activity || '執行中'}`; if (t && el.textContent !== t) el.textContent = t; } // 只換字、不重畫，按到一半才不會落空
  popped.clear(); top.forEach((s) => popped.add(s.sid + s.status));
  const n = state.sessions.filter(busy).length, l3 = state.later ? `${n ? `還有 ${n} 段對話，做完會自動` : '準備'}${state.later === 'update' ? '更新' : '重新啟動'}` : '';
  if ($('later')._s !== l3) { $('later')._s = l3; $('later').hidden = !l3; $('later').replaceChildren(h('span', {}, l3), h('button', { class: 'ghost', onclick: () => later('') }, '取消')); }
  const U = state.update; $('update').hidden = !U; if (U && $('update')._v !== U.version) { $('update')._v = U.version; $('manup').href = U.url; $('manup').title = '下載後解壓縮，蓋過原本的資料夾，再點 start.cmd'; $('doup').title = `目前是 ${state.version}`; $('doup').textContent = `更新到 ${U.version}`; }
  const L = state.limits, s3 = JSON.stringify([L, Math.floor(Date.now() / 60000)]); if ($('limits')._s === s3) return; $('limits')._s = s3;
  if (!L.ts) return $('limits').replaceChildren(h('span', {}, '正在查剩餘額度…'));
  $('limits').replaceChildren(h('div', { class: 'lh' }, h('span', {}, '剩餘額度'), h('button', { class: 'ghost', title: `${ago(L.ts)}更新，點一下重新查`, 'aria-label': '重新查額度', onclick: () => act(() => post('/api/limits', {})) }, icon('refresh'))),
    ...L.items.map((x) => h('div', { class: x.left < 15 ? 'low' : x.left < 40 ? 'mid' : '' }, h('div', { class: 'lr' }, h('span', {}, x.label), h('b', {}, x.left + '%')), h('div', { class: 'bar' }, h('i', { style: `width:${x.left}%` })), h('span', {}, until(x.resets)))), L.note ? h('span', { class: 'all' }, L.note) : '', L.extra ? h('span', { class: 'all' }, L.extra) : '');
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
// 多選刪除
let picking = false; const picked = new Set();
$('multi').onclick = () => { picking = !picking; picked.clear(); drawSide(); };
function drawBulk(rows) {
  $('multi').textContent = picking ? '取消' : '多選'; const el = $('bulk'), can = rows.filter((s) => !busy(s)), all = can.length > 0 && can.every((s) => picked.has(s.sid)); el.hidden = !picking; if (!picking) return;
  el.replaceChildren(h('span', {}, `已選 ${picked.size} 段`), h('button', { onclick: () => { can.forEach((s) => (all ? picked.delete(s.sid) : picked.add(s.sid))); drawSide(); } }, all ? '全不選' : '全選'), h('button', { class: 'danger', disabled: !picked.size, onclick: removePicked }, '刪除'));
}
async function removePicked() {
  const ids = [...picked], bad = []; if (!(await confirmBox(`要刪除選取的 ${ids.length} 段對話嗎？會移到資源回收筒，終端機也會看不到。`, `刪除 ${ids.length} 段`))) return;
  picking = false; picked.clear(); drawSide();
  for (const [i, sid] of ids.entries()) { toast(`刪除中… ${i + 1} / ${ids.length}`); const s = state.sessions.find((x) => x.sid === sid); try { await post('/api/delete', { sid }); if (sel === sid) select(''); } catch (e) { bad.push(`「${clip(s ? s.title : sid, 24)}」${e.message}`); } }
  await load(); if (bad.length) tell(`刪了 ${ids.length - bad.length} 段，${bad.length} 段沒刪：${bad.slice(0, 5).join('；')}`); else toast(`已把 ${ids.length} 段移到資源回收筒`);
}
// 專案資料夾搬家了：選新位置，同一個舊位置的對話一起改
async function relink(s) {
  const p = await pickFolder(`「${base(s.cwd)}」搬到哪裡了？`, s.cwd.replace(/[\\/][^\\/]+[\\/]*$/, '')); if (!p) return;
  const same = state.sessions.filter((x) => x.gone && (x.cwd + '\\').toLowerCase().replace(/\//g, '\\').startsWith((s.cwd + '\\').toLowerCase().replace(/\//g, '\\'))).length;
  if (!(await confirmBox(`把 ${same} 段對話的資料夾從\n${s.cwd}\n改成\n${p}\n嗎？`, '改到新位置'))) return;
  toast('處理中，對話很長時要等一下…'); act(async () => { const r = await post('/api/relink', { sid: s.sid, cwd: p }); await load(); fetchChat(); if (r.skipped.length) tell(`改好 ${r.n} 段，${r.skipped.length} 段沒改：${r.skipped.slice(0, 5).join('；')}`); else toast(`改好了，${r.n} 段對話可以接續`); });
}
// 對話的更多操作（標題列 ⋯，或在左邊清單按右鍵）
function more(s, x, y) {
  popFrom = document.activeElement;
  document.querySelectorAll('.pop').forEach((p) => p.remove());
  const it = (t, fn, cls) => h('button', { class: cls, onclick: () => { p.remove(); fn(); } }, t), lab = (b) => act(async () => { await post('/api/label', { sid: s.sid, ...b }); load(); });
  const p = h('div', { class: 'pop' }, it(s.pin ? '取消釘選' : '釘選在最上面', () => lab({ pin: !s.pin })), it('改名…', async () => { const t = await confirmBox('對話名稱（清空就用回原本的）', '改名', s.title); if (t !== false) lab({ title: t }); }),
    it('匯出成檔案（Markdown）', () => h('a', { href: '/api/export?sid=' + encodeURIComponent(s.sid), download: '' }).click()),
    s.gone ? it('重新指定專案資料夾…', () => relink(s)) : it('開啟專案資料夾', () => act(() => post('/api/open', { sid: s.sid }))), it('複製「回終端機接續」的指令', () => copy(`cd "${s.cwd}"; claude --resume ${s.sid}`)),
    it('刪除…', async () => { if (await confirmBox(`要刪除「${clip(s.title, 40)}」嗎？會移到資源回收筒，終端機也會看不到這段對話。`, '刪除')) act(async () => { await post('/api/delete', { sid: s.sid }); if (sel === s.sid) select(''); toast('已移到資源回收筒'); load(); }); }, 'danger'));
  document.body.append(p); p.style.left = Math.max(6, Math.min(x, innerWidth - p.offsetWidth - 6)) + 'px'; p.style.top = Math.max(6, Math.min(y, innerHeight - p.offsetHeight - 6)) + 'px'; p.firstChild.focus();
}
// 從按鈕打開的選單：再按一次關掉；下面放不下就往上開
function openPop(from, cls, fill) {
  const old = document.querySelector('.pop'), again = old && old._from && old._from.id === from.id; document.querySelectorAll('.pop').forEach((p) => p.remove()); if (again) return null;
  popFrom = from; const p = h('div', { class: 'pop ' + cls }); p._from = from; fill(p, () => p.remove()); document.body.append(p); placePop(p); (p.querySelector('[aria-pressed=true]') || p.querySelector('button')).focus(); return p;
}
function placePop(p) {
  const r = p._from.getBoundingClientRect(), below = innerHeight - r.bottom - 12, above = r.top - 12; p.style.maxHeight = ''; const up = p.offsetHeight > below && above > below; p.style.maxHeight = (up ? above : below) + 'px';
  p.style.left = Math.max(6, Math.min(r.left, innerWidth - p.offsetWidth - 6)) + 'px'; p.style.top = up ? 'auto' : r.bottom + 4 + 'px'; p.style.bottom = up ? innerHeight - r.top + 4 + 'px' : 'auto';
}
// 選單：上下鍵移動，Esc 關掉後回到原本的地方
let popFrom = null;
document.addEventListener('keydown', (e) => {
  const p = document.querySelector('.pop'); if (!p) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const b = [...p.querySelectorAll('button, summary')].filter((x) => x.checkVisibility()), i = b.indexOf(document.activeElement); b[(i + (e.key === 'ArrowDown' ? 1 : b.length - 1) + (i < 0 && e.key === 'ArrowUp' ? 1 : 0)) % b.length].focus(); }
  else if (e.key === 'Escape') { e.preventDefault(); const f = popFrom && popFrom.isConnected ? popFrom : popFrom && popFrom.id ? $(popFrom.id) : null; (f || $('ta')).focus(); }
});
$('scrim').onclick = () => document.body.classList.remove('nav');
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.pop, .mdl')) document.querySelectorAll('.pop').forEach((p) => p.remove()); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { document.querySelectorAll('.pop').forEach((p) => p.remove()); document.body.classList.remove('nav'); } if (e.altKey && e.code === 'KeyN') { e.preventDefault(); $('new').click(); } });
const kilo = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : Math.round(n / 1000) + 'K');
async function compact() { if (busy(cur())) return toast('等它做完再壓縮'); if (await confirmBox('把前面的對話整理成摘要，之後每次回覆會比較省額度，但細節可能會少一些。整理本身會用一點額度。', '壓縮對話')) act(async () => { await post('/api/send', { sid: sel, text: '/compact' }); load(); }); }
const busy = (s) => !!(s && (s.status === 'working' || s.status === 'waiting'));
// 換授權、模型、思考程度：有對話就套用到那段，沒有就記成新對話的設定
async function setPref(k, v) {
  const s = cur(); if (!s) { fresh[k] = v; if (k === 'mode') store('newMode', v); if (k === 'effort') store('newEffort', v); return drawHead(); }
  await act(() => post('/api/pref', { sid: s.sid, [k]: v })); await load();
}
const effortsOf = (id) => { const lv = (state.models.find((x) => x.id === id) || {}).efforts; return state.efforts.filter((x) => !x.id || !lv || lv.includes(x.id)); }; // 有的模型沒有思考程度可以選，或少幾級
function modelMenu(from) { // 模型和思考程度放在同一個選單，選完不會關掉，可以接著選另一項
  const sid = sel; openPop(from, 'mm', (p) => {
  const fill = (focus) => {
    const c = cur() || fresh, open = !!p.querySelector('details[open]'), it = (k, x, v) => h('button', { type: 'button', 'data-v': k + x.id, 'aria-pressed': String(x.id === v), onclick: async () => { await setPref(k, x.id); if (p.isConnected && sel === sid) fill(k + x.id); else p.remove(); } }, x.id === v ? icon('check') : h('i', { class: 'ic' }), x.label);
    const now = state.models.filter((x) => x.latest !== false), old = state.models.filter((x) => x.latest === false), ef = effortsOf(c.model);
    if (!state.models.some((x) => x.id === c.model)) now.push({ id: c.model, label: c.model });
    p.replaceChildren(h('div', { class: 'sec' }, '模型'), ...now.map((x) => it('model', x, c.model)), old.length ? h('details', { open: open || old.some((x) => x.id === c.model) }, h('summary', {}, '指定版本'), old.map((x) => it('model', x, c.model))) : '',
      ...(ef.length > 1 ? [h('div', { class: 'sec' }, '思考程度'), h('div', { class: 'eff' }, ef.map((x) => h('button', { type: 'button', 'data-v': 'effort' + x.id, 'aria-pressed': String(x.id === c.effort), onclick: async () => { await setPref('effort', x.id); if (p.isConnected && sel === sid) fill('effort' + x.id); else p.remove(); } }, x.label.replace('思考：', '')))), h('small', {}, '越高想得越仔細，也越慢、越花額度')] : [h('small', {}, '這個模型不能調整思考程度')]));
    const b = [...p.querySelectorAll('button')].find((x) => x.dataset.v === focus); if (b) b.focus();
  };
  fill(); });
}
const MODE_NOTE = { default: '改檔案、跑指令前先問你', acceptEdits: '改檔案自己決定，其他先問你', plan: '只研究和寫計畫，你核准後才動手', auto: '自己判斷，有風險才問你' };
function modeMenu(from) {
  openPop(from, 'mm', (p, close) => {
    const now = (cur() || fresh).mode;
    p.append(h('div', { class: 'sec' }, '授權：動手前要不要先問你'), ...state.modes.map((x) => h('button', { type: 'button', class: 'two', 'aria-pressed': String(x.id === now), onclick: () => { close(); setPref('mode', x.id); $('ta').focus(); } }, x.id === now ? icon('check') : h('i', { class: 'ic' }), h('span', {}, x.label, h('small', {}, MODE_NOTE[x.id] || '')))));
  });
}
function drawHead() { // 上面是標題；授權、模型、長度放在輸入框裡，和要說的話在一起
  const s = cur(), p = s || fresh, sig = JSON.stringify([sel, s && [s.title, s.cwd, s.mode, s.model, s.effort, s.modelUsed, s.elsewhere, s.gone], fresh.mode, fresh.model, fresh.effort, state.models, s && chat && [chat.ctx, chat.win]]);
  if ($('head')._s === sig) return; $('head')._s = sig;
  const model = state.models.find((x) => x.id === p.model), eff = effortsOf(p.model).length > 1 && state.efforts.find((x) => x.id === p.effort), mode = state.modes.find((x) => x.id === p.mode), note = s && (s.gone ? '資料夾已不在，只能看紀錄' : s.elsewhere ? '正開在終端機' : '');
  $('head').replaceChildren(h('button', { class: 'ghost navb', title: '對話清單', 'aria-label': '打開對話清單', onclick: () => { document.body.classList.add('nav'); $('q').focus(); } }, icon('menu')),
    h('div', { class: 'ti' }, h('b', { title: s ? s.title : null }, s ? s.title : '新對話'), s ? h('div', { class: 'where' }, s.gone ? h('span', { title: s.cwd }, base(s.cwd)) : h('button', { class: 'ghost', title: '開啟資料夾：' + s.cwd, onclick: () => act(() => post('/api/open', { sid: s.sid })) }, icon('folder'), h('span', {}, base(s.cwd))), note ? h('small', {}, note) : '') : ''),
    s && s.gone ? h('button', { class: 'primary', onclick: () => relink(s) }, '資料夾搬家了？重新指定') : '',
    s ? h('button', { class: 'ghost', title: '更多操作', 'aria-label': '更多操作', onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); more(cur(), r.right - 210, r.bottom + 4); } }, icon('more')) : '');
  const long = s && !s.gone && chat && chat.ctx >= 1000, full = long && chat.win ? Math.round(chat.ctx / chat.win * 100) : 0;
  $('opts').replaceChildren(...(s && s.gone ? [] : [
    h('button', { id: 'omode', class: 'ghost mdl', title: '授權：動手前要不要先問你（Shift+Tab 切換）', 'aria-haspopup': 'true', onclick: (e) => modeMenu(e.currentTarget) }, icon('shield'), h('span', {}, mode ? mode.label : p.mode), icon('caret')),
    h('button', { id: 'omodel', class: 'ghost mdl', title: '換模型和思考程度' + (s && s.modelUsed ? '（上次用的是 ' + s.modelUsed + '）' : ''), 'aria-haspopup': 'true', onclick: (e) => modelMenu(e.currentTarget) }, h('span', {}, (model ? model.label : p.model) + (eff && eff.id ? '・' + eff.label : '')), icon('caret')),
    long ? h('button', { class: 'ctx ghost' + (chat.ctx > 200000 || full > 70 ? ' hot' : ''), title: `這段對話目前的長度：${chat.ctx.toLocaleString()} token${chat.win ? `，上限 ${kilo(chat.win)}` : ''}。越長，每次回覆用的額度越多。點一下可以壓縮`, onclick: compact }, `長度 ${kilo(chat.ctx)}${full ? `（${full}%）` : ''}`) : ''].filter(Boolean)));
}
function drawFoot() {
  const s = cur(), ta = $('ta'), d = draft(), b = busy(s), empty = !ta.value.trim() && !d.imgs.length && !d.files.length, stop = b && empty;
  ta.disabled = !!(s && s.gone); ta.placeholder = s && s.gone ? '資料夾已不在，只能看紀錄' : b ? '補充說明…（不用等它做完）' : !sel && fresh.cwd ? `交代要在 ${base(fresh.cwd)} 做的事…` : '輸入訊息…';
  $('send').classList.toggle('stop', stop); if ($('send')._i !== stop) { $('send')._i = stop; $('send').replaceChildren(icon(stop ? 'stop' : 'up')); $('send').setAttribute('aria-label', stop ? '叫停' : '送出'); } $('send').title = stop ? '叫停（Esc）' : '送出（Enter）'; $('send').disabled = empty && !stop;
}
function drawPend() {
  const mine = state.decisions.filter((d) => d.sid === sel), sig = mine.map((d) => d.id).join(), s = cur();
  if ($('pend')._s !== sig + sel) { $('pend')._s = sig + sel; pendAt = Date.now(); $('pend').replaceChildren(...mine.map(card)); if (mine.length) atEnd = true; }
  const td = (s && busy(s) && s.todos) || [], mark = { completed: 'check', in_progress: 'play' }, on = !!s && s.status === 'working', psig = JSON.stringify([sel, on, on && s.activity, td]);
  if ($('prog')._s !== psig) { // 沒變就不重畫，轉圈的動畫才不會一直從頭
    $('prog')._s = psig; const did = td.filter((t) => t.s === 'completed').length;
    $('prog').replaceChildren(...(on ? [h('div', { class: 'run' }, h('i', { class: 'spin' }), h('span', {}, s.activity || '執行中'), h('time', {}))] : []), ...(td.length ? [h('div', { class: 'sec' }, `進度 ${did} / ${td.length}`), h('ul', {}, td.map((t) => h('li', { class: t.s }, icon(mark[t.s] || 'ring'), h('span', {}, t.t))))] : []));
  }
  tick(); drawLatest(); toEnd();
}
// 這次做了多久：從你最後一句話開始算
function tick() {
  const el = document.querySelector('#prog .run time'), u = el && chat && chat.msgs.findLast((m) => m.r === 'u'), n = u && Math.floor((Date.now() - new Date(u.ts)) / 1000); if (!el) return;
  const t = !(n >= 0) ? '' : n < 60 ? `${n} 秒` : n < 3600 ? `${Math.floor(n / 60)} 分 ${n % 60} 秒` : `${Math.floor(n / 3600)} 小時 ${Math.floor(n % 3600 / 60)} 分`; if (el.textContent !== t) el.textContent = t;
}
setInterval(tick, 1000);
function draw() { if (!state) return; document.body.classList.toggle('fresh', !sel); drawSide(); drawHead(); if (!sel) drawMsgs(); drawFoot(); drawPend(); const n = state.decisions.length + unread.size; document.title = (n ? `(${n}) ` : '') + 'Claude Chat'; const u = JSON.stringify([...unread]); if (draw._u !== u) { draw._u = u; store('unread', u); } }
function chips() {
  const d = draft(), rm = (l, i) => h('button', { class: 'ghost', title: '移除', 'aria-label': '移除', onclick: () => { l.splice(i, 1); chips(); } }, icon('x'));
  $('chips').replaceChildren(...d.imgs.map((x, i) => h('div', { class: 'chip' }, h('img', { src: `data:${x.type};base64,${x.data}`, alt: '附圖' }), rm(d.imgs, i))), ...d.files.map((x, i) => h('div', { class: 'chip', title: x.name }, h('span', {}, x.name), rm(d.files, i)))); drawFoot();
}
function grow() { const ta = $('ta'); ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; } // 多 2px：放大字體時四捨五入才不會冒出捲軸
// 草稿：打到一半的字存在瀏覽器裡，關掉視窗再開還在（圖片和附檔不存）
let keepT; function keepDrafts() { clearTimeout(keepT); draft().text = $('ta').value; store('drafts', JSON.stringify([...drafts].map(([k, d]) => [k, pasteFull(d.text)]).filter(([, t]) => t.trim()).slice(-50))); }
try { for (const [k, t] of JSON.parse(localStorage.getItem('drafts') || '[]')) draft(k).text = isLong(t) ? fold(t) : t; } catch { /* 壞掉就不還原 */ }
addEventListener('pagehide', keepDrafts);
function select(sid, at) {
  document.body.classList.remove('nav');
  jump = at || null; lastKey = ''; below = false; if (window.Highlight) CSS.highlights.delete('hit');
  keepDrafts(); sel = sid; localStorage.setItem('sel', sid); unread.delete(sid); chat = null; limitN = 150; atEnd = true; $('msgs').replaceChildren(); $('partial').replaceChildren();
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
  sending = true; const body = { text, images: d.imgs, files: d.files, force }; if (from) body.sid = from; else Object.assign(body, { cwd: fresh.cwd, mode: fresh.mode, model: fresh.model, effort: fresh.effort });
  ta.value = ''; grow(); atEnd = true; drafts.set(from, { text: '', imgs: [], files: [] }); chips(); keepDrafts();
  try { const r = await post('/api/send', body); if (!from) { localStorage.setItem('cwd', fresh.cwd); await load(); if (sel === '') select(r.sid); } else load(); }
  catch (e) {
    const back = { text, imgs: d.imgs, files: d.files }; drafts.set(from, back); if (sel === from) { ta.value = text; grow(); chips(); } keepDrafts(); // 沒送成功：內容放回輸入框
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
  $('menu').replaceChildren(...items.map((x, i) => h('button', { role: 'option', tabindex: -1, onpointerdown: (e) => { e.preventDefault(); menu.i = i; pickMenu(); } }, h('b', {}, x.t), h('span', {}, x.d)))); markMenu(); $('menu').scrollIntoView({ block: 'nearest' });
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
$('ta').addEventListener('input', () => { grow(); drawFoot(); openMenu(); clearTimeout(keepT); keepT = setTimeout(keepDrafts, 400); });
$('ta').addEventListener('keydown', (e) => {
  const ta = e.target, s = cur(); if (e.isComposing || menuKey(e)) return;
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && recall(e.key === 'ArrowUp' ? 1 : -1)) return e.preventDefault();
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  else if (e.key === 'Escape' && busy(s)) { e.preventDefault(); stop(); }
  else if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); const l = state.modes, i = l.findIndex((x) => x.id === (s || fresh).mode); if (!(s && s.gone)) setPref('mode', l[(i + 1) % l.length].id); }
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
light(localStorage.getItem('light') === null ? matchMedia('(prefers-color-scheme: light)').matches : !!localStorage.getItem('light'));
// 關視窗就是結束程式：跟程式說一聲，它才不用等很久；還有對話在執行時，它會跳出視窗問要不要中斷
addEventListener('pagehide', () => { navigator.sendBeacon('/api/bye', new Blob(['{}'], { type: 'application/json' })); });
// 抓最新：先檢查所有專案，勾選後才更新。取消勾選的會記住，下次預設不勾
$('pull').onclick = async () => {
  const b = $('pull'); b.disabled = true; b.textContent = '檢查中…'; let list, accs, d;
  try { ({ list, accounts: accs } = await post('/api/pull', {})); } catch (e) { return tell('沒有檢查成功：' + e.message); } finally { b.disabled = false; b.replaceChildren(icon('pull'), '抓最新'); }
  let no = []; try { no = JSON.parse(localStorage.getItem('pullNo') || '[]'); } catch { /* 當作沒有 */ }
  const mark = { updated: 'check', same: 'check', skip: 'warn', error: 'x', none: 'minus' }, on = new Map(); // on：專案 → 有沒有勾
  const line = (x) => h('tr', { class: x.status, title: x.dir }, h('td', {}, icon(mark[x.status])), h('td', {}, x.name), h('td', {}, x.note));
  const go = h('button', { class: 'primary' }), close = h('button', { onclick: () => d.close() }), title = h('b', {}), body = h('div', { class: 'pl' });
  const ready = () => list.filter((x) => x.status === 'ready'), chosen = () => ready().filter((x) => on.get(x.dir));
  const count = () => { const n = chosen().length; go.hidden = !ready().length; go.disabled = !n; go.textContent = n ? `更新選取的 ${n} 個` : '更新'; };
  // 要登入的專案：選這台電腦登入過的帳號，或打開瀏覽器登入別的。say 是上一步的結果
  const signIn = (say) => {
    const need = list.filter((x) => x.login); if (!need.length) return null;
    const box = h('div', { class: 'lg', role: 'group', 'aria-label': '登入 GitHub' }), names = need.map((x) => x.name).join('、'), lock = (v) => { go.disabled = v || !chosen().length; body.querySelectorAll('.pk input').forEach((x) => { x.disabled = v; }); };
    const use = async (account) => {
      box.replaceChildren(h('p', {}, `正在用 ${account} 連線…`)); lock(true); let msg = '';
      try { const r = await post('/api/pull', { only: need.map((x) => x.dir), account }), got = new Map(r.list.map((x) => [x.dir, x])); list = list.map((x) => got.get(x.dir) || x); if (r.accounts && r.accounts.length) accs = r.accounts; const bad = r.list.filter((x) => x.login); if (bad.length) msg = (bad.length < need.length ? `${need.length - bad.length} 個連上了。剩下的：` : '') + bad[0].note + '。'; } catch (e) { msg = e.message; }
      if (d.isConnected) show(msg);
    };
    const add = async () => {
      const stop = new AbortController(), end = () => stop.abort(); d.addEventListener('close', end); lock(true);
      box.replaceChildren(h('p', {}, '已經打開瀏覽器，請在那裡登入 GitHub。登入好會自動繼續。'), h('div', { class: 'acts' }, h('button', { onclick: end }, '取消登入'))); box.querySelector('button').focus();
      let r, msg = ''; try { r = await post('/api/login', {}, stop.signal); accs = r.accounts; msg = '登入好了，請選要用的帳號。'; } catch (e) { msg = stop.signal.aborted ? '' : e.message; }
      d.removeEventListener('close', end); if (!d.isConnected) return; if (r && r.added.length === 1) return use(r.added[0]); show(msg);
    };
    const mine = (x) => need.some((n) => (n.owner || '').toLowerCase() === x.toLowerCase()), sorted = [...(accs || [])].sort((x, y) => mine(y) - mine(x)); // 和專案同名的帳號最可能對，排前面
    box.append(...[say ? h('p', { class: 'say', role: 'status' }, say) : null, h('p', {}, h('b', {}, names), !accs ? ' 連不上 GitHub，這台電腦也找不到 Git 的登入工具。請更新 Git for Windows 再試。' : sorted.length ? ' 要用哪個 GitHub 帳號？' : ' 要先登入 GitHub。'), accs ? h('div', { class: 'acts' }, sorted.map((x) => h('button', { onclick: () => use(x) }, x)), h('button', { onclick: add }, sorted.length ? '登入其他帳號…' : '登入 GitHub…')) : null, sorted.length ? h('small', {}, '連得上才會記住，以後不用再選。') : null].filter(Boolean));
    return box;
  };
  const show = (say) => {
    const now = ready(), other = list.filter((x) => x.status !== 'ready'); for (const x of now) if (!on.has(x.dir)) on.set(x.dir, !x.big && !no.includes(x.dir));
    title.textContent = now.length ? `${now.length} 個專案有新版，要更新哪些？` : '沒有可以更新的專案'; close.textContent = now.length ? '先不要' : '知道了';
    const box = signIn(say);
    body.replaceChildren(...(box ? [box] : []), ...now.map((x) => h('label', { class: 'pk', title: x.dir }, h('input', { type: 'checkbox', checked: on.get(x.dir), onchange: (e) => { on.set(x.dir, e.target.checked); count(); } }), h('span', {}, h('b', {}, x.name), x.from ? h('small', {}, '　來源 ' + x.from) : null, h('small', { class: x.big ? 'big' : '' }, x.note + (x.big ? '，更新很大，確定需要再勾' : '')), h('small', {}, '最新：' + x.last)))),
      ...(other.length ? [h('details', { open: !now.length || other.some((x) => x.status === 'error' || x.status === 'skip') }, h('summary', {}, `其他 ${other.length} 個專案`), h('table', {}, other.map(line)))] : [])); count(); if (d && d.isConnected) (body.querySelector('.lg button') || (go.hidden || go.disabled ? close : go)).focus(); // 重畫後焦點要接回來
  };
  go.onclick = async () => {
    const pick = chosen(), all = ready(), seen = all.map((x) => x.dir); store('pullNo', JSON.stringify([...no.filter((p) => !seen.includes(p)), ...all.filter((x) => !pick.includes(x) && !x.big).map((x) => x.dir)]));
    go.disabled = close.disabled = true; body.querySelectorAll('input, .lg button').forEach((x) => { x.disabled = true; }); go.textContent = '更新中…';
    try { const r = (await post('/api/pull', { only: pick.map((x) => x.dir) })).list, ok = r.filter((x) => x.status === 'updated').length; title.textContent = ok === r.length ? `更新好了，共 ${ok} 個專案` : `更新了 ${ok} 個，${r.length - ok} 個沒有更新`; body.replaceChildren(h('table', {}, r.map(line))); go.remove(); if (r.some((x) => x.self)) close.before(h('button', { class: 'primary', onclick: () => { d.close(); restart(); } }, '重新啟動 Claude Chat')); close.textContent = '知道了'; }
    catch (e) { title.textContent = '沒有更新成功：' + e.message; go.remove(); close.textContent = '知道了'; }
    close.disabled = false;
  };
  d = h('dialog', { class: 'pulls' }, title, body, h('div', { class: 'row' }, close, go)); show();
  d.addEventListener('cancel', (e) => { if (close.disabled) e.preventDefault(); }); d.addEventListener('close', () => d.remove()); document.body.append(d); d.showModal();
};
const later = (kind) => act(async () => { await post('/api/later', { kind }); await load(); });
async function restart() {
  const n = state ? state.sessions.filter(busy).length : 0;
  if (n) { const v = await choose(`還有 ${n} 段對話在執行。可以等它們都做完再自動重新啟動，現在就重新啟動會中斷它們。`, [['取消', ''], ['現在就重新啟動', 'now', 'danger'], ['做完再重新啟動', 'later', 'primary']]); if (v === 'later') return later('restart'); if (!v) return; }
  else if (!(await confirmBox('要重新啟動 Claude Chat 嗎？對話紀錄都會留著。', '重新啟動'))) return;
  act(async () => {
    const { pid } = await post('/api/restart', { force: true }); await comeBack(pid);
  });
}
async function comeBack(pid) { // 等新的程式起來，再重新載入畫面
  es.close(); toast('重新啟動中…');
  for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 300)); try { const s = await (await fetch('/api/state')).json(); if (s.pid !== pid) return location.reload(); } catch { /* 還沒起來 */ } }
  throw new Error('重新啟動沒有成功，請關掉視窗，再點一次 start.cmd');
}
$('doup').onclick = async () => {
  const n = state.sessions.filter(busy).length;
  if (n) { if (await confirmBox(`還有 ${n} 段對話在執行。要等它們都做完，再自動更新到 ${state.update.version} 嗎？`, '做完再更新')) later('update'); return; }
  if (!(await confirmBox(`要更新到 ${state.update.version} 嗎？會自動下載、換好再重新啟動，對話和設定都會留著。`, '更新'))) return;
  $('doup').disabled = true; $('doup').textContent = '更新中，請等一下…';
  try { const { pid } = await post('/api/update', {}); await comeBack(pid); } catch (e) { $('doup').disabled = false; $('update')._v = ''; draw(); tell(e.message); }
};
// 字體大小：只放大對話、清單和輸入框
const zoomTo = (z) => { z = Math.min(160, Math.max(80, z)); document.documentElement.style.setProperty('--z', z / 100); store('zoom', z); grow(); return z; }; let zoomNow = zoomTo(Number(localStorage.getItem('zoom')) || 100);
$('set').onclick = (e) => openPop(e.currentTarget, 'mm', (p, close) => {
  const size = h('button', { type: 'button', title: '回到 100%', onclick: () => set(100) }, zoomNow + '%'), set = (z) => { zoomNow = zoomTo(z); size.textContent = zoomNow + '%'; };
  const looks = [['淺色', true], ['深色', false]].map(([t, on]) => h('button', { type: 'button', onclick: () => { light(on); mark(); } }, t)), mark = () => looks.forEach((b, i) => b.setAttribute('aria-pressed', String((i === 0) === document.documentElement.classList.contains('light')))); mark();
  p.append(h('div', { class: 'sec' }, '字體大小'), h('div', { class: 'eff' }, h('button', { type: 'button', 'aria-label': '縮小', onclick: () => set(zoomNow - 10) }, 'A−'), size, h('button', { type: 'button', 'aria-label': '放大', onclick: () => set(zoomNow + 10) }, 'A＋')),
    h('div', { class: 'sec' }, '畫面'), h('div', { class: 'eff' }, looks), h('hr', {}),
    h('button', { type: 'button', onclick: () => { close(); help(); } }, icon('keys'), '快捷鍵'), h('button', { type: 'button', onclick: () => { close(); restart(); } }, icon('refresh'), '重新啟動'), h('small', {}, 'Claude Chat ' + ((state && state.version) || '')));
});
// 快捷鍵說明
const KEYS = [['Enter', '送出'], ['Shift+Enter', '換行'], ['/', '選指令'], ['@', '選專案裡的檔案'], ['↑ / ↓', '叫回之前說過的話（輸入框是空的時候）'], ['Shift+Tab', '切換授權'], ['Esc', '叫停'], ['Alt+N', '開新對話'], ['Ctrl+K', '找對話'], ['Alt+Y', '批准'], ['Alt+A', '批准，以後同類不用問'], ['Alt+X', '拒絕'], ['Ctrl+V', '貼上文字、圖片或檔案'], ['?', '打開這份說明（游標不在輸入框時）']];
function help() { const d = h('dialog', { onclick: (e) => { if (e.target === d) d.close(); } }, h('b', {}, '快捷鍵'), h('table', { class: 'keys' }, KEYS.map(([k, t]) => h('tr', {}, h('td', {}, h('kbd', {}, k)), h('td', {}, t)))), h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => d.close() }, '關閉'))); d.addEventListener('close', () => d.remove()); document.body.append(d); d.showModal(); }
$('help').onclick = help;
document.addEventListener('keydown', (e) => { if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'KeyK' && !document.querySelector('dialog[open]')) { e.preventDefault(); if (matchMedia('(max-width: 760px)').matches) document.body.classList.add('nav'); $('q').focus(); $('q').select(); } });
document.addEventListener('keydown', (e) => { if (e.key === '?' && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && !document.querySelector('dialog[open]')) { e.preventDefault(); help(); } });

// ---------- 即時更新 ----------
let loading = null, again = false;
function load() { if (loading) { again = true; return loading; } loading = (async () => { try { do { again = false; const r = await fetch('/api/state'); if (r.ok) state = await r.json(); } while (again); if (renewed()) return; if (sel && !cur()) { sel = ''; chat = null; } draw(); } catch { /* 斷線：等重新連上 */ } finally { loading = null; } })(); return loading; }
// 程式自己重新啟動過了：畫面也換成新的。有還沒送出的圖片、附檔，或對話框開著時先等一下，免得弄丟
let firstPid = 0;
function renewed() {
  if (!firstPid) firstPid = state.pid; if (firstPid === state.pid || document.querySelector('dialog[open]') || sending || [...drafts.values()].some((d) => d.imgs.length || d.files.length)) return false;
  location.reload(); return true;
}
$('ta').value = draft().text; grow();
const es = new EventSource('/api/events');
es.onopen = () => { load().then(() => { fetchChat(); if (!sel) drawMsgs(); }); };
es.onerror = () => { if (es.readyState !== 1) toast('連線中斷，正在重新連線…'); };
es.onmessage = (ev) => {
  const e = JSON.parse(ev.data);
  if (e.t === 'state') load(); else if (e.t === 'say') tell(e.text);
  else if (e.t === 'delta') { if (e.sid === sel && chat) { chat.partial += e.text; drawPartial(); } }
  else if (e.t === 'msg') { if (e.sid === sel) fetchChat(); }
  else if (e.t === 'note' && (e.sid !== sel || !document.hasFocus())) {
    unread.add(e.sid); const s = state && state.sessions.find((x) => x.sid === e.sid);
    if (!document.hasFocus() && 'Notification' in window && Notification.permission === 'granted') { const n = new Notification(s ? clip(s.title, 40) : 'Claude Chat', { body: e.text, tag: e.sid, icon: 'icon.svg' }); n.onclick = () => { window.focus(); select(e.sid); n.close(); }; }
    if (e.sid !== sel && !(e.done && $('toast')._ask && $('toast').classList.contains('show'))) { toast(`${s ? clip(s.title, 20) : '對話'}：${e.text}`, e.sid); $('toast')._ask = !e.done; } draw(); } // 「等你批准」的提示還在時，不被「回覆好了」蓋掉（清單上都看得到）
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
addEventListener('focus', () => { if (unread.delete(sel)) draw(); });
setInterval(() => { if (!document.hidden) load(); }, 15000); // 終端機那邊的新對話
if (location.hash === '#update') { history.replaceState(null, '', '/'); toast('有新版：還有對話在執行，先不更換。做完後再點一次 start.cmd'); }
