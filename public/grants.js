'use strict';
// 允許過的操作：按過「以後同類不用問」的，看得到、可以取消
async function grantsBox() {
  const list = h('div', { class: 'hl' }),
    note = h('p', { class: 'hn', role: 'status' }, '讀取中…'),
    d = h(
      'dialog',
      { class: 'health' },
      h('b', {}, '允許過的操作'),
      h('p', { class: 'hn' }, '這些以後不會再問你。推送、大量刪除這類高風險的，就算在這裡也一樣會先問。'),
      list,
      note,
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => d.close() }, '關閉')),
    );
  const look = async () => {
    try {
      const r = await fetch('/api/grants');
      const all = await r.json();
      if (!r.ok) throw new Error(all.error);
      const groups = new Map();
      for (const x of all) groups.set(x.scope, [...(groups.get(x.scope) || []), x]);
      list.replaceChildren(
        ...[...groups].flatMap(([scope, items]) => [
          h('div', { class: 'sec', title: scope }, /[\\/]/.test(scope) ? base(scope) : scope),
          ...items.map((x) =>
            h(
              'div',
              { class: 'hi' },
              h('div', {}, h('span', { title: x.rule }, x.text), x.shared ? h('small', {}, '寫在專案的共用設定裡') : null),
              h('button', { type: 'button', onclick: () => drop(x) }, '取消允許'),
            ),
          ),
        ]),
      );
      note.textContent = all.length ? '' : '目前沒有。批准時按「以後同類不用問」，就會出現在這裡。';
    } catch (e) {
      note.textContent = '讀不到：' + e.message;
    }
  };
  const drop = async ({ file, kind, rule }) => {
    try {
      await post('/api/revoke', { file, kind, rule });
      await look();
      note.textContent = '取消了，下次會先問你。正在執行的對話可能要重新開始才會照新的。';
    } catch (e) {
      note.textContent = e.message;
    }
  };
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  look();
}
