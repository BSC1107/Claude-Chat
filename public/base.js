'use strict';
// 共用的小工具：建立畫面元件、圖示、提示、對話框、連線
const $ = (id) => document.getElementById(id);
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(3)) if (kid != null && kid !== false && kid !== '') el.append(kid);
  return el;
}
// 圖示：同一套線條，跟著文字顏色走
const ICONS = {
  gear: '<path d="M6.8 3.2L7 1.6L9 1.6L9.2 3.2L10.5 3.8L11.9 2.8L13.2 4.1L12.2 5.5L12.8 6.8L14.4 7L14.4 9L12.8 9.2L12.2 10.5L13.2 11.9L11.9 13.2L10.5 12.2L9.2 12.8L9 14.4L7 14.4L6.8 12.8L5.5 12.2L4.1 13.2L2.8 11.9L3.8 10.5L3.2 9.2L1.6 9L1.6 7L3.2 6.8L3.8 5.5L2.8 4.1L4.1 2.8L5.5 3.8Z"/><circle cx="8" cy="8" r="2"/>',
  find: '<circle cx="7" cy="7" r="4.25"/><path d="m10.2 10.2 3.3 3.3"/>',
  shield: '<path d="M8 2 3.5 3.8v3.7c0 3 1.9 5.2 4.5 6.5 2.6-1.3 4.5-3.5 4.5-6.5V3.8z"/>',
  keys: '<rect x="1.5" y="4" width="13" height="8.5" rx="1.5"/><path d="M4.5 7h.01M8 7h.01M11.5 7h.01M5.5 9.8h5"/>',
  desk: '<rect x="2" y="3" width="12" height="8" rx="1.5"/><path d="M8 11v2.5M5.5 13.5h5"/>',
  pull: '<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/>',
  warn: '<path d="M8 3v6.5M8 12.8v.1"/>',
  minus: '<path d="M4 8h8"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  up: '<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/>',
  down: '<path d="M8 3v10M3.5 8.5 8 13l4.5-4.5"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/>',
  x: '<path d="m4 4 8 8M12 4l-8 8"/>',
  more: '<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" stroke-width="2.4"/>',
  menu: '<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.5-3.5L13 6M13 2.5V6H9.5"/>',
  pin: '<path d="M6 2.5h4M6.5 2.5v4L4.5 9.5h7l-2-3v-4M8 9.5v4"/>',
  folder: '<path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>',
  sun: '<circle cx="8" cy="8" r="2.75"/><path d="M8 1.5v1M8 13.5v1M1.5 8h1M13.5 8h1M3.4 3.4l.7.7M11.9 11.9l.7.7M12.6 3.4l-.7.7M4.1 11.9l-.7.7"/>',
  moon: '<path d="M13.5 9.5A5.75 5.75 0 0 1 6.5 2.5a5.75 5.75 0 1 0 7 7z"/>',
  caret: '<path d="m4.5 6.5 3.5 3.5 3.5-3.5"/>',
  check: '<path d="m3 8.5 3.5 3.5L13 4.5"/>',
  play: '<path d="M5.5 3.5 12 8l-6.5 4.5z" fill="currentColor"/>',
  ring: '<circle cx="8" cy="8" r="4.5"/>',
};
function icon(name) {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return t.content.firstChild;
}
document.querySelectorAll('[data-icon]').forEach((x) => x.replaceWith(icon(x.dataset.icon)));
let state = null,
  sel = localStorage.getItem('sel') || '',
  chat = null,
  limitN = 150,
  toastT;
const drafts = new Map(),
  unread = new Set(),
  openSteps = new Set();
try {
  for (const x of JSON.parse(localStorage.getItem('unread') || '[]')) unread.add(x);
} catch {
  /* 當作都看過了 */
} // 剛完成、還沒看的：重新啟動後還在
const draft = (k = sel) => {
  if (!drafts.has(k)) drafts.set(k, { text: '', imgs: [], files: [] });
  return drafts.get(k);
};
const cur = () => state && state.sessions.find((s) => s.sid === sel);
const fresh = {
  cwd: localStorage.getItem('cwd') || '',
  mode: localStorage.getItem('newMode') || 'auto',
  model: 'opus',
  effort: localStorage.getItem('newEffort') || '',
}; // 新對話的設定
const base = (p) =>
  String(p || '')
    .split(/[\\/]/)
    .filter(Boolean)
    .pop() || p;
const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
const clock = (ts) => {
  const d = new Date(ts);
  if (!ts || isNaN(d)) return '';
  const t = d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
  return d.toDateString() === new Date().toDateString() ? t : `${d.getMonth() + 1}/${d.getDate()} ${t}`;
};
const store = (k, v) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* 空間滿了：不影響使用 */
  }
};
// 提示。給了 sid 就可以點：直接到那段對話，也留久一點
function toast(t, sid) {
  if (sid && document.body.classList.contains('nav')) return; // 清單正打開著，上面就看得到
  const el = $('toast'),
    hide = () => {
      el.classList.remove('show');
      clearTimeout(toastT);
      toastT = setTimeout(() => el.matches(':popover-open') && el.hidePopover(), 200);
    };
  el.replaceChildren(h('span', {}, t), sid ? h('button', { type: 'button' }, '前往') : '');
  el.onclick = sid
    ? () => {
        hide();
        select(sid);
      }
    : null;
  toast.done = (only) => sid && (!only || only === sid) && hide(); // 已經去看了就收起來，不擋住內容
  el.classList.toggle('go', !!sid);
  el._ask = false;
  if (el.matches(':popover-open')) el.hidePopover();
  el.showPopover();
  el.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(hide, sid ? 9000 : 4200); // popover：對話框開著時也看得到
}
function ago(ts) {
  const m = Math.floor((Date.now() - ts) / 60000);
  return m < 1
    ? '剛剛'
    : m < 60
      ? m + ' 分鐘前'
      : m < 1440
        ? Math.floor(m / 60) + ' 小時前'
        : m < 43200
          ? Math.floor(m / 1440) + ' 天前'
          : new Date(ts).toLocaleDateString('zh-TW');
}
// input 有給：可以輸入文字，回傳輸入的字（取消是 false）
function confirmBox(text, okText, input) {
  return new Promise((res) => {
    let v = false;
    const inp = input === undefined ? null : h('input', { type: 'text', value: input, 'aria-label': text }),
      yes = () => {
        v = inp ? inp.value : true;
        d.close();
      };
    const d = h(
      'dialog',
      {},
      h('p', {}, text),
      inp,
      h(
        'div',
        { class: 'row' },
        h('button', { onclick: () => d.close() }, '取消'),
        h('button', { class: /^刪除/.test(okText) ? 'primary del' : 'primary', onclick: yes }, okText),
      ),
    );
    if (inp)
      inp.onkeydown = (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          yes();
        }
      };
    d.addEventListener('close', () => {
      d.remove();
      res(v);
    });
    document.body.append(d);
    d.showModal();
  });
}

// 幾個選項選一個：[文字, 值, 樣式]；按 Esc 是空的
const choose = (text, list) =>
  new Promise((res) => {
    let v = '';
    const d = h(
      'dialog',
      { class: 'ask3' },
      h('p', {}, text),
      h(
        'div',
        { class: 'row' },
        list.map(([t, x, cls]) =>
          h(
            'button',
            {
              class: cls,
              onclick: () => {
                v = x;
                d.close();
              },
            },
            t,
          ),
        ),
      ),
    );
    d.addEventListener('close', () => {
      d.remove();
      res(v);
    });
    document.body.append(d);
    d.showModal();
    (d.querySelector('.primary') || d.querySelector('button')).focus();
  });
const tell = (text) =>
  new Promise((res) => {
    const d = h(
      'dialog',
      {},
      h('p', {}, text),
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => d.close() }, '知道了')),
    );
    d.addEventListener('close', () => {
      d.remove();
      res();
    });
    document.body.append(d);
    d.showModal();
  }); // 比較長、需要看清楚的說明
// 選資料夾：回傳路徑，取消是空字串
function pickFolder(title, start) {
  return new Promise((res) => {
    let at = '',
      out = '',
      n = 0;
    const where = h('input', {
        type: 'text',
        'aria-label': '目前位置',
        spellcheck: 'false',
        placeholder: '也可以直接貼上路徑，按 Enter 前往',
      }),
      list = h('div', { class: 'dirs' }),
      up = h('button', { type: 'button' }, icon('up'), '上一層'),
      ok = h(
        'button',
        {
          class: 'primary',
          type: 'button',
          onclick: () => {
            out = at;
            d.close();
          },
        },
        '選這個資料夾',
      );
    const go = async (p) => {
      const k = ++n;
      let j;
      try {
        j = await post('/api/dirs', { path: p });
      } catch (e) {
        return toast(e.message);
      }
      if (k !== n) return;
      at = j.path;
      where.value = at;
      ok.disabled = !at;
      up.disabled = j.parent === null;
      up.onclick = () => go(j.parent);
      list.replaceChildren(
        ...(j.dirs.length
          ? j.dirs.map((x) => h('button', { type: 'button', onclick: () => go(x.path) }, icon('folder'), x.name))
          : [h('p', {}, j.error || '裡面沒有其他資料夾')]),
      );
      list.scrollTop = 0;
    };
    where.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        go(where.value.trim().replace(/^"|"$/g, ''));
      }
    };
    const d = h(
      'dialog',
      { class: 'pick' },
      h('b', {}, title),
      h('div', { class: 'row' }, up, where),
      list,
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => d.close() }, '取消'), ok),
    );
    d.addEventListener('close', () => {
      d.remove();
      res(out);
    });
    document.body.append(d);
    d.showModal();
    go(start || '');
  });
}

// ---------- 長文字貼上自動縮小 ----------
// 超過 10 行或 700 字就收成「［貼上文字 #1：120 行・3400 字］」；送出時（post）換回全文。點兩下展開、Backspace 整段刪除
const PASTE = { store: new Map(), n: 0, re: /［貼上文字 #(\d+)：[^］]*］/g };
const pasteFull = (v) =>
  typeof v === 'string' && PASTE.store.size ? v.replace(PASTE.re, (m, id) => (PASTE.store.has(+id) ? PASTE.store.get(+id) : m)) : v;
const isLong = (t) => t.length > 700 || t.split('\n').length > 10;
function fold(t) {
  const id = ++PASTE.n;
  PASTE.store.set(id, t);
  return `［貼上文字 #${id}：${t.split('\n').length} 行・${t.length} 字］`;
}
function pasteAt(ta, pos, before) {
  for (const m of ta.value.matchAll(PASTE.re)) {
    const e = m.index + m[0].length;
    if (PASTE.store.has(+m[1]) && (before ? e === pos : m.index <= pos && pos <= e)) return { s: m.index, e, id: +m[1] };
  }
  return null;
}
$('ta').addEventListener('paste', (e) => {
  const cd = e.clipboardData;
  if (!cd) return;
  if (cd.files.length) {
    e.preventDefault();
    return addFiles(cd.files);
  }
  const text = cd.getData('text/plain').replace(/\r\n?/g, '\n').trimEnd();
  if (!isLong(text)) return;
  e.preventDefault();
  document.execCommand('insertText', false, fold(text)); // 這樣才能按 Ctrl+Z 復原
  if (!PASTE.told) {
    PASTE.told = true;
    toast('文字較長，已縮成一小段，送出時會是全文。點兩下可以展開');
  }
});
$('ta').addEventListener('dblclick', (e) => {
  const ta = e.target,
    r = pasteAt(ta, ta.selectionStart);
  if (r) {
    ta.setSelectionRange(r.s, r.e);
    document.execCommand('insertText', false, PASTE.store.get(r.id));
  }
});

// 程式每次啟動都會換鑰匙；畫面還沒換新時（例如有圖片還沒送出），先拿新的再送一次
const keyIn = (doc) => doc.querySelector('meta[name="chat-key"]')?.content || '';
let chatKey = keyIn(document);
const TAB = crypto.randomUUID(); // 這個視窗的編號：關掉時告訴程式是哪一個
async function post(url, body, signal) {
  const send = () =>
    fetch(url, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', 'X-Chat-Key': chatKey },
      body: JSON.stringify(body, (k, v) => pasteFull(v)),
    });
  // 送訊息：換網路、VPN 斷線時，瀏覽器可能收不到回應，其實已經送到了。帶著同一個編號再試，程式只會收一次
  const again = url === '/api/send' ? [300, 1000] : [];
  if (again.length) body = { ...body, once: crypto.randomUUID() };
  let r, j;
  for (let i = 0; !j; i++) {
    try {
      r = await send();
      if (r.status === 403) {
        chatKey = keyIn(new DOMParser().parseFromString(await (await fetch('/')).text(), 'text/html'));
        r = await send();
      }
      j = again.length ? await r.json() : await r.json().catch(() => ({}));
    } catch {
      if (i >= again.length) throw new Error('連不上 Claude Chat，請重新執行 start.cmd');
      await new Promise((ok) => setTimeout(ok, again[i]));
    }
  }
  if (!r.ok) throw Object.assign(new Error(j.error || '操作失敗'), j);
  return j;
}
const act = async (fn) => {
  try {
    await fn();
  } catch (e) {
    toast(e.message);
  }
};
