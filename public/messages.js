'use strict';
// 中間的內容：訊息、開始新對話、等你批准
// ---------- 訊息 ----------
const diffBox = (d) =>
  h(
    'pre',
    { class: 'diff' },
    h('div', {}, d.file),
    d.edits.map(([a, b]) => [
      a ? a.split('\n').map((x) => h('div', { class: 'd' }, '- ' + x)) : null,
      b.split('\n').map((x) => h('div', { class: 'i' }, '+ ' + x)),
    ]),
  );
// 收起來時的一句話：改了哪些檔案最重要，其他只說做了幾次
function stepText(list) {
  if (list.length === 1) return list[0].t;
  const of = (re) => list.filter((x) => re.test(x.t)).length,
    files = [...new Set(list.filter((x) => /^修改 /.test(x.t)).map((x) => x.t.slice(3)))],
    cmd = of(/^執行指令/),
    look = of(/^(閱讀|搜尋) /),
    web = of(/^(上網查|閱讀網頁)/),
    helper = of(/^找助手/);
  const known = [
    files.length && '改了 ' + files.slice(0, 2).join('、') + (files.length > 2 ? ` 等 ${files.length} 個檔案` : ''),
    cmd && `執行 ${cmd} 個指令`,
    look && `看了 ${look} 處`,
    web && `上網查 ${web} 次`,
    helper && `找助手 ${helper} 次`,
  ].filter(Boolean);
  return known.length ? known.join('・') : `做了 ${list.length} 步・${list[list.length - 1].t}`;
}
function stepsNode(list, key) {
  const bad = list.filter((x) => x.err).length;
  const el = h(
    'details',
    { class: 'steps', open: openSteps.has(key) },
    h(
      'summary',
      { title: `共 ${list.length} 步，點開看細節` },
      icon('caret'),
      h('span', {}, stepText(list)),
      bad ? h('span', { class: 'err' }, `${bad} 步失敗`) : null,
    ),
    h(
      'div',
      {},
      list.map((m) =>
        m.diff || m.d || m.err
          ? h(
              'details',
              {},
              h('summary', { class: m.err ? 'err' : '' }, m.t),
              m.diff ? diffBox(m.diff) : m.d ? h('pre', {}, m.d) : null,
              m.err ? h('pre', { class: 'err' }, m.err) : null,
            )
          : h('div', {}, m.t),
      ),
    ),
  );
  el.addEventListener('toggle', () => {
    el.open ? openSteps.add(key) : openSteps.delete(key);
  });
  return el;
}
// 看過會動到哪些檔案、確定了才還原；做完還可以取消
async function undoTo(m) {
  const s = cur();
  if (!s) return;
  if (active(s)) return toast('這段對話還在執行，等它做完再復原');
  toast('看一下會動到哪些檔案…');
  const ask = (action) => post('/api/undo', { sid: s.sid, id: m.id, action });
  try {
    const { files } = await ask('look');
    if (!files.length) return tell('檔案跟那時候一樣，不用復原。用指令改的或刪的檔案，沒辦法從這裡復原。');
    const shown = files.slice(0, 12).map((f) => '・' + f.name);
    if (files.length > shown.length) shown.push(`…共 ${files.length} 個`);
    const ok = await confirmBox(
      `要把這些檔案還原到「${clip(m.t.replace(/\s+/g, ' '), 40)}」之前的內容嗎？\n\n${shown.join('\n')}\n\n你自己後來改的也會一起還原。對話內容不變；用指令改的或刪的檔案不會復原。`,
      '復原檔案',
    );
    if (!ok) return;
    const r = await ask('do');
    await load();
    const v = await choose(
      `已還原 ${files.length} 個檔案。${r.skipped ? `有 ${r.skipped} 個是連結或特殊檔案，沒有動。` : ''}在你送出下一句話之前，都可以取消。`,
      [
        ['取消復原', 'back'],
        ['好', '', 'primary'],
      ],
    );
    if (v) await undoBack(s);
  } catch (e) {
    tell(e.message);
  }
}
const undoBack = (s) =>
  act(async () => {
    const { n } = await post('/api/undo', { sid: s.sid, action: 'back' });
    toast(`取消了，${n} 個檔案換回復原前的內容`);
    load();
  });
// 這段對話改過哪些檔案
async function changesBox(s) {
  const list = h('div', { class: 'hl' }, h('p', { class: 'hn' }, '讀取中…')),
    d = h(
      'dialog',
      { class: 'health' },
      h('b', {}, '改過的檔案'),
      list,
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => d.close() }, '關閉')),
    );
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  try {
    const r = await fetch('/api/changes?sid=' + encodeURIComponent(s.sid));
    const all = await r.json();
    if (!r.ok) throw new Error(all.error);
    list.replaceChildren(
      h(
        'p',
        { class: 'hn' },
        all.length
          ? `共 ${all.length} 個，最近改的在上面。只列 Claude 直接改的，用指令改的不在裡面。`
          : '還沒有改過檔案。用指令改的不會列在這裡。',
      ),
      ...all.map((x) => {
        const el = h(
          'details',
          { class: 'chg' },
          h(
            'summary',
            { title: x.file },
            h('span', {}, x.name),
            h('small', {}, `${x.gone ? '現在已經沒有這個檔案・' : ''}改 ${x.n} 次・${clock(x.at)}`),
          ),
        );
        el.addEventListener('toggle', () => el.open && !el._d && el.append((el._d = diffBox(x))), { once: true }); // 點開才畫，檔案多時才不會卡
        return el;
      }),
    );
  } catch (e) {
    list.replaceChildren(h('p', { class: 'hn' }, '讀不到：' + e.message));
  }
}
function msgNode(m, undo) {
  if (m.r === 's' || m.r === 'n') return h('div', { class: 'msg ' + m.r }, m.t);
  if (m.r === 'a') {
    const d = md(m.t, 'msg a md'),
      g = shots(m.t, (cur() || {}).cwd);
    if (g) d.append(g);
    d.append(h('button', { class: 'cp', title: '複製整則回覆', onclick: (e) => copy(m.t, e.target) }, '複製'));
    return d;
  }
  const n = m.t.split('\n').length;
  const when = h('time', { datetime: m.ts || null }, clock(m.ts)); // 你交代的事：一段工作的標題，底下接著步驟和回覆
  const back = undo
    ? h('button', { class: 'cp', title: '把 Claude 改過的檔案，還原到這句話之前的內容', onclick: () => undoTo(m) }, '復原到這之前')
    : null;
  if (!isLong(m.t)) return h('div', { class: 'msg u' + (n === 1 && m.t.length <= 80 ? ' hd' : '') }, h('div', {}, m.t), back, when);
  return h(
    'div',
    { class: 'msg u' },
    h('details', {}, h('summary', {}, clip(m.t.replace(/\s+/g, ' '), 120), h('span', {}, `（共 ${n} 行，點一下展開）`)), m.t),
    back,
    when,
  );
}
function blocks() {
  // 連續的工具步驟收成一行
  const out = [];
  for (const m of chat.msgs) {
    const p = out[out.length - 1];
    if (m.r === 't') {
      if (p && p.steps) {
        p.steps.push(m);
        p.key = `${p.id}|${p.steps.length}|${p.steps.filter((x) => x.err).length}`;
      } else {
        const id = 't' + m.ts + m.t;
        out.push({ id, steps: [m], key: `${id}|1|${m.err ? 1 : 0}` });
      }
    } else out.push({ m, key: m.r + m.ts + m.t.length });
  }
  // 後面有改到檔案、而且有備份的那幾句，才給「復原到這之前」
  let edited = false;
  for (const b of [...out].reverse()) {
    if (b.steps) edited = edited || b.steps.some((x) => x.diff && !x.err);
    else if (edited && b.m.r === 'u' && b.m.back) {
      b.undo = true;
      b.key += 'b';
    }
  }
  return out;
}
let atEnd = true,
  below = false,
  lastKey = '';
const log = $('log'); // below：往上看的時候，下面有新內容
function drawLatest() {
  if (atEnd) below = false;
  const el = $('latest'),
    ask = $('pend').childElementCount > 0;
  el.hidden = atEnd || !sel || !chat;
  const text = ask ? '有事等你處理' : below ? '有新內容' : '回到最新';
  if (el._t !== text) {
    el._t = text;
    el.firstChild.replaceChildren(icon('down'), text);
  }
  el.classList.toggle('new', below && !ask);
  el.classList.toggle('ask', ask);
}
// 只有真的往上捲才停下來不跟；圖片載入、內容變長時位置沒往上，要繼續跟到底，批准的按鈕才不會被擠到畫面外
let lastTop = 0;
log.addEventListener(
  'scroll',
  () => {
    const top = log.scrollTop;
    if (log.scrollHeight - top - log.clientHeight < 40) atEnd = true;
    else if (top < lastTop - 1) atEnd = false;
    lastTop = top;
    toEnd();
    drawLatest();
    drawAsk();
  },
  { passive: true },
);
// 捲到長回覆中間時，上方留著「這是在回哪一句」，點一下回到那句
let askT = 0;
function drawAsk() {
  if (askT) return;
  askT = requestAnimationFrame(() => {
    askT = 0;
    const top = log.getBoundingClientRect().top,
      us = sel ? $('msgs').querySelectorAll(':scope > .msg.u') : [],
      el = $('ask');
    let at = null;
    for (let i = us.length - 1; i >= 0; i--)
      if (us[i].getBoundingClientRect().top <= top + 8) {
        at = us[i];
        break;
      }
    if (at && at.getBoundingClientRect().bottom > top + 24) at = null;
    el.hidden = !at;
    if (at && el._m !== at) el.replaceChildren(h('span', {}, clip(at._m.t.replace(/\s+/g, ' '), 160)), h('time', {}, clock(at._m.ts)));
    el._m = at;
  });
}
$('ask').onclick = () => {
  const m = $('ask')._m;
  if (m) m.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
};
$('latest').firstChild.onclick = () => {
  atEnd = true;
  toEnd();
  drawLatest();
};
const toEnd = () => {
  if (atEnd) {
    log.scrollTop = log.scrollHeight;
    lastTop = log.scrollTop;
  }
};
for (const el of [log, $('msgs'), $('partial'), $('prog'), $('pend')]) new ResizeObserver(toEnd).observe(el);
function drawMsgs() {
  const box = $('msgs');
  if (!sel) {
    drawAsk();
    if (!box.querySelector('.start')) box.replaceChildren(startNode());
    $('partial').replaceChildren();
    return;
  }
  if (!chat) return box.replaceChildren(h('div', { class: 'empty' }, '讀取中…'));
  const want = blocks();
  if (chat.total > chat.msgs.length) want.unshift({ key: 'more' + chat.total, more: 1 });
  const have = [...box.children];
  let i = 0;
  while (i < want.length && i < have.length && have[i]._k === want[i].key) i++; // 前面沒變的不重畫，選取的文字和展開狀態才會留著
  have.slice(i).forEach((x) => x.remove());
  for (const b of want.slice(i)) {
    const el = b.more
      ? h(
          'button',
          {
            class: 'more',
            onclick: () => {
              limitN += 300;
              atEnd = false;
              fetchChat();
            },
          },
          `顯示更早的（還有 ${chat.total - chat.msgs.length} 則）`,
        )
      : b.steps
        ? stepsNode(b.steps, b.id)
        : msgNode(b.m, b.undo);
    el._k = b.key;
    if (b.m) el._m = b.m;
    box.append(el);
  }
  const k = want.length ? want[want.length - 1].key : '';
  if (lastKey && k !== lastKey && !atEnd) below = true;
  lastKey = k;
  drawPartial();
  toEnd();
  drawLatest();
  drawAsk();
}
// 從搜尋結果跳到那一句
let jump = null;
function doJump() {
  const j = jump;
  if (!j || j.sid !== sel) return;
  jump = null;
  const el = [...$('msgs').children].find((x) => x._m && x._m.ts === j.ts && x._m.r === j.r && x._m.t.toLowerCase().includes(j.q));
  if (!el) return;
  el.querySelectorAll('details').forEach((x) => {
    x.open = true;
  });
  let to = el;
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) {
    const i = w.currentNode.data.toLowerCase().indexOf(j.q);
    if (i < 0 || w.currentNode.parentElement.closest('summary,button')) continue;
    to = w.currentNode.parentElement;
    if (window.Highlight) {
      const r = new Range();
      r.setStart(w.currentNode, i);
      r.setEnd(w.currentNode, i + j.q.length);
      CSS.highlights.set('hit', new Highlight(r));
    }
    break;
  }
  atEnd = false;
  to.scrollIntoView({ block: 'center' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 2500);
  drawLatest();
}
let pT = 0;
function drawPartial() {
  if (pT) return;
  pT = requestAnimationFrame(() => {
    pT = 0;
    $('partial').innerHTML = chat && chat.partial ? mdHtml(chat.partial) : '';
    if (chat && chat.partial && !atEnd) below = true;
    toEnd();
    drawLatest();
  });
}
let fetchN = 0;
async function fetchChat() {
  const sid = sel,
    n = ++fetchN,
    from = jump && jump.sid === sid ? '&from=' + encodeURIComponent(jump.ts) : '';
  if (!sid) return;
  try {
    const r = await fetch(`/api/messages?n=${limitN}&sid=${encodeURIComponent(sid)}${from}`),
      j = await r.json();
    if (sel !== sid || n !== fetchN) return;
    if (!r.ok) {
      select('');
      return;
    }
    chat = j;
    if (from) {
      limitN = Math.max(limitN, j.msgs.length);
      atEnd = false;
    }
    drawMsgs();
    drawHead();
    if (from) doJump();
  } catch {
    /* 斷線時等重新連上再抓 */
  }
}

// ---------- 新對話 ----------
function startNode() {
  const box = h('div', { class: 'start' }, h('h2', {}, '開始新對話'), h('p', {}, '選專案資料夾，然後交代要做的事。'));
  const list = [...new Set([...chosen, ...state.folders])];
  if (!list.includes(fresh.cwd)) fresh.cwd = list[0] || '';
  const redo = (p) => {
    fresh.cwd = p;
    box.replaceWith(startNode());
    drawFoot();
    $('ta').focus();
  };
  const show = list.slice(0, 5);
  if (fresh.cwd && !show.includes(fresh.cwd)) show[show.length < 5 ? show.length : 4] = fresh.cwd;
  const rest = list.filter((f) => !show.includes(f)); // 最近用過的直接列出來，其他的收在選單
  const info = (f) => {
    const l = state.sessions.filter((s) => s.cwd === f);
    return l.length ? `${l.length} 段對話・${ago(Math.max(...l.map((s) => s.ts)))}` : '還沒有對話';
  };
  const pick = h(
    'select',
    { 'aria-label': '其他專案', onchange: () => redo(pick.value) },
    h('option', { value: '' }, `其他專案（${rest.length}）`),
    rest.map((f) => h('option', { value: f }, `${base(f)}　${f}`)),
  );
  const browse = h(
    'button',
    {
      type: 'button',
      onclick: async () => {
        const p = await pickFolder('選一個專案資料夾', fresh.cwd);
        if (!p) return;
        if (!chosen.includes(p)) chosen.unshift(p);
        redo(p);
      },
    },
    icon('folder'),
    list.length ? '選其他資料夾…' : '選擇資料夾…',
  );
  box.append(
    h(
      'div',
      { class: 'projs', role: 'group', 'aria-label': '專案資料夾' },
      show.map((f) =>
        h(
          'button',
          { type: 'button', 'aria-pressed': String(f === fresh.cwd), title: f, onclick: () => redo(f) },
          icon(f === fresh.cwd ? 'check' : 'folder'),
          h('b', {}, base(f)),
          h('small', {}, f),
          h('time', {}, info(f)),
        ),
      ),
    ),
    h('div', { class: 'pickrow' }, rest.length ? pick : null, browse),
  );
  return box;
}
const chosen = []; // 這次用選的挑過、還沒開過對話的資料夾

// ---------- 等你批准 ----------
function card(d) {
  const go = (body) =>
    act(async () => {
      await post('/api/decide', { id: d.id, ...body });
      load();
    });
  if (d.kind === 'question') {
    const f = h(
      'form',
      {
        class: 'card',
        onsubmit: (e) => {
          e.preventDefault();
          const answers = {};
          for (const [i, q] of d.questions.entries()) {
            const v = [...f.querySelectorAll(`[name=q${i}]:checked`)].map((x) => x.value),
              o = f.querySelector(`[name=o${i}]`).value.trim();
            if (o) v.push(o);
            if (!v.length) return toast('還有問題沒有回答');
            answers[q.question] = v.join(', ');
          }
          go({ action: 'answer', answers });
        },
      },
      d.questions.map((q, i) =>
        h(
          'div',
          { class: 'qa' },
          h('b', {}, q.question),
          (q.options || []).map((o) =>
            h(
              'label',
              {},
              h('input', { type: q.multiSelect ? 'checkbox' : 'radio', name: 'q' + i, value: o.label }),
              h('span', {}, o.label, o.description ? h('small', {}, '　' + o.description) : null),
            ),
          ),
          h('input', {
            type: 'text',
            name: 'o' + i,
            placeholder: '其他（自己寫）',
            autocomplete: 'off',
            oninput: (e) => {
              if (!q.multiSelect && e.target.value.trim())
                f.querySelectorAll(`[name=q${i}]:checked`).forEach((x) => {
                  x.checked = false;
                });
            },
          }),
        ),
      ),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'primary', type: 'submit' }, '回覆'),
        h('button', { type: 'button', onclick: () => go({ action: 'deny' }) }, '不回答，讓它自行判斷'),
      ),
    );
    return f;
  }
  const why = h('input', { type: 'text', placeholder: '拒絕的理由或改做什麼（可不填）', autocomplete: 'off' }),
    plan = d.tool === 'ExitPlanMode';
  return h(
    'div',
    { class: 'card perm' + (d.risk ? ' risk' : '') },
    d.risk ? h('div', { class: 'rk' }, '高風險：' + d.risk) : null,
    h(
      'b',
      {},
      plan
        ? '計畫寫好了，要照這樣做嗎？'
        : /^(Bash|PowerShell)$/.test(d.tool)
          ? '要執行這個指令嗎？'
          : d.tool === 'Monitor'
            ? '要在背景一直執行這個指令嗎？'
            : '想要' + d.summary,
    ),
    plan ? md(d.detail, 'plan md') : d.diff ? diffBox(d.diff) : h('pre', {}, d.detail),
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          class: 'primary',
          'data-key': d.risk ? null : 'KeyY',
          title: d.risk ? '高風險操作只能用滑鼠按' : 'Alt+Y',
          onclick: () => go({ action: 'allow' }),
        },
        '批准',
        d.risk ? null : h('kbd', {}, 'Alt+Y'),
      ),
      d.canAlways
        ? h(
            'button',
            { 'data-key': 'KeyA', title: 'Alt+A', onclick: () => go({ action: 'always' }) },
            '以後同類都批准',
            h('kbd', {}, 'Alt+A'),
          )
        : null,
      h(
        'button',
        { class: 'danger', 'data-key': 'KeyX', title: 'Alt+X', onclick: () => go({ action: 'deny', message: why.value }) },
        '拒絕',
        h('kbd', {}, 'Alt+X'),
      ),
      why,
    ),
    d.risk ? h('small', {}, '請看清楚再決定。高風險操作只能用滑鼠按批准。') : null,
  );
}
// 批准快捷鍵：按畫面上第一張卡片的按鈕。剛跳出來半秒內不算，免得按到還沒看到的
let pendAt = 0;
document.addEventListener('keydown', (e) => {
  if (
    !e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey ||
    e.repeat ||
    !['KeyY', 'KeyA', 'KeyX'].includes(e.code) ||
    document.querySelector('dialog[open]')
  )
    return;
  const c = $('pend').querySelector('.card.perm');
  if (!c) return;
  e.preventDefault();
  if (Date.now() - pendAt < 500) return;
  const b = c.querySelector(`[data-key=${e.code}]`);
  if (b) b.click();
  else toast(c.classList.contains('risk') ? '這是高風險操作，請看清楚後用滑鼠按批准' : '這一項沒有「以後都批准」');
});
