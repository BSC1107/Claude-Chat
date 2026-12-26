'use strict';
// 抓最新：檢查專案、登入 GitHub、更新
// 抓最新：先檢查所有專案，勾選後才更新。取消勾選的會記住，下次預設不勾
$('pull').onclick = async () => {
  const b = $('pull');
  b.disabled = true;
  b.textContent = '檢查中…';
  let list, accs, d;
  try {
    ({ list, accounts: accs } = await post('/api/pull', {}));
  } catch (e) {
    return tell('沒有檢查成功：' + e.message);
  } finally {
    b.disabled = false;
    b.replaceChildren(icon('pull'), '抓最新');
  }
  let no = [];
  try {
    no = JSON.parse(localStorage.getItem('pullNo') || '[]');
  } catch {
    /* 當作沒有 */
  }
  const mark = { updated: 'check', same: 'check', skip: 'warn', error: 'x', none: 'minus' },
    on = new Map(); // on：專案 → 有沒有勾
  const line = (x) =>
    h('tr', { class: x.status, title: x.dir }, h('td', {}, icon(mark[x.status])), h('td', {}, x.name), h('td', {}, x.note));
  const go = h('button', { class: 'primary' }),
    close = h('button', { onclick: () => d.close() }),
    title = h('b', {}),
    body = h('div', { class: 'pl' });
  const ready = () => list.filter((x) => x.status === 'ready'),
    chosen = () => ready().filter((x) => on.get(x.dir));
  const count = () => {
    const n = chosen().length;
    go.hidden = !ready().length;
    go.disabled = !n;
    go.textContent = n ? `更新選取的 ${n} 個` : '更新';
  };
  // 要登入的專案：選這台電腦登入過的帳號，或打開瀏覽器登入別的。say 是上一步的結果
  const signIn = (say) => {
    const need = list.filter((x) => x.login);
    if (!need.length) return null;
    const box = h('div', { class: 'lg', role: 'group', 'aria-label': '登入 GitHub' }),
      names = need.map((x) => x.name).join('、'),
      lock = (v) => {
        go.disabled = v || !chosen().length;
        body.querySelectorAll('.pk input').forEach((x) => {
          x.disabled = v;
        });
      };
    const use = async (account) => {
      box.replaceChildren(h('p', {}, `正在用 ${account} 連線…`));
      lock(true);
      let msg = '';
      try {
        const r = await post('/api/pull', { only: need.map((x) => x.dir), account }),
          got = new Map(r.list.map((x) => [x.dir, x]));
        list = list.map((x) => got.get(x.dir) || x);
        if (r.accounts && r.accounts.length) accs = r.accounts;
        const bad = r.list.filter((x) => x.login);
        if (bad.length) msg = (bad.length < need.length ? `${need.length - bad.length} 個連上了。剩下的：` : '') + bad[0].note + '。';
      } catch (e) {
        msg = e.message;
      }
      if (d.isConnected) show(msg);
    };
    const add = async () => {
      const stop = new AbortController(),
        end = () => stop.abort();
      d.addEventListener('close', end);
      lock(true);
      box.replaceChildren(
        h('p', {}, '已經打開瀏覽器，請在那裡登入 GitHub。登入好會自動繼續。'),
        h('div', { class: 'acts' }, h('button', { onclick: end }, '取消登入')),
      );
      box.querySelector('button').focus();
      let r,
        msg = '';
      try {
        r = await post('/api/login', {}, stop.signal);
        accs = r.accounts;
        loadGh();
        msg = '登入好了，請選要用的帳號。';
      } catch (e) {
        msg = stop.signal.aborted ? '' : e.message;
      }
      d.removeEventListener('close', end);
      if (!d.isConnected) return;
      if (r && r.added.length === 1) return use(r.added[0]);
      show(msg);
    };
    const mine = (x) => need.some((n) => (n.owner || '').toLowerCase() === x.toLowerCase()),
      sorted = [...(accs || [])].sort((x, y) => mine(y) - mine(x)); // 和專案同名的帳號最可能對，排前面
    box.append(
      ...[
        say ? h('p', { class: 'say', role: 'status' }, say) : null,
        h(
          'p',
          {},
          h('b', {}, names),
          !accs
            ? ' 連不上 GitHub，這台電腦也找不到 Git 的登入工具。請更新 Git for Windows 再試。'
            : sorted.length
              ? ' 要用哪個 GitHub 帳號？'
              : ' 要先登入 GitHub。',
        ),
        accs
          ? h(
              'div',
              { class: 'acts' },
              sorted.map((x) => h('button', { onclick: () => use(x) }, x)),
              h('button', { onclick: add }, sorted.length ? '登入其他帳號…' : '登入 GitHub…'),
            )
          : null,
        sorted.length ? h('small', {}, '連得上才會記住，以後不用再選。') : null,
      ].filter(Boolean),
    );
    return box;
  };
  const show = (say) => {
    const now = ready(),
      other = list.filter((x) => x.status !== 'ready');
    for (const x of now) if (!on.has(x.dir)) on.set(x.dir, !x.big && !no.includes(x.dir));
    title.textContent = now.length ? `${now.length} 個專案有新版，要更新哪些？` : '沒有可以更新的專案';
    close.textContent = now.length ? '先不要' : '知道了';
    const box = signIn(say);
    body.replaceChildren(
      ...(box ? [box] : []),
      ...now.map((x) =>
        h(
          'label',
          { class: 'pk', title: x.dir },
          h('input', {
            type: 'checkbox',
            checked: on.get(x.dir),
            onchange: (e) => {
              on.set(x.dir, e.target.checked);
              count();
            },
          }),
          h(
            'span',
            {},
            h('b', {}, x.name),
            x.from ? h('small', {}, '　來源 ' + x.from) : null,
            h('small', { class: x.big ? 'big' : '' }, x.note + (x.big ? '，更新很大，確定需要再勾' : '')),
            h('small', {}, '最新：' + x.last),
          ),
        ),
      ),
      ...(other.length
        ? [
            h(
              'details',
              { open: !now.length || other.some((x) => x.status === 'error' || x.status === 'skip') },
              h('summary', {}, `其他 ${other.length} 個專案`),
              h('table', {}, other.map(line)),
            ),
          ]
        : []),
    );
    count();
    if (d && d.isConnected) (body.querySelector('.lg button') || (go.hidden || go.disabled ? close : go)).focus(); // 重畫後焦點要接回來
  };
  go.onclick = async () => {
    const pick = chosen(),
      all = ready(),
      seen = all.map((x) => x.dir);
    store(
      'pullNo',
      JSON.stringify([...no.filter((p) => !seen.includes(p)), ...all.filter((x) => !pick.includes(x) && !x.big).map((x) => x.dir)]),
    );
    go.disabled = close.disabled = true;
    body.querySelectorAll('input, .lg button').forEach((x) => {
      x.disabled = true;
    });
    go.textContent = '更新中…';
    try {
      const r = (await post('/api/pull', { only: pick.map((x) => x.dir) })).list,
        ok = r.filter((x) => x.status === 'updated').length;
      title.textContent = ok === r.length ? `更新好了，共 ${ok} 個專案` : `更新了 ${ok} 個，${r.length - ok} 個沒有更新`;
      body.replaceChildren(h('table', {}, r.map(line)));
      go.remove();
      if (r.some((x) => x.self))
        close.before(
          h(
            'button',
            {
              class: 'primary',
              onclick: () => {
                d.close();
                restart();
              },
            },
            '重新啟動 Claude Chat',
          ),
        );
      close.textContent = '知道了';
    } catch (e) {
      title.textContent = '沒有更新成功：' + e.message;
      go.remove();
      close.textContent = '知道了';
    }
    close.disabled = false;
  };
  d = h('dialog', { class: 'pulls' }, title, body, h('div', { class: 'row' }, close, go));
  show();
  d.addEventListener('cancel', (e) => {
    if (close.disabled) e.preventDefault();
  });
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
};
