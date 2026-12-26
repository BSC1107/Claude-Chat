'use strict';
// 健康檢查：看哪裡有問題、怎麼處理；更新或退回 Claude 核心
const HEALTH = { ok: ['check', '正常'], warn: ['ring', '注意'], bad: ['x', '有問題'] };
// 按了就能處理的：[按鈕, 網址, 先問的話]
const FIXES = {
  keep: ['不要自動刪', '/api/keep', '要讓對話一直留著嗎？會改 Claude Code 的設定，終端機也一樣有效。之後要刪，就自己在這裡刪。'],
  sweep: [
    '清掉',
    '/api/sweep',
    '要清掉以前刪掉的對話留下的東西嗎？包含改檔備份、暫存，和終端機按 ↑ 會出現的舊輸入。現有的對話不受影響，清掉後不能復原。',
  ],
};
let coreStep = () => {}; // 更新核心時，把進度寫在畫面上（app.js 收到即時更新會呼叫）
function healthBox() {
  const list = h('div', { class: 'hl' }),
    note = h('p', { class: 'hn', role: 'status' }),
    row = h('div', { class: 'row' }),
    d = h('dialog', { class: 'health' }, h('b', {}, '健康檢查'), list, note, row);
  let busyNow = false;
  const button = (text, fn, cls = '') => h('button', { type: 'button', class: cls, disabled: busyNow, onclick: fn }, text);
  const shut = () => button('關閉', () => d.close());
  const say = (t) => (note.textContent = t);
  const draw = ({ items, core, report }) => {
    list.replaceChildren(
      ...items.map((x) =>
        h(
          'div',
          { class: 'hi ' + x.state },
          h('span', { class: 'hs', title: HEALTH[x.state][1] }, icon(HEALTH[x.state][0])),
          h('div', {}, h('b', {}, x.name), h('span', {}, x.who ? `已登入：${x.who}` : x.text), x.fix ? h('small', {}, x.fix) : null),
          FIXES[x.action] ? button(FIXES[x.action][0], () => fix(...FIXES[x.action])) : null,
        ),
      ),
    );
    const n = items.filter((x) => x.state === 'bad').length;
    const few = items.filter((x) => x.state === 'warn').length;
    say(n ? `有 ${n} 項要處理` : few ? `沒有大問題，${few} 項可以順手看一下` : '一切正常');
    const fresh = core && core.latest && core.latest !== core.version;
    row.replaceChildren(
      ...[
        core && core.back ? button(`核心退回 ${core.back}`, () => change('back', core.back)) : null,
        button('複製報告', () => act(() => navigator.clipboard.writeText(report).then(() => toast('已複製')))),
        fresh ? button('更新核心', () => change('update', core.latest)) : null,
        shut(),
      ].filter(Boolean),
    );
  };
  const look = async (after) => {
    say('檢查中，大約 10 秒…');
    row.replaceChildren(shut());
    try {
      const r = await fetch('/api/health');
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      draw(j);
      if (after) say(after);
    } catch (e) {
      say('檢查不了：' + e.message);
    }
  };
  const fix = async (text, url, ask) => {
    if (!(await confirmBox(ask, text))) return;
    try {
      await post(url, {});
      await look('好了');
    } catch (e) {
      say('沒有成功：' + e.message);
    }
  };
  const change = async (action, version) => {
    const ask =
      action === 'back'
        ? `要把 Claude 核心換回 ${version} 嗎？之後開始的對話會用它，正在執行的不受影響。`
        : `要把 Claude 核心更新到 ${version} 嗎？會先下載到旁邊，真的跑過一次沒問題才換上，不行就維持原本的。大約一分鐘，會用掉一則短訊息的額度，這段時間可以照常使用。`;
    if (!(await confirmBox(ask, action === 'back' ? '換回' : '更新'))) return;
    row.replaceChildren(shut());
    coreStep = (t) => t && say(t + '…');
    try {
      const r = await post('/api/core', { action });
      await look(`已經換成 ${r.version}，之後開始的對話會用它`);
    } catch (e) {
      await look('沒有換成功，還是用原本的：' + e.message);
    } finally {
      coreStep = () => {};
    }
  };
  d.addEventListener('close', () => {
    coreStep = () => {};
    d.remove();
  });
  document.body.append(d);
  d.showModal();
  look();
}
