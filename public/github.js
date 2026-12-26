'use strict';
// 左下角的連線狀態：Claude 帳號點開是健康檢查；GitHub 點開可以看每個帳號、重新登入或登入別的
function conn(el, state, title, who, text) {
  const sig = JSON.stringify([state, title, who, text]);
  if (el._s === sig) return;
  el._s = sig;
  el.className = 'ghost conn ' + state;
  el.title = title;
  el.replaceChildren(
    h('i', { class: 'dot' }),
    h('span', {}, who[0], who[1] ? h('b', {}, who[1]) : null, who[2] || null),
    h('small', {}, text),
  );
}
function drawLogin() {
  const L = state && state.login,
    [cls, text] = !L ? ['', '檢查中…'] : { ok: ['ok', '已連接'], none: ['bad', '沒有登入'], offline: ['warn', '連不上'] }[L.state];
  conn($('cl'), cls, (L && L.name ? L.name + '\n' : '') + '點一下看健康檢查', ['Claude', L ? L.name.split('@')[0] : ''], text); // 只顯示 @ 前面，截圖給別人看時才不會露出整個信箱
}
$('cl').onclick = () => healthBox();
const GH = { ok: ['ok', '已連接'], expired: ['bad', '登入過期，要重新登入'], offline: ['warn', '現在連不上 GitHub，晚點再試'] };
let gh = null; // { tool, list: [{ name, state }] }；null：還沒查到
function drawGh() {
  const l = gh ? gh.list : [],
    good = l.filter((x) => x.state === 'ok'),
    bad = l.find((x) => x.state !== 'ok'),
    one = good[0] || bad;
  const cls = !gh ? '' : good.length ? 'ok' : one ? GH[one.state][0] : 'none';
  const text = !gh ? '檢查中…' : good.length ? '已連接' : one ? { expired: '登入過期', offline: '連不上' }[one.state] : '沒有連接';
  const title = l.map((x) => `${x.name}：${GH[x.state][1]}`).join('\n') || '點一下登入 GitHub';
  conn($('gh'), cls, title, ['GitHub', one ? one.name : '', good.length > 1 ? `等 ${good.length} 個` : ''], text);
}
async function loadGh() {
  try {
    const r = await fetch('/api/github');
    if (r.ok) gh = await r.json();
  } catch {
    /* 斷線：保留上次的 */
  }
  drawGh();
}
function ghBox() {
  const list = h('div', { class: 'hl' }),
    note = h('p', { class: 'hn', role: 'status' }),
    row = h('div', { class: 'row' }),
    d = h('dialog', { class: 'health' }, h('b', {}, 'GitHub 帳號'), list, note, row);
  const say = (t) => (note.textContent = t);
  const button = (text, fn, cls = '') => h('button', { type: 'button', class: cls, onclick: fn }, text);
  const shut = () => button('關閉', () => d.close());
  const show = (msg = '') => {
    const l = gh ? gh.list : [];
    list.replaceChildren(
      ...l.map((x) =>
        h(
          'div',
          { class: 'hi ' + GH[x.state][0] },
          h('span', { class: 'hs' }, icon({ ok: 'check', bad: 'x', warn: 'ring' }[GH[x.state][0]])),
          h('div', {}, h('b', {}, x.name), h('span', {}, GH[x.state][1])),
        ),
      ),
    );
    const none = !gh
      ? '查不到，請再試一次'
      : !gh.tool
        ? '找不到 Git 的登入工具，請安裝或更新 Git for Windows'
        : '這台電腦還沒有登入 GitHub。登入後才能抓私人專案的最新版，也才推得上去';
    say(msg || (l.length ? '這是這台電腦的 Git 登入過的帳號，抓最新和推送時會用到。密碼不會經過 Claude Chat' : none));
    row.replaceChildren(
      ...[
        button('重新檢查', () => look()),
        !gh || gh.tool ? button(l.length ? '登入帳號…' : '登入 GitHub…', signIn, l.some((x) => x.state === 'ok') ? '' : 'primary') : null,
        shut(),
      ].filter(Boolean),
    );
  };
  const look = async (msg) => {
    say('檢查中…');
    row.replaceChildren(shut());
    await loadGh();
    show(msg);
  };
  const signIn = async () => {
    const stop = new AbortController(),
      end = () => stop.abort();
    d.addEventListener('close', end);
    say('已經打開瀏覽器，請在那裡登入 GitHub。登入好會自動更新。');
    row.replaceChildren(button('取消登入', end));
    let msg = '登入好了';
    try {
      await post('/api/login', {}, stop.signal);
    } catch (e) {
      msg = stop.signal.aborted ? '已取消登入' : e.message;
    }
    d.removeEventListener('close', end);
    await look(msg);
  };
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  look();
}
$('gh').onclick = ghBox;
drawLogin();
drawGh();
loadGh();
setInterval(() => {
  if (!document.hidden) loadGh();
}, 30 * 60000);
