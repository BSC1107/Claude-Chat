'use strict';
// 設定：重新啟動、更新、字體、深淺色、快捷鍵
const later = (kind) =>
  act(async () => {
    await post('/api/later', { kind });
    await load();
  });
async function restart() {
  const n = state ? state.sessions.filter(active).length : 0;
  if (n) {
    const v = await choose(`還有 ${n} 段對話在執行。可以等它們都做完再自動重新啟動，現在就重新啟動會中斷它們。`, [
      ['取消', ''],
      ['現在就重新啟動', 'now', 'danger'],
      ['做完再重新啟動', 'later', 'primary'],
    ]);
    if (v === 'later') return later('restart');
    if (!v) return;
  } else if (!(await confirmBox('要重新啟動 Claude Chat 嗎？對話紀錄都會留著。', '重新啟動'))) return;
  act(async () => {
    const { pid } = await post('/api/restart', { force: true });
    await comeBack(pid);
  });
}
async function comeBack(pid) {
  // 等新的程式起來，再重新載入畫面
  es.close();
  toast('重新啟動中…');
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 300));
    try {
      const s = await (await fetch('/api/state')).json();
      if (s.pid !== pid) {
        leave.quiet = true;
        return location.reload();
      }
    } catch {
      /* 還沒起來 */
    }
  }
  throw new Error('重新啟動沒有成功，請關掉視窗，再點一次 start.cmd');
}
$('doup').onclick = async () => {
  const n = state.sessions.filter(active).length;
  if (n) {
    if (await confirmBox(`還有 ${n} 段對話在執行。要等它們都做完，再自動更新到 ${state.update.version} 嗎？`, '做完再更新'))
      later('update');
    return;
  }
  if (!(await confirmBox(`要更新到 ${state.update.version} 嗎？會自動下載、換好再重新啟動，對話和設定都會留著。`, '更新'))) return;
  $('doup').disabled = true;
  $('doup').textContent = '更新中，請等一下…';
  try {
    const { pid } = await post('/api/update', {});
    await comeBack(pid);
  } catch (e) {
    $('doup').disabled = false;
    $('update')._v = '';
    draw();
    tell(e.message);
  }
};
// 字體大小：只放大對話、清單和輸入框
const zoomTo = (z) => {
  z = Math.min(160, Math.max(80, z));
  document.documentElement.style.setProperty('--z', z / 100);
  store('zoom', z);
  grow();
  return z;
};
let zoomNow = zoomTo(Number(localStorage.getItem('zoom')) || 100);
$('set').onclick = (e) =>
  openPop(e.currentTarget, 'mm', (p, close) => {
    const size = h('button', { type: 'button', title: '回到 100%', onclick: () => set(100) }, zoomNow + '%'),
      set = (z) => {
        zoomNow = zoomTo(z);
        size.textContent = zoomNow + '%';
      };
    const looks = [
        ['淺色', true],
        ['深色', false],
      ].map(([t, on]) =>
        h(
          'button',
          {
            type: 'button',
            onclick: () => {
              light(on);
              mark();
            },
          },
          t,
        ),
      ),
      mark = () =>
        looks.forEach((b, i) => b.setAttribute('aria-pressed', String((i === 0) === document.documentElement.classList.contains('light'))));
    mark();
    p.append(
      h('div', { class: 'sec' }, '字體大小'),
      h(
        'div',
        { class: 'eff' },
        h('button', { type: 'button', 'aria-label': '縮小', onclick: () => set(zoomNow - 10) }, 'A−'),
        size,
        h('button', { type: 'button', 'aria-label': '放大', onclick: () => set(zoomNow + 10) }, 'A＋'),
      ),
      h('div', { class: 'sec' }, '畫面'),
      h('div', { class: 'eff' }, looks),
      h('hr', {}),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            close();
            help();
          },
        },
        icon('keys'),
        '快捷鍵',
      ),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            close();
            healthBox();
          },
        },
        icon('check'),
        '健康檢查',
      ),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            close();
            grantsBox();
          },
        },
        icon('shield'),
        '允許過的操作',
      ),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            close();
            act(async () => {
              await post('/api/shortcut');
              toast('桌面和開始功能表有「Claude Chat」圖示了，以後點它就能打開');
            });
          },
        },
        icon('desk'),
        '建立桌面圖示',
      ),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            close();
            restart();
          },
        },
        icon('refresh'),
        '重新啟動',
      ),
      h('small', {}, 'Claude Chat ' + ((state && state.version) || '')),
    );
  });
// 快捷鍵說明
const KEYS = [
  ['Enter', '送出'],
  ['Shift+Enter', '換行'],
  ['/', '選指令'],
  ['@', '選專案裡的檔案'],
  ['↑ / ↓', '叫回之前說過的話（輸入框是空的時候）'],
  ['Shift+Tab', '切換授權'],
  ['Esc', '叫停'],
  ['Alt+N', '開新對話'],
  ['Ctrl+K', '找對話（↓ 進清單，Enter 打開）'],
  ['Alt+Y', '批准'],
  ['Alt+A', '批准，以後同類不用問'],
  ['Alt+X', '拒絕'],
  ['Ctrl+V', '貼上文字、圖片或檔案'],
  ['?', '打開這份說明（游標不在輸入框時）'],
];
function help() {
  const d = h(
    'dialog',
    {
      onclick: (e) => {
        if (e.target === d) d.close();
      },
    },
    h('b', {}, '快捷鍵'),
    h(
      'table',
      { class: 'keys' },
      KEYS.map(([k, t]) => h('tr', {}, h('td', {}, h('kbd', {}, k)), h('td', {}, t))),
    ),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => d.close() }, '關閉')),
  );
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
}
$('help').onclick = help;
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'KeyK' && !document.querySelector('dialog[open]')) {
    e.preventDefault();
    if (matchMedia('(max-width: 760px)').matches) document.body.classList.add('nav');
    $('q').focus();
    $('q').select();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === '?' && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && !document.querySelector('dialog[open]')) {
    e.preventDefault();
    help();
  }
});
