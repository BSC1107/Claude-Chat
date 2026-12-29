'use strict';
// 標題、輸入框：授權和模型、草稿、附檔、/ 指令、@ 檔案、送出
const kilo = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : Math.round(n / 1000) + 'K');
async function compact() {
  if (busy(cur())) return toast('等它做完再壓縮');
  if (await confirmBox('把前面的對話整理成摘要，之後每次回覆會比較省額度，但細節可能會少一些。整理本身會用一點額度。', '壓縮對話'))
    act(async () => {
      await post('/api/send', { sid: sel, text: '/compact' });
      load();
    });
}
const busy = (s) => !!(s && (s.status === 'working' || s.status === 'waiting'));
const active = (s) => busy(s) || !!(s && s.background && s.background.length); // 也算上回覆完了、還在背景跑的工作
// 換授權、模型、思考程度：有對話就套用到那段，沒有就記成新對話的設定
async function setPref(k, v) {
  const s = cur();
  if (!s) {
    fresh[k] = v;
    if (k === 'mode') store('newMode', v);
    if (k === 'effort') store('newEffort', v);
    return drawHead();
  }
  s[k] = v; // 畫面先換，連按 Shift+Tab 才會一直往下切；沒換成功的話 load() 會改回來
  drawHead();
  await act(() => post('/api/pref', { sid: s.sid, [k]: v }));
  await load();
}
const effortsOf = (id) => {
  const lv = (state.models.find((x) => x.id === id) || {}).efforts;
  return state.efforts.filter((x) => !x.id || !lv || lv.includes(x.id));
}; // 有的模型沒有思考程度可以選，或少幾級
function modelMenu(from) {
  // 模型和思考程度放在同一個選單，選完不會關掉，可以接著選另一項
  const sid = sel;
  openPop(from, 'mm', (p) => {
    const fill = (focus) => {
      const c = cur() || fresh,
        open = !!p.querySelector('details[open]'),
        it = (k, x, v) =>
          h(
            'button',
            {
              type: 'button',
              'data-v': k + x.id,
              'aria-pressed': String(x.id === v),
              onclick: async () => {
                await setPref(k, x.id);
                if (p.isConnected && sel === sid) fill(k + x.id);
                else p.remove();
              },
            },
            x.id === v ? icon('check') : h('i', { class: 'ic' }),
            x.label,
          );
      const now = state.models.filter((x) => x.latest !== false),
        old = state.models.filter((x) => x.latest === false),
        ef = effortsOf(c.model);
      if (!state.models.some((x) => x.id === c.model)) now.push({ id: c.model, label: c.model });
      p.replaceChildren(
        h('div', { class: 'sec' }, '模型'),
        ...now.map((x) => it('model', x, c.model)),
        old.length
          ? h(
              'details',
              { open: open || old.some((x) => x.id === c.model) },
              h('summary', {}, '指定版本'),
              old.map((x) => it('model', x, c.model)),
            )
          : '',
        ...(ef.length > 1
          ? [
              h('div', { class: 'sec' }, '思考程度'),
              h(
                'div',
                { class: 'eff' },
                ef.map((x) =>
                  h(
                    'button',
                    {
                      type: 'button',
                      'data-v': 'effort' + x.id,
                      'aria-pressed': String(x.id === c.effort),
                      onclick: async () => {
                        await setPref('effort', x.id);
                        if (p.isConnected && sel === sid) fill('effort' + x.id);
                        else p.remove();
                      },
                    },
                    x.label.replace('思考：', ''),
                  ),
                ),
              ),
              h('small', {}, '越高想得越仔細，也越慢、越花額度'),
            ]
          : [h('small', {}, '這個模型不能調整思考程度')]),
      );
      const b = [...p.querySelectorAll('button')].find((x) => x.dataset.v === focus);
      if (b) b.focus();
    };
    fill();
  });
}
const MODE_NOTE = {
  default: '改檔案、跑指令前先問你',
  acceptEdits: '改檔案自己決定，其他先問你',
  plan: '只研究和寫計畫，你核准後才動手',
  auto: '自己判斷，有風險才問你',
};
function modeMenu(from) {
  openPop(from, 'mm', (p, close) => {
    const now = (cur() || fresh).mode;
    p.append(
      h('div', { class: 'sec' }, '授權：動手前要不要先問你'),
      ...state.modes.map((x) =>
        h(
          'button',
          {
            type: 'button',
            class: 'two',
            'aria-pressed': String(x.id === now),
            onclick: () => {
              close();
              setPref('mode', x.id);
              $('ta').focus();
            },
          },
          x.id === now ? icon('check') : h('i', { class: 'ic' }),
          h('span', {}, x.label, h('small', {}, MODE_NOTE[x.id] || '')),
        ),
      ),
    );
  });
}
function drawHead() {
  // 上面是標題；授權、模型、長度放在輸入框裡，和要說的話在一起
  const s = cur(),
    p = s || fresh,
    sig = JSON.stringify([
      sel,
      s && [s.title, s.cwd, s.mode, s.model, s.effort, s.modelUsed, s.elsewhere, s.gone],
      fresh.mode,
      fresh.model,
      fresh.effort,
      state.models,
      s && chat && [chat.ctx, chat.win],
    ]);
  if ($('head')._s === sig) return;
  $('head')._s = sig;
  document.body.classList.toggle('lost', !!(s && s.gone)); // 標題列有「重新指定」，提示要讓開
  const model = state.models.find((x) => x.id === p.model),
    eff = effortsOf(p.model).length > 1 && state.efforts.find((x) => x.id === p.effort),
    mode = state.modes.find((x) => x.id === p.mode),
    note =
      s &&
      (s.gone ? (/^\\\\/.test(s.cwd) ? '連不到網路資料夾，只能看紀錄' : '資料夾已不在，只能看紀錄') : s.elsewhere ? '正開在終端機' : '');
  $('head').replaceChildren(
    h(
      'button',
      {
        class: 'ghost navb',
        title: '對話清單',
        'aria-label': '打開對話清單',
        onclick: () => {
          document.body.classList.add('nav');
          toast.done?.(); // 清單上都看得到，提示不要蓋在上面
          $('q').focus();
        },
      },
      icon('menu'),
    ),
    h(
      'div',
      { class: 'ti' },
      h('b', { title: s ? s.title : null }, s ? s.title : '新對話'),
      s
        ? h(
            'div',
            { class: 'where' },
            s.gone
              ? h('span', { title: s.cwd }, base(s.cwd))
              : h(
                  'button',
                  { class: 'ghost', title: '開啟資料夾：' + s.cwd, onclick: () => act(() => post('/api/open', { sid: s.sid })) },
                  icon('folder'),
                  h('span', {}, base(s.cwd)),
                ),
            note ? h('small', {}, note) : '',
          )
        : '',
    ),
    s && s.gone ? h('button', { class: 'primary', onclick: () => relink(s) }, '資料夾搬家了？重新指定') : '',
    s
      ? h(
          'button',
          {
            class: 'ghost ib',
            title: '更多操作',
            'aria-label': '更多操作',
            onclick: (e) => {
              const r = e.currentTarget.getBoundingClientRect();
              more(cur(), r.right - 210, r.bottom + 4);
            },
          },
          icon('more'),
        )
      : '',
  );
  const long = s && !s.gone && chat && chat.ctx >= 1000,
    full = long && chat.win ? Math.round((chat.ctx / chat.win) * 100) : 0;
  $('opts').replaceChildren(
    ...(s && s.gone
      ? []
      : [
          h(
            'button',
            {
              id: 'omode',
              class: 'ghost mdl',
              title: '授權：動手前要不要先問你（Shift+Tab 切換）',
              'aria-haspopup': 'true',
              onclick: (e) => modeMenu(e.currentTarget),
            },
            icon('shield'),
            h('span', {}, mode ? mode.label : p.mode),
            icon('caret'),
          ),
          h(
            'button',
            {
              id: 'omodel',
              class: 'ghost mdl',
              title: '換模型和思考程度' + (s && s.modelUsed ? '（上次用的是 ' + s.modelUsed + '）' : ''),
              'aria-haspopup': 'true',
              onclick: (e) => modelMenu(e.currentTarget),
            },
            h('span', {}, (model ? model.label : p.model) + (eff && eff.id ? '・' + eff.label : '')),
            icon('caret'),
          ),
          long
            ? h(
                'button',
                {
                  class: 'ctx ghost' + (chat.ctx > 200000 || full > 70 ? ' hot' : ''),
                  title: `這段對話目前的長度：${chat.ctx.toLocaleString()} token${chat.win ? `，上限 ${kilo(chat.win)}` : ''}。越長，每次回覆用的額度越多。點一下可以壓縮`,
                  onclick: compact,
                },
                `長度 ${kilo(chat.ctx)}${full ? `（${full}%）` : ''}`,
              )
            : '',
        ].filter(Boolean)),
  );
}
function drawFoot() {
  const s = cur(),
    ta = $('ta'),
    d = draft(),
    b = busy(s),
    empty = !ta.value.trim() && !d.imgs.length && !d.files.length,
    stop = b && empty;
  ta.disabled = !!(s && s.gone);
  ta.placeholder =
    s && s.gone
      ? '資料夾已不在，只能看紀錄'
      : b
        ? '補充說明…（不用等它做完）'
        : !sel && fresh.cwd
          ? `交代要在 ${base(fresh.cwd)} 做的事…`
          : '輸入訊息…';
  $('send').classList.toggle('stop', stop);
  if ($('send')._i !== stop) {
    $('send')._i = stop;
    $('send').replaceChildren(icon(stop ? 'stop' : 'up'));
    $('send').setAttribute('aria-label', stop ? '叫停' : '送出');
  }
  $('send').title = stop ? '叫停（Esc）' : '送出（Enter）';
  $('send').disabled = empty && !stop;
}
// 等批准的卡片：同一件事只做一次，切到別段再回來、或又多一件時，寫到一半的理由和答案才不會不見
const cards = new Map(); // 決定的 id → 卡片
function drawCards() {
  const box = $('pend'),
    mine = state.decisions.filter((d) => d.sid === sel);
  for (const id of cards.keys()) if (!state.decisions.some((d) => d.id === id)) cards.delete(id);
  for (const d of mine) if (!cards.has(d.id)) cards.set(d.id, card(d));
  const want = mine.map((d) => cards.get(d.id)),
    have = [...box.children];
  have.filter((el) => !want.includes(el)).forEach((el) => el.remove());
  const added = want.filter((el) => !have.includes(el)); // 原本就在的不動，游標才會留在裡面
  if (!added.length) return;
  box.append(...added);
  pendAt = Date.now();
  atEnd = true;
}
function drawPend() {
  const s = cur();
  drawCards();
  const td = (s && busy(s) && s.todos) || [],
    mark = { completed: 'check', in_progress: 'play' },
    on = !!s && s.status === 'working',
    bg = (s && s.background) || [],
    psig = JSON.stringify([sel, on, on && s.activity, td, bg]);
  if ($('prog')._s !== psig) {
    // 沒變就不重畫，轉圈的動畫才不會一直從頭
    $('prog')._s = psig;
    const did = td.filter((t) => t.s === 'completed').length;
    $('prog').replaceChildren(
      ...(on ? [h('div', { class: 'run' }, h('i', { class: 'spin' }), h('span', {}, s.activity || '執行中'), h('time', {}))] : []),
      ...(td.length
        ? [
            h('div', { class: 'sec' }, `進度 ${did} / ${td.length}`),
            h(
              'ul',
              {},
              td.map((t) => h('li', { class: t.s }, icon(mark[t.s] || 'ring'), h('span', {}, t.t))),
            ),
          ]
        : []),
      ...(bg.length
        ? [
            h('div', { class: 'sec' }, on ? `背景還有 ${bg.length} 件在做` : `已經先回覆你了，背景還有 ${bg.length} 件在做，做完會接著說`),
            ...bg.map((t) =>
              h(
                'div',
                { class: 'run bg' },
                on ? icon('ring') : h('i', { class: 'spin' }),
                h('span', {}, t.text || '背景工作'),
                h('button', { class: 'ghost', onclick: () => act(() => post('/api/stop-task', { sid: s.sid, id: t.id })) }, '停止'),
              ),
            ),
          ]
        : []),
    );
  }
  tick();
  drawLatest();
  toEnd();
}
// 這次做了多久：從你最後一句話開始算
function tick() {
  const el = document.querySelector('#prog .run time'),
    u = el && chat && chat.msgs.findLast((m) => m.r === 'u'),
    n = u && Math.floor((Date.now() - new Date(u.ts)) / 1000);
  if (!el) return;
  const t = !(n >= 0)
    ? ''
    : n < 60
      ? `${n} 秒`
      : n < 3600
        ? `${Math.floor(n / 60)} 分 ${n % 60} 秒`
        : `${Math.floor(n / 3600)} 小時 ${Math.floor((n % 3600) / 60)} 分`;
  if (el.textContent !== t) el.textContent = t;
}
setInterval(tick, 1000);
function draw() {
  if (!state) return;
  document.body.classList.toggle('fresh', !sel);
  drawSide();
  drawLogin();
  drawHead();
  if (!sel) drawMsgs();
  drawFoot();
  drawPend();
  const n = new Set([...state.decisions.map((d) => d.sid), ...unread]).size; // 幾段對話有事：同一段只算一次
  document.title = (n ? `(${n}) ` : '') + 'Claude Chat';
  const u = JSON.stringify([...unread]);
  if (draw._u !== u) {
    draw._u = u;
    store('unread', u);
  }
}
function chips() {
  const d = draft(),
    rm = (l, i) =>
      h(
        'button',
        {
          class: 'ghost',
          title: '移除',
          'aria-label': '移除',
          onclick: () => {
            l.splice(i, 1);
            chips();
          },
        },
        icon('x'),
      );
  $('chips').replaceChildren(
    ...d.imgs.map((x, i) => h('div', { class: 'chip' }, thumb(`data:${x.type};base64,${x.data}`), rm(d.imgs, i))),
    ...d.files.map((x, i) => h('div', { class: 'chip', title: x.name }, h('span', {}, x.name), rm(d.files, i))),
  );
  drawFoot();
}
function grow() {
  const ta = $('ta');
  ta.style.height = 'auto';
  ta.style.height = ta.scrollHeight + 2 + 'px';
} // 多 2px：放大字體時四捨五入才不會冒出捲軸
// 草稿：打到一半的字存在瀏覽器裡，關掉視窗再開還在（圖片和附檔不存）
let keepT;
function keepDrafts() {
  clearTimeout(keepT);
  draft().text = $('ta').value;
  store(
    'drafts',
    JSON.stringify(
      [...drafts]
        .map(([k, d]) => [k, pasteFull(d.text)])
        .filter(([, t]) => t.trim())
        .slice(-50),
    ),
  );
}
try {
  for (const [k, t] of JSON.parse(localStorage.getItem('drafts') || '[]')) draft(k).text = isLong(t) ? fold(t) : t;
} catch {
  /* 壞掉就不還原 */
}
addEventListener('pagehide', keepDrafts);
function select(sid, at) {
  document.body.classList.remove('nav');
  jump = at || null;
  lastKey = '';
  below = false;
  if (window.Highlight) CSS.highlights.delete('hit');
  keepDrafts();
  sel = sid;
  stuck = false;
  toast.done?.(sid);
  localStorage.setItem('sel', sid);
  unread.delete(sid);
  chat = null;
  limitN = 150;
  atEnd = true;
  hold = 0;
  $('msgs').replaceChildren();
  $('partial').replaceChildren();
  $('ta').value = draft().text;
  grow();
  chips();
  draw();
  drawMsgs();
  fetchChat();
  $('ta').focus();
}
async function addFiles(list) {
  const d = draft();
  for (const f of list) {
    const img = /^image\/(png|jpeg|gif|webp)$/.test(f.type);
    if (img ? d.imgs.length >= 4 : d.files.length >= 5) {
      toast(img ? '一次最多附 4 張圖' : '一次最多附 5 個檔案');
      continue;
    }
    if (f.size > (img ? 4.5e6 : 10485760)) {
      toast(`${f.name} 太大（圖片上限 4.5 MB、檔案上限 10 MB）`);
      continue;
    }
    try {
      const data = await new Promise((ok, no) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result).split(',')[1] || '');
        r.onerror = no;
        r.readAsDataURL(f);
      });
      (img ? d.imgs : d.files).push(img ? { type: f.type, data } : { name: f.name, data });
    } catch {
      toast(`讀不到 ${f.name}（資料夾不能附加）`);
    }
  }
  chips();
}
const stop = () => act(() => post('/api/stop', { sid: sel }));
let sending = false;
async function submit(force) {
  const ta = $('ta'),
    from = sel,
    d = draft(),
    s = cur(),
    text = ta.value.trim();
  if (sending || (s && s.gone) || (!text && !d.imgs.length && !d.files.length)) return;
  if (!from && !fresh.cwd) return toast('請先選一個專案資料夾');
  closeMenu();
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); // 做完或等批准時，視窗不在前面才跳通知
  sending = true;
  const body = { text, images: d.imgs, files: d.files, force };
  if (from) body.sid = from;
  else Object.assign(body, { cwd: fresh.cwd, mode: fresh.mode, model: fresh.model, effort: fresh.effort });
  ta.value = '';
  grow();
  atEnd = true;
  drafts.set(from, { text: '', imgs: [], files: [] });
  chips();
  keepDrafts();
  try {
    const r = await post('/api/send', body);
    if (!from) {
      localStorage.setItem('cwd', fresh.cwd);
      await load();
      if (sel === '') {
        drafts.set(r.sid, { ...draft(''), text: ta.value }); // 等它開好時又打的字，跟著帶過去
        drafts.delete('');
        ta.value = '';
        select(r.sid);
      }
    } else load();
  } catch (e) {
    // 沒送成功：內容放回輸入框；這段時間又打的字、又附的檔案接在後面，不蓋掉
    const now = draft(from),
      later = (sel === from ? ta.value : now.text).trim();
    drafts.set(from, { text: [text, later].filter(Boolean).join('\n'), imgs: [...d.imgs, ...now.imgs], files: [...d.files, ...now.files] });
    if (sel === from) {
      ta.value = draft(from).text;
      grow();
      chips();
    }
    keepDrafts();
    if (e.elsewhere) {
      sending = false;
      if (
        (await confirmBox(
          '這段對話看起來還開在終端機裡。兩邊同時用，紀錄會互相打架。請先在終端機輸入 /exit 關掉。',
          '已經關了，繼續送出',
        )) &&
        sel === from
      )
        submit(true);
      return;
    }
    toast(e.message);
  } finally {
    sending = false;
  }
}
// ---------- / 指令、@ 檔案 ----------
const menu = { items: [], i: 0, s: 0, n: 0 };
const cmdCache = new Map();
const LOCAL = [
  { name: 'clear', desc: '開新對話（同一個專案）', run: () => $('new').click() },
  { name: 'compact', desc: '壓縮對話：前面的內容整理成摘要，比較省額度', run: () => sel && compact() },
];
const closeMenu = () => {
  menu.n++;
  menu.items = [];
  $('menu').hidden = true;
};
async function openMenu() {
  const ta = $('ta'),
    pos = ta.selectionStart,
    left = ta.value.slice(0, pos),
    n = ++menu.n;
  let m,
    items = [];
  try {
    if ((m = /^\/([\w:-]*)$/.exec(left))) {
      if (!cmdCache.has(sel)) {
        const l = await (await fetch('/api/commands?sid=' + encodeURIComponent(sel))).json();
        if (l.length) cmdCache.set(sel, l);
      }
      const q = m[1].toLowerCase(),
        all = [...LOCAL, ...(cmdCache.get(sel) || []).filter((c) => !LOCAL.some((x) => x.name === c.name))];
      items = all
        .filter((c) => c.name.toLowerCase().includes(q))
        .sort((a, b) => b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q))
        .slice(0, 40)
        .map((c) => ({ t: '/' + c.name, d: c.desc + (c.hint ? '　' + c.hint : ''), put: '/' + c.name + ' ', run: c.run }));
    } else if ((m = /(^|\s)@([^\s@]*)$/.exec(left))) {
      const cwd = cur() ? cur().cwd : fresh.cwd,
        r = await fetch(`/api/files?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(m[2])}`);
      if (r.ok) items = (await r.json()).map((f) => ({ t: base(f), d: f, put: '@' + (/\s/.test(f) ? `"${f}"` : f) + ' ' }));
      m = [m[0].slice(m[1].length)];
    }
  } catch {
    items = [];
  }
  if (n !== menu.n) return; // 已經又打了別的字
  if (!items.length) return closeMenu();
  menu.items = items;
  menu.i = 0;
  menu.s = pos - m[0].length;
  menu.e = pos;
  $('menu').hidden = false;
  $('menu').replaceChildren(
    ...items.map((x, i) =>
      h(
        'button',
        {
          role: 'option',
          tabindex: -1,
          onpointerdown: (e) => {
            e.preventDefault();
            menu.i = i;
            pickMenu();
          },
        },
        h('b', {}, x.t),
        h('span', {}, x.d),
      ),
    ),
  );
  markMenu();
  $('menu').scrollIntoView({ block: 'nearest' });
}
function markMenu() {
  [...$('menu').children].forEach((b, i) => {
    b.classList.toggle('on', i === menu.i);
    b.setAttribute('aria-selected', i === menu.i);
    if (i === menu.i) b.scrollIntoView({ block: 'nearest' });
  });
}
function pickMenu() {
  const x = menu.items[menu.i],
    ta = $('ta'),
    { s, e } = menu;
  closeMenu();
  ta.focus();
  ta.setSelectionRange(s, e);
  if (x.run) {
    document.execCommand('delete');
    x.run();
  } else document.execCommand('insertText', false, x.put);
}
function menuKey(e) {
  if (!menu.items.length) return false;
  const n = menu.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    menu.i = (menu.i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
    markMenu();
  } else if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
    const x = menu.items[menu.i];
    if (e.key === 'Enter' && $('ta').value.trim() === x.t && !x.run) {
      closeMenu();
      return false;
    }
    pickMenu();
  } // 已經打完整個指令：直接送出
  else if (e.key === 'Escape') closeMenu();
  else return false;
  e.preventDefault();
  return true;
}
// ↑ ↓：叫回之前說過的話（輸入框是空的，或正在翻的時候）
const hist = { i: 0, text: null };
function recall(dir) {
  const ta = $('ta'),
    said = [
      ...new Set(
        ((chat && chat.msgs) || [])
          .filter((m) => m.r === 'u')
          .map((m) => m.t.replace(/\n*［附(圖|檔) [\s\S]*$/, '').trim())
          .filter(Boolean)
          .reverse(),
      ),
    ];
  if (ta.value !== '' && ta.value !== hist.text) return false;
  if (ta.value === '') hist.i = 0;
  const i = hist.i + dir;
  if (i < 0 || i > said.length || !said.length) return false;
  hist.i = i;
  hist.text = i ? (isLong(said[i - 1]) ? fold(said[i - 1]) : said[i - 1]) : '';
  ta.value = hist.text;
  ta.setSelectionRange(ta.value.length, ta.value.length);
  grow();
  drawFoot();
  return true;
}
$('ta').addEventListener('blur', () => setTimeout(closeMenu, 100));
$('ta').addEventListener('input', () => {
  grow();
  drawFoot();
  openMenu();
  clearTimeout(keepT);
  keepT = setTimeout(keepDrafts, 400);
});
$('ta').addEventListener('keydown', (e) => {
  const ta = e.target,
    s = cur();
  if (e.isComposing || menuKey(e)) return;
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && recall(e.key === 'ArrowUp' ? 1 : -1))
    return e.preventDefault();
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submit();
  } else if (e.key === 'Escape' && busy(s)) {
    e.preventDefault();
    stop();
  } else if (e.key === 'Tab' && e.shiftKey) {
    e.preventDefault();
    const l = state.modes,
      i = l.findIndex((x) => x.id === (s || fresh).mode);
    if (!(s && s.gone)) setPref('mode', l[(i + 1) % l.length].id);
  } else if (e.key === 'Backspace' && ta.selectionStart === ta.selectionEnd) {
    const r = pasteAt(ta, ta.selectionStart, true);
    if (r) ta.setSelectionRange(r.s, r.e);
  }
});
$('send').onclick = () => ($('send').classList.contains('stop') ? stop() : submit());
$('attach').onclick = () => {
  const i = h('input', { type: 'file', multiple: true, onchange: () => addFiles(i.files) });
  i.click();
};
$('main').addEventListener('dragover', (e) => {
  if ([...e.dataTransfer.types].includes('Files')) {
    e.preventDefault();
    $('main').classList.add('drop');
  }
});
$('main').addEventListener('dragleave', (e) => {
  if (!$('main').contains(e.relatedTarget)) $('main').classList.remove('drop');
});
$('main').addEventListener('drop', (e) => {
  $('main').classList.remove('drop');
  if (e.dataTransfer.files.length) {
    e.preventDefault();
    addFiles(e.dataTransfer.files);
  }
});
$('new').onclick = () => {
  const s = cur();
  if (s && !s.gone) fresh.cwd = s.cwd;
  select('');
};
$('q').oninput = deepFind;
$('folder').onchange = () => drawSide();
const light = (on) => {
  document.documentElement.classList.toggle('light', on);
  localStorage.setItem('light', on ? '1' : '');
};
light(localStorage.getItem('light') === null ? matchMedia('(prefers-color-scheme: light)').matches : !!localStorage.getItem('light'));
// 關視窗就是結束程式。還有對話在執行時，關掉之前先問（瀏覽器的提示，字不能自己寫）；按取消就什麼都沒發生
const leave = { at: 0, quiet: false }; // at：開始問的時間；quiet：只是重新整理，不用問
addEventListener('keydown', (e) => {
  if (e.key !== 'F5' && !(e.ctrlKey && e.code === 'KeyR')) return;
  leave.quiet = true;
  setTimeout(() => (leave.quiet = false), 2000);
});
addEventListener('beforeunload', (e) => {
  const n = state ? state.sessions.filter(active).length : 0;
  if (leave.quiet || !n) return;
  e.preventDefault();
  const at = (leave.at = performance.now());
  setTimeout(() => {
    // 詢問框開很久才按「離開」時，這裡也會先跑到，所以晚一點才忘記，免得關掉後又問一次
    setTimeout(() => leave.at === at && (leave.at = 0), 5000);
    toast(`沒有關閉。${n} 段對話還在執行，關掉視窗會中斷它們`);
  }, 1500); // 按了取消才會走到這裡
});
// 跟程式說一聲，它才不用等很久。真的有停下來問過（不是一瞬間就過去），它就不用再問一次
addEventListener('pagehide', () => {
  const sure = leave.at > 0 && performance.now() - leave.at > 250;
  navigator.sendBeacon('/api/bye', new Blob([JSON.stringify({ sure, key: chatKey, tab: TAB })], { type: 'application/json' }));
});
