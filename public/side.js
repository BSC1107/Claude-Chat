'use strict';
// 左邊的清單：分組、搜尋、多選、更多操作、選單
// ---------- 畫面 ----------
const running = (s) => s.status === 'working' || (s.status !== 'waiting' && active(s));
const doing = (s) => (s.status === 'working' ? s.activity || '執行中' : '背景還在做：' + (s.background[0].text || '工作'));
// 清單分組：執行中 → 釘選 → 依日期。正在看的那段不往上移，留在原本的位置
const lifted = (s) => running(s) && s.sid !== sel;
function groupOf(s) {
  if (lifted(s)) return '執行中';
  if (s.pin) return '釘選';
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const day = Math.ceil((d - s.ts) / 86400000);
  return day <= 0 ? '今天' : day === 1 ? '昨天' : day <= 7 ? '7 天內' : day <= 30 ? '30 天內' : '更早';
}
const popped = new Set(),
  justDone = (s) => unread.has(s.sid) && !busy(s); // 做完了、還沒點開看的；popped：已經跳出來過，重畫時不再播動畫
const waitText = (s) => {
  const d = state.decisions.find((x) => x.sid === s.sid);
  return !d ? '等你批准' : d.kind === 'question' ? '等你回答問題' : `等你批准：${d.summary}`;
}; // 清單上直接看得到在等什麼
function drawSide() {
  const q = $('q').value.trim().toLowerCase(),
    f = $('folder').value,
    el = $('folder'),
    sig = state.folders.join('|');
  if (el._s !== sig) {
    el._s = sig;
    el.replaceChildren(h('option', { value: '' }, '所有專案'), ...state.folders.map((p) => h('option', { value: p, title: p }, base(p))));
    el.value = state.folders.includes(f) ? f : '';
  }
  const inF = (s) => !el.value || s.cwd === el.value,
    hit = state.sessions
      .filter((s) => inF(s) && (!q || (s.title + ' ' + s.cwd).toLowerCase().includes(q)))
      .sort((a, b) => lifted(b) - lifted(a) || b.pin - a.pin),
    me = cur(),
    wait = state.sessions.filter((s) => s !== me && s.status === 'waiting'),
    done = state.sessions.filter((s) => s !== me && justDone(s)),
    top = [...wait, ...done],
    others = hit.filter((s) => !top.includes(s)),
    rows = others.filter((s, i) => i < 200 || s === me),
    rest = others.length; // 等你處理的、剛做完還沒看的固定在最上面，不受搜尋和專案篩選影響
  const deep =
    q && found.q === q
      ? found.list.map((x) => ({ x, s: state.sessions.find((s) => s.sid === x.sid) })).filter((y) => y.s && inF(y.s) && !hit.includes(y.s))
      : [];
  for (const id of picked) if (!state.sessions.some((s) => s.sid === id)) picked.delete(id);
  drawBulk([...hit.filter((s) => top.includes(s)), ...rows]);
  document.body.classList.toggle('attn', wait.length + done.length > 0);
  document.body.classList.toggle('ask', wait.length > 0);
  document.body.style.setProperty('--n', JSON.stringify(wait.length ? String(Math.min(99, wait.length)) : '✓')); // 窄視窗時寫在清單鈕上
  const s2 = JSON.stringify([
    picking && [...picked],
    sel,
    hit.length,
    [...top, ...rows].map((s) => [
      s.status === 'waiting' && waitText(s),
      groupOf(s),
      s.sid,
      s.title,
      s.status,
      running(s),
      ago(s.ts),
      s.elsewhere,
      s.pin,
      unread.has(s.sid),
    ]),
    found.busy,
    deep.map((y) => y.x),
  ]);
  const pickOne = (s) => {
    if (active(s)) return toast('這段對話還在執行，不能刪');
    picked.has(s.sid) ? picked.delete(s.sid) : picked.add(s.sid);
    drawSide();
  };
  const row = (s, snip, x) =>
    h(
      'div',
      {
        class:
          'itw' +
          (s.pin && !picking ? ' pinned' : '') +
          (s.status === 'waiting' ? ' wait' : s !== me && justDone(s) ? ' done' : '') +
          (s !== me && top.includes(s) && !popped.has(s.sid + s.status) ? ' in' : ''),
      },
      picking
        ? h('input', {
            type: 'checkbox',
            'data-pick': s.sid,
            'aria-label': '選取 ' + s.title,
            checked: picked.has(s.sid),
            onclick: (e) => {
              e.preventDefault();
              setTimeout(() => pickOne(s));
            },
          })
        : null,
      itemOf(s, snip, x),
      picking
        ? null
        : h(
            'div',
            { class: 'ra' },
            h(
              'button',
              {
                class: 'mo ghost ib',
                title: '更多操作',
                'aria-label': '更多操作：' + s.title,
                onclick: (e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  more(s, r.left, r.bottom + 2);
                },
              },
              icon('more'),
            ),
            h(
              'button',
              {
                class: 'pn ghost ib',
                'data-pin': s.sid,
                'aria-pressed': String(!!s.pin),
                title: s.pin ? '取消釘選' : '釘選在最上面',
                'aria-label': (s.pin ? '取消釘選：' : '釘選：') + s.title,
                onclick: () => label(s, { pin: !s.pin }),
              },
              icon('pin'),
            ),
          ),
    );
  const itemOf = (s, snip, x) =>
    h(
      'button',
      {
        'data-sid': s.sid,
        'aria-current': s.sid === sel ? 'true' : null,
        class: 'it' + (s.sid === sel ? ' on' : ''),
        title: s.title + '\n' + s.cwd,
        onclick: () => (picking ? pickOne(s) : select(s.sid, x && { sid: s.sid, ts: x.ts, r: x.r, q })),
        oncontextmenu: (e) => {
          e.preventDefault();
          more(s, e.clientX, e.clientY);
        },
      },
      h('i', { class: 'dot ' + (running(s) ? 'working' : unread.has(s.sid) && s.status !== 'waiting' ? 'new' : s.status) }),
      h('b', {}, s.title),
      snip
        ? h('small', { class: 'sn' }, snip)
        : h(
            'small',
            { 'data-act': running(s) ? s.sid : null },
            s.status === 'waiting'
              ? waitText(s)
              : `${base(s.cwd)}・${running(s) ? doing(s) : s !== me && justDone(s) ? '已完成，點一下看回覆' : s.elsewhere ? '開在終端機' : ago(s.ts)}`,
          ),
    );
  if ($('list')._s !== s2) {
    const on = $('list').contains(document.activeElement) && document.activeElement.dataset,
      at = on && (on.sid || on.pin || on.pick);
    $('list')._s = s2;
    $('list').replaceChildren(
      top.length
        ? h(
            'div',
            { class: 'now' },
            wait.length ? [h('div', { class: 'sec warn' }, `等你處理（${wait.length}）`), wait.map((s) => row(s))] : null,
            done.length ? [h('div', { class: 'sec ok' }, `剛完成（${done.length}）`), done.map((s) => row(s))] : null,
          )
        : '',
      ...rows.flatMap((s, i) =>
        !q && (i === 0 || groupOf(rows[i - 1]) !== groupOf(s)) ? [h('div', { class: 'sec' }, groupOf(s)), row(s)] : [row(s)],
      ),
      ...(deep.length ? [h('div', { class: 'sec' }, '對話內容有提到'), ...deep.map((y) => row(y.s, y.x.snip, y.x))] : []),
      found.busy
        ? h('div', { class: 'sec' }, '正在找對話內容…')
        : q && !hit.length && !deep.length
          ? h('div', { class: 'sec' }, '找不到符合的對話')
          : !q && !state.sessions.length
            ? h('div', { class: 'sec' }, '還沒有對話，在右邊輸入就能開始')
            : '',
      rest > rows.length ? h('div', { class: 'more' }, `還有 ${rest - rows.length} 段，用搜尋找`) : '',
    );
    if (at) {
      const b = [...$('list').querySelectorAll(on.pin ? '.pn' : on.pick ? '[data-pick]' : '.it')].find((x) =>
        Object.values(x.dataset).includes(at),
      );
      if (b) b.focus({ preventScroll: true });
    }
  } // 重畫後，鍵盤選到的那一段要接回來
  showOn();
  for (const el of $('list').querySelectorAll('[data-act]')) {
    const s = state.sessions.find((x) => x.sid === el.dataset.act),
      t = s && running(s) && `${base(s.cwd)}・${doing(s)}`;
    if (t && el.textContent !== t) el.textContent = t;
  } // 只換字、不重畫，按到一半才不會落空
  popped.clear();
  top.forEach((s) => popped.add(s.sid + s.status));
  const n = state.sessions.filter(active).length,
    l3 = state.later ? `${n ? `還有 ${n} 段對話，做完會自動` : '準備'}${state.later === 'update' ? '更新' : '重新啟動'}` : '';
  if ($('later')._s !== l3) {
    $('later')._s = l3;
    $('later').hidden = !l3;
    $('later').replaceChildren(h('span', {}, l3), h('button', { class: 'ghost', onclick: () => later('') }, '取消'));
  }
  const U = state.update;
  $('update').hidden = !U;
  if (U && $('update')._v !== U.version) {
    $('update')._v = U.version;
    $('manup').href = U.url;
    $('manup').title = '下載後解壓縮，蓋過原本的資料夾，再點 start.cmd';
    $('doup').title = `目前是 ${state.version}`;
    $('doup').textContent = `更新到 ${U.version}`;
  }
  const L = state.limits,
    s3 = JSON.stringify([L, Math.floor(Date.now() / 60000)]);
  if ($('limits')._s === s3) return;
  $('limits')._s = s3;
  if (!L.ts) return $('limits').replaceChildren(h('span', {}, '正在查剩餘額度…'));
  $('limits').replaceChildren(
    h(
      'div',
      { class: 'lh' },
      h('span', {}, '剩餘額度'),
      h(
        'button',
        {
          class: 'ghost ib',
          title: `${ago(L.ts)}更新，點一下重新查`,
          'aria-label': '重新查額度',
          onclick: () => act(() => post('/api/limits', {})),
        },
        icon('refresh'),
      ),
    ),
    ...L.items.map((x) =>
      h(
        'div',
        { class: x.left < 15 ? 'low' : x.left < 40 ? 'mid' : '' },
        h('div', { class: 'lr' }, h('span', {}, x.label), h('b', {}, x.left + '%')),
        h('div', { class: 'bar' }, h('i', { style: `width:${x.left}%` })),
        h('span', {}, until(x.resets)),
      ),
    ),
    L.note ? h('span', { class: 'all' }, L.note) : '',
    L.extra ? h('span', { class: 'all' }, L.extra) : '',
  );
}
// 換了對話：清單捲到看得到那一段（已經看得到就不動）
let shown = '';
function showOn() {
  const b = shown !== sel && $('list').querySelector('.it.on');
  if (!b) return;
  shown = sel;
  const r = b.getBoundingClientRect(),
    l = $('list').getBoundingClientRect(),
    n = $('list').querySelector('.now');
  if (r.top < (n ? n.getBoundingClientRect().bottom : l.top) || r.bottom > l.bottom) b.scrollIntoView({ block: 'center' });
}
function until(t) {
  // 距離重置還有多久
  const m = Math.round((new Date(t) - Date.now()) / 60000);
  if (!t || !(m > 0)) return '';
  return (m < 60 ? m + ' 分鐘' : m < 1440 ? Math.floor(m / 60) + ' 小時' : Math.floor(m / 1440) + ' 天') + '後重置';
}
// 搜尋對話內容：停下打字才查
let found = { q: '', list: [], busy: false },
  findT = 0;
function deepFind() {
  clearTimeout(findT);
  const q = $('q').value.trim().toLowerCase();
  found = { q: '', list: [], busy: q.length > 1 };
  drawSide();
  if (q.length < 2) return;
  findT = setTimeout(async () => {
    let list = [];
    try {
      list = await (await fetch('/api/search?q=' + encodeURIComponent(q))).json();
    } catch {
      /* 斷線 */
    }
    if ($('q').value.trim().toLowerCase() === q) {
      found = { q, list, busy: false };
      drawSide();
    }
  }, 350);
}
// 鍵盤：搜尋框按 ↓ 進清單、按 Enter 開第一個找到的；清單裡用 ↑ ↓ 移動，Esc 回輸入框
const rowsOf = () => {
  const all = [...$('list').querySelectorAll('.it')],
    hits = all.filter((x) => !x.closest('.now'));
  return $('q').value.trim() ? [...hits, ...all.filter((x) => x.closest('.now'))] : all;
};
$('q').addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const l = rowsOf();
  if (e.key === 'ArrowDown' && l.length) {
    e.preventDefault();
    l[0].focus();
  } else if (e.key === 'Enter' && $('q').value.trim() && l.length && !l[0].closest('.now')) {
    e.preventDefault();
    l[0].click();
  } else if (e.key === 'Escape' && !$('q').value) $('ta').focus();
});
$('list').addEventListener('keydown', (e) => {
  if (!e.target.classList.contains('it') || document.querySelector('.pop')) return;
  const l = rowsOf(),
    i = l.indexOf(e.target);
  if (e.key === 'ArrowDown' && l[i + 1]) {
    e.preventDefault();
    l[i + 1].focus();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    (l[i - 1] || $('q')).focus();
  } else if (e.key === 'Escape') $('ta').focus();
});
// 多選刪除
let picking = false;
const picked = new Set();
$('multi').onclick = () => {
  picking = !picking;
  picked.clear();
  drawSide();
};
function drawBulk(rows) {
  $('multi').textContent = picking ? '取消' : '多選';
  const el = $('bulk'),
    can = rows.filter((s) => !active(s)),
    all = can.length > 0 && can.every((s) => picked.has(s.sid));
  el.hidden = !picking;
  if (!picking) return;
  el.replaceChildren(
    h('span', {}, `已選 ${picked.size} 段`),
    h(
      'button',
      {
        onclick: () => {
          can.forEach((s) => (all ? picked.delete(s.sid) : picked.add(s.sid)));
          drawSide();
        },
      },
      all ? '全不選' : '全選',
    ),
    h('button', { class: 'danger', disabled: !picked.size, onclick: removePicked }, '刪除'),
  );
}
// 永久刪除，還是先放資源回收筒。取消是空的
const askDelete = (what) =>
  choose(`要刪除${what}嗎？對話紀錄、附上的檔案、改檔備份和終端機的輸入紀錄會一起清掉，專案裡的檔案不受影響。永久刪除後救不回來。`, [
    ['取消', ''],
    ['移到資源回收筒', 'bin'],
    ['永久刪除', 'gone', 'danger'],
  ]);
// 刪一段：畫面記著的草稿和標記也清掉。回傳還有幾個沒刪掉
async function removeOne(sid, how) {
  const { left } = await post('/api/delete', { sid, bin: how === 'bin' });
  drafts.delete(sid);
  unread.delete(sid);
  if (sel === sid) select('');
  drafts.delete(sid);
  keepDrafts();
  return left;
}
async function removePicked() {
  const ids = [...picked],
    bad = [];
  const how = await askDelete(`選取的 ${ids.length} 段對話`);
  if (!how) return;
  picking = false;
  picked.clear();
  drawSide();
  for (const [i, sid] of ids.entries()) {
    toast(`刪除中… ${i + 1} / ${ids.length}`);
    const s = state.sessions.find((x) => x.sid === sid);
    try {
      if (await removeOne(sid, how)) bad.push(`「${clip(s ? s.title : sid, 24)}」還有檔案被別的程式用著，下次開啟時會自動再刪`);
    } catch (e) {
      bad.push(`「${clip(s ? s.title : sid, 24)}」${e.message}`);
    }
  }
  await load();
  if (bad.length) tell(`刪了 ${ids.length - bad.length} 段，${bad.length} 段沒有刪乾淨：${bad.slice(0, 5).join('；')}`);
  else toast(how === 'bin' ? `已把 ${ids.length} 段移到資源回收筒` : `已永久刪除 ${ids.length} 段`);
}
// 專案資料夾搬家了：選新位置，同一個舊位置的對話一起改
async function relink(s) {
  const p = await pickFolder(`「${base(s.cwd)}」搬到哪裡了？`, s.cwd.replace(/[\\/][^\\/]+[\\/]*$/, ''));
  if (!p) return;
  const same = state.sessions.filter(
    (x) =>
      x.gone &&
      (x.cwd + '\\')
        .toLowerCase()
        .replace(/\//g, '\\')
        .startsWith((s.cwd + '\\').toLowerCase().replace(/\//g, '\\')),
  ).length;
  if (!(await confirmBox(`把 ${same} 段對話的資料夾從\n${s.cwd}\n改成\n${p}\n嗎？`, '改到新位置'))) return;
  toast('處理中，對話很長時要等一下…');
  act(async () => {
    const r = await post('/api/relink', { sid: s.sid, cwd: p });
    await load();
    fetchChat();
    if (r.skipped.length) tell(`改好 ${r.n} 段，${r.skipped.length} 段沒改：${r.skipped.slice(0, 5).join('；')}`);
    else toast(`改好了，${r.n} 段對話可以接續`);
  });
}
// 改名、釘選
const label = (s, b) =>
  act(async () => {
    await post('/api/label', { sid: s.sid, ...b });
    load();
  });
// 對話的更多操作（標題列 ⋯，或在左邊清單按右鍵）
function more(s, x, y) {
  popFrom = document.activeElement;
  document.querySelectorAll('.pop').forEach((p) => p.remove());
  const it = (t, fn, cls) =>
    h(
      'button',
      {
        class: cls,
        onclick: () => {
          p.remove();
          fn();
        },
      },
      t,
    );
  const p = h(
    'div',
    { class: 'pop' },
    it(s.pin ? '取消釘選' : '釘選在最上面', () => label(s, { pin: !s.pin })),
    it('改名…', async () => {
      const t = await confirmBox('對話名稱（清空就用回原本的）', '改名', s.title);
      if (t !== false) label(s, { title: t });
    }),
    it('改過的檔案…', () => changesBox(s)),
    s.undone ? it('取消剛才的檔案復原', () => undoBack(s)) : null,
    it('匯出成檔案（Markdown）', () => h('a', { href: '/api/export?sid=' + encodeURIComponent(s.sid), download: '' }).click()),
    s.gone ? it('重新指定專案資料夾…', () => relink(s)) : it('開啟專案資料夾', () => act(() => post('/api/open', { sid: s.sid }))),
    h('hr'),
    it(
      '刪除…',
      async () => {
        const how = await askDelete(`「${clip(s.title, 40)}」`);
        if (how)
          act(async () => {
            toast('刪除中…');
            const left = await removeOne(s.sid, how);
            toast(
              left
                ? '刪了，但還有檔案被別的程式用著，下次開啟時會自動再刪'
                : how === 'bin'
                  ? '已移到資源回收筒'
                  : '已永久刪除，沒有留下東西',
            );
            load();
          });
      },
      'danger',
    ),
  );
  document.body.append(p);
  p.style.left = Math.max(6, Math.min(x, innerWidth - p.offsetWidth - 6)) + 'px';
  p.style.top = Math.max(6, Math.min(y, innerHeight - p.offsetHeight - 6)) + 'px';
  p.firstChild.focus();
}
// 從按鈕打開的選單：再按一次關掉；下面放不下就往上開
function openPop(from, cls, fill) {
  const old = document.querySelector('.pop'),
    again = old && old._from && old._from.id === from.id;
  document.querySelectorAll('.pop').forEach((p) => p.remove());
  if (again) return null;
  popFrom = from;
  const p = h('div', { class: 'pop ' + cls });
  p._from = from;
  fill(p, () => p.remove());
  document.body.append(p);
  placePop(p);
  (p.querySelector('[aria-pressed=true]') || p.querySelector('button')).focus();
  return p;
}
function placePop(p) {
  const r = p._from.getBoundingClientRect(),
    below = innerHeight - r.bottom - 12,
    above = r.top - 12;
  p.style.maxHeight = '';
  const up = p.offsetHeight > below && above > below;
  p.style.maxHeight = (up ? above : below) + 'px';
  p.style.left = Math.max(6, Math.min(r.left, innerWidth - p.offsetWidth - 6)) + 'px';
  p.style.top = up ? 'auto' : r.bottom + 4 + 'px';
  p.style.bottom = up ? innerHeight - r.top + 4 + 'px' : 'auto';
}
// 選單：上下鍵移動，Esc 關掉後回到原本的地方
let popFrom = null;
document.addEventListener('keydown', (e) => {
  const p = document.querySelector('.pop');
  if (!p) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const b = [...p.querySelectorAll('button, summary')].filter((x) => x.checkVisibility()),
      i = b.indexOf(document.activeElement);
    b[(i + (e.key === 'ArrowDown' ? 1 : b.length - 1) + (i < 0 && e.key === 'ArrowUp' ? 1 : 0)) % b.length].focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    const f = popFrom && popFrom.isConnected ? popFrom : popFrom && popFrom.id ? $(popFrom.id) : null;
    (f || $('ta')).focus();
  }
});
$('scrim').onclick = () => document.body.classList.remove('nav');
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.pop, .mdl')) document.querySelectorAll('.pop').forEach((p) => p.remove());
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.pop').forEach((p) => p.remove());
    document.body.classList.remove('nav');
  }
  if (e.altKey && e.code === 'KeyN') {
    e.preventDefault();
    $('new').click();
  }
});
