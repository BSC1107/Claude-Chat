'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { open, until, wait } = require('./app');
const { page, skip } = require('./browser');
const SHOTS = process.env.CHAT_SHOTS; // 給了資料夾就順便存截圖，改版時可以看

const setup = async (t) => {
  const a = await open(t),
    long = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行`).join('\n\n');
  const ids = {
      a: a.chat('Shop', '結帳金額算錯', ['查一下運費', long], 5),
      b: a.chat('Shop', '首頁輪播圖', ['改成自動播放', '完成，改了**兩個**地方'], 60 * 24 * 3),
      c: a.chat('Blog', '文章分頁', ['加上分頁', '好了'], 60 * 24 * 90),
    },
    p = await page(t, a);
  return { a, ids, p, shot: async (n) => SHOTS && p.shot(path.join(SHOTS, n + '.png')) };
};
const send = async (p, text) => {
  await p.js(`$('ta').focus()`);
  await p.type(text);
  await p.key('Enter');
};

test('畫面：送訊息、換授權和模型、批准、叫停', { skip }, async (t) => {
  const { ids, p, a, shot } = await setup(t);
  await p.click('.it', '結帳金額算錯');
  await p.see(`$('msgs').textContent.includes('查一下運費')`);
  await shot('chat');
  await send(p, '你好');
  await p.see(`$('msgs').textContent.includes('收到：你好')`);
  await p.click('#omode');
  await p.click('.pop button', '只規劃');
  await until(async () => (await a.one(ids.a)).mode === 'plan', '授權改成只規劃');
  await p.js(`$('ta').focus()`);
  await p.key('Tab', { shift: true });
  await until(async () => (await a.one(ids.a)).mode === 'auto', 'Shift+Tab 換授權');
  await p.click('#omodel');
  await shot('model');
  await p.click('.pop button', 'Haiku');
  await until(async () => (await a.one(ids.a)).model === 'haiku', '換模型');
  await p.key('Escape');
  assert.strictEqual(await p.js('document.activeElement.id'), 'omodel');
  await send(p, '批准');
  await p.see(`!!document.querySelector('.card.perm')`);
  await shot('approve');
  await p.js(`$('log').scrollTop = 0`);
  await p.see(`!$('latest').hidden && $('latest').textContent === '有事等你處理'`);
  await wait(600);
  await p.key('y', { alt: true });
  await p.see(`$('msgs').textContent.includes('已批准')`);
  await send(p, '危險');
  await p.see(`!!document.querySelector('.card.risk')`);
  await wait(600);
  await p.key('y', { alt: true });
  await wait(300);
  assert.ok(await p.js(`!!document.querySelector('.card.risk')`), '高風險的不能用鍵盤批准');
  await shot('risk');
  await p.key('x', { alt: true });
  await p.see(`$('msgs').textContent.includes('被拒絕')`);
  await send(p, '慢');
  await p.see(`$('prog').textContent.includes('閱讀 cart.js') && /秒/.test($('prog').textContent)`);
  await shot('working');
  await p.js(`$('ta').focus()`);
  await p.key('Escape');
  await p.see(`!$('prog').textContent && $('msgs').textContent.includes('已叫停')`);
  assert.deepStrictEqual(p.errors, []);
});
test('畫面：清單、搜尋、新對話、多選、設定、窄視窗', { skip }, async (t) => {
  const { p, a, shot } = await setup(t);
  const groups = await p.js(`[...document.querySelectorAll('#list > .sec')].map((x) => x.textContent)`);
  assert.match(groups.join(), /^(今天|昨天),7 天內,更早$/); // 半夜跑測試時，5 分鐘前會是昨天
  await p.key('k', { ctrl: true });
  await p.type('自動播放');
  await p.click('.it', '首頁輪播圖');
  await p.see(`$('msgs').textContent.includes('改了兩個地方')`);
  await p.js(`$('q').value = ''; deepFind()`);
  await p.key('k', { ctrl: true });
  await p.type('文章');
  await wait(100);
  await p.key('Enter');
  await p.see(`cur() && cur().title === '文章分頁'`);
  await p.js(`$('q').value = ''; deepFind()`); // 只用鍵盤也能找到和打開
  await p.key('k', { ctrl: true });
  await p.key('ArrowDown');
  await p.key('ArrowDown');
  const on = await p.js('document.activeElement.dataset.sid');
  assert.ok(on);
  await p.js(`$('list')._s = ''; drawSide()`);
  assert.strictEqual(await p.js('document.activeElement.dataset.sid'), on, '清單重畫後焦點還在');
  assert.strictEqual(
    await p.js(`md('| 指令 | 說明 |\\n|---|---|\\n| \`a | b\` | x \\\\| y |').querySelectorAll('td').length`),
    2,
    '表格格子裡可以有直線',
  );
  await p.key('n', { alt: true });
  await p.see(`!!document.querySelector('.start')`);
  await shot('new');
  await p.click('.projs button', 'Blog');
  await send(p, '新的事');
  await p.see(`$('msgs').textContent.includes('收到：新的事')`);
  assert.strictEqual((await a.state()).sessions.find((s) => s.title === '新的事').cwd, a.proj('Blog'));
  await p.click('#multi');
  await p.see(`!$('bulk').hidden`);
  await p.click('#multi');
  await p.see(`$('bulk').hidden`);
  await p.click('#set');
  await shot('settings');
  await p.click('.pop button', 'A＋');
  assert.strictEqual(await p.js('localStorage.zoom'), '110');
  await p.click('.pop button', '淺色');
  assert.ok(await p.js(`document.documentElement.classList.contains('light')`));
  await shot('light');
  await p.key('Escape');
  await p.size(400, 740);
  await p.see(`getComputedStyle($('side')).visibility === 'hidden'`);
  assert.ok(await p.js('document.documentElement.scrollWidth <= innerWidth'), '窄視窗不能左右捲');
  await shot('narrow');
  await p.click('.navb');
  await p.see(`getComputedStyle($('side')).visibility === 'visible'`);
  await wait(300);
  await p.click('.it', '首頁輪播圖');
  await p.see(`!document.body.classList.contains('nav')`);
  assert.deepStrictEqual(p.errors, []);
});
test('畫面：清單上的圖釘，按一下釘選，再按一下取消', { skip }, async (t) => {
  const { ids, p, a, shot } = await setup(t);
  const pin = `[data-pin="${ids.c}"]`,
    first = () => p.js(`document.querySelector('#list .it').dataset.sid`);
  await p.see(`!!document.querySelector('${pin}')`);
  assert.notStrictEqual(await first(), ids.c);
  await p.click(pin);
  await until(async () => (await a.one(ids.c)).pin, '釘選');
  await p.see(`document.querySelector('${pin}').getAttribute('aria-pressed') === 'true'`);
  assert.strictEqual(await first(), ids.c, '釘選的排到最上面');
  assert.strictEqual(await p.js('sel'), '', '按圖釘不會點進那段對話');
  assert.strictEqual(await p.js('document.activeElement.dataset.pin'), ids.c, '重畫後焦點還在圖釘上');
  await shot('pin');
  await p.click(pin);
  await until(async () => !(await a.one(ids.c)).pin, '取消釘選');
  await p.see(`document.querySelector('${pin}').getAttribute('aria-pressed') === 'false'`);
  assert.notStrictEqual(await first(), ids.c);
  assert.deepStrictEqual(p.errors, []);
});

test('畫面：正在看的對話留在原本的位置，只標示出來', { skip }, async (t) => {
  const { ids, p, shot } = await setup(t);
  const order = () => p.js(`[...document.querySelectorAll('#list .it')].map((x) => x.dataset.sid).join()`),
    before = await order();
  await p.click('.it', '文章分頁');
  await p.see(`$('msgs').textContent.includes('加上分頁')`);
  assert.strictEqual(await order(), before);
  assert.strictEqual(await p.js(`[...document.querySelectorAll('#list [aria-current=true]')].map((x) => x.dataset.sid).join()`), ids.c);
  assert.notStrictEqual(await p.js(`getComputedStyle(document.querySelector('.it.on')).boxShadow`), 'none');
  await shot('current');
  await p.click('.it', '首頁輪播圖');
  await send(p, '慢');
  await p.see(`running(cur())`);
  assert.ok(
    !(await p.js(`[...document.querySelectorAll('#list .sec')].some((x) => x.textContent === '執行中')`)),
    '自己在看的不移到「執行中」',
  );
  await p.see(`![...document.querySelectorAll('#list .sec')].some((x) => x.textContent === '7 天內')`); // 送出後會移到「今天」，等清單排好再點，不然會點空
  await p.click('.it', '文章分頁');
  await p.see(`[...document.querySelectorAll('#list .sec')].some((x) => x.textContent === '執行中')`);
  await p.js(
    `document.body.style.height = '480px'; $('list').style.minHeight = 0; $('list').scrollTop = 0; select('${ids.b}'); select('${ids.c}')`,
  );
  assert.ok(
    await p.js(`document.querySelector('.it.on').getBoundingClientRect().bottom <= $('list').getBoundingClientRect().bottom + 1`),
    '換過去的那段看得到',
  );
  assert.deepStrictEqual(p.errors, []);
});

test('畫面：內容再長，詢問框和訊息都不會撐出畫面', { skip }, async (t) => {
  const { p, shot } = await setup(t);
  await p.click('.it', '結帳金額算錯');
  await p.see(`$('msgs').textContent.includes('查一下運費')`);
  const wide = await p.js(`(async () => {
    const x = 'node -e "' + 'v.lastSessionId.slice(0,8),'.repeat(30) + '"', q = 'x'.repeat(400), bad = [];
    const cards = {
      指令: { tool: 'Bash', detail: 'cd /d/Project; ' + x, risk: '推送到遠端（push）' },
      一般: { tool: 'Bash', detail: x, canAlways: true },
      其他: { tool: 'WebFetch', summary: '讀取 https://example.com/' + q, detail: q },
      計畫: { tool: 'ExitPlanMode', detail: '# ' + q + '\\n\\n' + q + '\\n\\n| a | b |\\n|---|---|\\n| ' + q + ' | ' + q + ' |\\n\\n\`\`\`\\n' + x + '\\n\`\`\`' },
      改檔: { tool: 'Edit', summary: '修改 ' + q, diff: { file: q, edits: [[q, x]] } },
      提問: { kind: 'question', questions: [{ question: q, options: [{ label: q, description: q }, { label: 'b' }] }] },
    };
    for (const width of ['', '360px']) {
      $('main').style.width = width;
      for (const [k, d] of Object.entries(cards)) {
        const c = card({ id: 'x', ...d });
        $('pend').replaceChildren(c);
        const room = $('box').getBoundingClientRect().right;
        const out = [c, ...c.querySelectorAll('.row > *, label')].some((e) => e.getBoundingClientRect().right > room + 1);
        if (out || $('log').scrollWidth > $('log').clientWidth) bad.push(k + width);
      }
    }
    $('main').style.width = '';
    $('pend').replaceChildren(card({ id: 'x', ...cards.指令 }));
    $('log').scrollTop = 1e9;
    return bad;
  })()`);
  await shot('long');
  assert.deepStrictEqual(wide, []);
  await send(p, 'y'.repeat(500));
  await p.see(`$('msgs').textContent.includes('收到：yyy')`);
  assert.ok(await p.js(`$('log').scrollWidth <= $('log').clientWidth`), '訊息裡的長字串');
  assert.deepStrictEqual(p.errors, []);
});

test('畫面：輕輕往上捲就捲得動；往上看時有新訊息、接上更早的，內容都不會跳', { skip }, async (t) => {
  const a = await open(t);
  const talk = Array.from({ length: 400 }, (_, i) => `第 ${i} 則，說一些話\n\n再一行`);
  const sid = a.chat('Shop', '很長的對話', talk, 5);
  const p = await page(t, a);
  const gap = () => p.js(`$('log').scrollHeight - $('log').scrollTop - $('log').clientHeight`);
  await p.click('.it', '很長的對話');
  await p.see(`$('msgs').textContent.includes('第 399 則')`);
  await wait(500);
  assert.ok((await gap()) < 2, '一開始在最底');
  await p.wheel(-8, 10); // 觸控板：一次只動一點點
  await wait(300);
  assert.ok((await gap()) >= 70, '捲得上去，不會一直被拉回最底：' + (await gap()));

  await p.js(`$('log').scrollTop -= 1500`);
  await wait(200);
  await p.js(
    `window._eye = [...$('msgs').children].find((x) => x.getBoundingClientRect().top > 200); window._y = _eye.getBoundingClientRect().top; 1`,
  );
  const same = () => p.js(`_eye.isConnected && Math.abs(_eye.getBoundingClientRect().top - _y) < 2`);
  await a.post('/api/send', { sid, text: '新的一句' });
  await p.see(`$('msgs').textContent.includes('收到：新的一句')`);
  await wait(200);
  assert.ok(await same(), '有新訊息時，正在看的留在原地、沒有重畫');
  const had = await p.js('chat.msgs.length');
  await p.js('older()');
  assert.ok((await p.js('chat.msgs.length')) > had, '接上更早的');
  assert.ok(await same(), '接上更早的時，正在看的留在原地');
  for (let i = 0; i < 40 && (await p.js('chat.msgs.length < chat.total')); i++) {
    await p.js(`$('log').scrollTop -= 2000`);
    await wait(150);
  }
  await p.see(`$('msgs').textContent.includes('第 0 則')`, '一直往上捲，會自己接到第一則');
  assert.deepStrictEqual(p.errors, []);
});

test('畫面：附圖可以點開看，送出前、送出後、重新打開都行', { skip }, async (t) => {
  const { a, ids, p, shot } = await setup(t);
  const png = `(() => { const c = document.createElement('canvas'); c.width = 600; c.height = 300; const x = c.getContext('2d'); x.fillStyle = '#d98a66'; x.fillRect(0, 0, 600, 300); return c.toDataURL('image/png').split(',')[1]; })()`;
  const zoomed = async (what) => {
    await p.see(`(() => { const i = document.querySelector('dialog.zoom[open] img'); return i && i.naturalWidth === 600; })()`, what);
    await p.click('dialog.zoom img');
    await p.see(`!document.querySelector('dialog.zoom')`);
  };
  await p.click('.it', '首頁輪播圖');
  await p.see(`$('msgs').textContent.includes('改成自動播放')`);
  const data = await p.js(png);
  await p.js(`draft().imgs.push({ type: 'image/png', data: '${data}' }); chips()`);
  await p.click('#chips .thumb');
  await zoomed('送出前');
  await send(p, '看圖');
  await p.see(`$('msgs').textContent.includes('收到：看圖')`);
  await p.see(`(document.querySelector('.msg .thumb img') || {}).naturalWidth === 600`);
  await shot('pics');
  assert.ok(!(await p.js(`$('msgs').textContent.includes('［附圖')`)));
  await p.click('.msg .thumb');
  await zoomed('送出後');

  // 沒在執行的對話：從紀錄檔讀
  const id = '11111111-2222-4333-8444-555555555555';
  const content = [
    { type: 'text', text: '舊圖' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
  ];
  fs.appendFileSync(
    path.join(a.cfg, 'projects', 'Blog', ids.c + '.jsonl'),
    JSON.stringify({ type: 'user', uuid: id, cwd: a.proj('Blog'), timestamp: new Date().toISOString(), message: { content } }) + '\n',
  );
  await p.click('.it', '文章分頁');
  await p.click('.msg .thumb');
  await zoomed('紀錄裡的');
  const pic = (q) => fetch(`${a.url}/api/pic?sid=${ids.c}&${q}`).then((r) => r.status);
  assert.deepStrictEqual([await pic('id=' + id), await pic('id=' + id + '&i=5'), await pic('id=../../x')], [200, 404, 400]);
  assert.deepStrictEqual(p.errors, []);
});

test('畫面：關視窗前，還有對話在執行才問；按取消就留著', { skip }, async (t) => {
  const { p, a, ids } = await setup(t);
  await p.click('.it', '結帳金額算錯');
  await send(p, '慢');
  await p.see(`running(cur())`);
  p.cmd('Page.close');
  await until(() => p.dialogs.join() === 'beforeunload', '關掉之前先問');
  await wait(400);
  await p.cmd('Page.handleJavaScriptDialog', { accept: false });
  await p.see(`$('toast').textContent.includes('沒有關閉')`);
  assert.strictEqual((await a.one(ids.a)).status, 'working');
  p.cmd('Page.close');
  await until(() => p.dialogs.length === 2, '再關一次');
  await wait(2500); // 看久一點才按「離開」，也不能又問一次
  p.cmd('Page.handleJavaScriptDialog', { accept: true }); // 分頁關了就不會有回應，不用等
  await until(a.gone, '確定要關：程式結束，不再問第二次');
});

test('畫面：左下角看得到 Claude 和 GitHub 有沒有連上，點開可以看帳號', { skip }, async (t) => {
  const { p, shot } = await setup(t);
  const as = (v) =>
    p.js(
      `window.fetch = ((f) => (u, o) => u === '/api/github' ? Promise.resolve(new Response(JSON.stringify(${JSON.stringify(v)}))) : f(u, o))(window._f = window._f || fetch); loadGh()`,
    );
  await p.see(`$('cl').textContent === 'Claudebear已連接' && $('cl').classList.contains('ok')`, 'Claude 帳號');
  assert.ok(await p.js(`$('cl').title.startsWith('bear@example.com')`));
  const line = () => p.js(`$('gh').textContent + '|' + $('gh').className`);
  await as({ tool: true, list: [{ name: 'bear', state: 'ok' }] });
  assert.strictEqual(await line(), 'GitHubbear已連接|ghost conn ok');
  await p.click('#gh');
  await p.see(`document.querySelector('dialog.health').textContent.includes('重新檢查')`);
  assert.ok(await p.js(`document.querySelector('dialog.health .hi.ok').textContent.includes('bear已連接')`));
  await shot('github');
  await p.click('dialog.health .row button', '關閉');
  await p.size(1000, 600);
  await wait(200);
  await shot('short');
  assert.ok(
    await p.js(`$('set').getBoundingClientRect().bottom <= innerHeight && $('list').clientHeight >= 100`),
    '視窗矮的時候，按鈕還在畫面裡、清單還看得到',
  );
  await p.size(1200, 860);
  await as({ tool: true, list: [{ name: 'bear', state: 'expired' }] });
  assert.strictEqual(await line(), 'GitHubbear登入過期|ghost conn bad');
  await as({ tool: true, list: [] });
  await p.js(`state.login = { state: 'none', name: '' }; drawLogin()`);
  assert.strictEqual(await p.js(`$('cl').textContent + '|' + $('cl').className`), 'Claude沒有登入|ghost conn bad');
  assert.strictEqual(await line(), 'GitHub沒有連接|ghost conn none');
  assert.deepStrictEqual(p.errors, []);
});

test('畫面：暫時讀不到對話時留在原地再試；標題的數字一段只算一次；鑰匙換了也送得出去', { skip }, async (t) => {
  const { p, ids, a, shot } = await setup(t);
  await p.js(
    `(window.realFetch = fetch, window.fetch = async (u, o) => (window.bad && String(u).startsWith('/api/messages') ? new Response('{"error":"EBUSY"}', { status: 500 }) : realFetch(u, o)), window.bad = true)`,
  );
  await p.click('.it', '結帳金額算錯');
  await p.see(`$('msgs').textContent.includes('正在重試')`);
  assert.strictEqual(await p.js('sel'), ids.a);
  await p.js('window.bad = false');
  await p.see(`$('msgs').textContent.includes('查一下運費')`, '自己讀回來');
  await p.js('window.bad = true, fetchChat()');
  assert.ok(await p.js(`sel === '${ids.a}' && $('msgs').textContent.includes('查一下運費')`), '已經看得到的不清掉');
  await p.js(`window.bad = false, chatKey = 'old'`);
  await send(p, '批准');
  await p.see(`!!document.querySelector('.card.perm')`);
  await p.js(`(unread.add(sel), draw())`);
  assert.strictEqual(await p.js('document.title'), '(1) Claude Chat');
  await p.click('.it', '首頁輪播圖');
  await p.size(600, 800);
  await p.see(`getComputedStyle(document.querySelector('#head .navb'), '::after').content === '"1"'`, '窄視窗看得到幾段在等');
  await p.js(`toast('結帳金額算錯：等你批准：執行指令：npm test', '${ids.a}')`);
  await wait(500); // 等清單收起來
  assert.ok(await p.js(`$('toast').getBoundingClientRect().bottom <= $('log').getBoundingClientRect().top + 1`), '提示不擋住對話內容');
  for (const w of [400, 780, 900, 1200]) {
    await p.size(w, 800);
    await p.js(`toast('結帳金額算錯：等你批准：執行指令：' + 'npm test '.repeat(20), '${ids.a}')`);
    await wait(400);
    assert.ok(
      await p.js(
        `(() => { const b = [...document.querySelectorAll('#head button')].filter((x) => x.checkVisibility()).pop().getBoundingClientRect(), t = $('toast').getBoundingClientRect(); return t.right <= b.left && t.height < 60; })()`,
      ),
      w + ' 寬：右上角的按鈕按得到',
    );
  }
  await shot('narrow-wait');
  assert.strictEqual((await a.state()).decisions.length, 1);
  assert.deepStrictEqual(p.errors, []);
});
test('畫面：做完再重新啟動，換好後畫面自己更新，剛完成的標記和草稿還在', { skip }, async (t) => {
  const { p, ids, a, shot } = await setup(t),
    pid = (await a.state()).pid;
  await p.click('.it', '首頁輪播圖');
  await a.post('/api/send', { sid: ids.a, text: '慢' });
  await p.see(`state.sessions.some(busy)`);
  await p.click('#set');
  await p.click('.pop button', '重新啟動');
  await shot('restart');
  await p.click('dialog button', '做完再重新啟動');
  await p.see(`$('later').textContent.includes('還有 1 段對話')`);
  await shot('later');
  await p.js(`$('ta').focus()`);
  await p.type('打到一半');
  await a.post('/api/send', { sid: ids.a, text: '好了' });
  await until(async () => (await a.state()).pid !== pid, '重新啟動');
  await p.see(`!!state && state.pid !== ${pid} && firstPid === state.pid`, '畫面換新');
  assert.ok(await p.js(`$('later').hidden && $('ta').value === '打到一半' && unread.has('${ids.a}')`));
  assert.ok(await p.js(`!!document.querySelector('.itw.done')`));
  await p.js(`(unread.add('gone'), load())`);
  assert.ok(!(await p.js(`unread.has('gone')`)), '已經刪掉的對話不留標記');
  assert.deepStrictEqual(p.errors, []);
});
test('畫面：點進等批准的對話，批准按鈕直接看得到；往上捲時不會被拉回去', { skip }, async (t) => {
  const a = await open(t),
    long = Array.from({ length: 80 }, (_, i) => `第 ${i} 行`).join('\n\n'),
    sid = a.chat('Shop', '等批准', ['看圖', `${long}\n\ns0.png s1.png s2.png\n\n結尾`], 5);
  a.chat('Shop', '別段', ['問', '答'], 9);
  const p = await page(t, a);
  for (const i of [0, 1, 2]) await p.shot(path.join(a.proj('Shop'), `s${i}.png`)); // 圖片比較晚載入，會把內容撐高
  await p.click('.it', '別段');
  await a.post('/api/send', { sid, text: '批准' });
  await until(async () => (await a.state()).decisions[0], '等批准');
  for (let i = 0; i < 3; i++) {
    await p.click('.it', '等批准');
    await p.see(`[...document.querySelectorAll('.shots img')].filter((x) => x.complete && x.naturalWidth).length === 3`, '圖片載入');
    await wait(300);
    assert.ok(
      await p.js(`document.querySelector('.card .primary').getBoundingClientRect().bottom <= $('foot').getBoundingClientRect().top`),
      '批准按鈕要在畫面裡',
    );
    if (i < 2) await p.click('.it', '別段');
  }
  await p.js(`($('msgs').lastElementChild.style.height = '1500px', $('log').dispatchEvent(new Event('scroll')))`);
  await wait(200);
  assert.ok(await p.js(`atEnd && $('log').scrollHeight - $('log').scrollTop - $('log').clientHeight < 2`), '內容變高時要繼續跟到底'); // 圖片剛好在捲動時載入
  await p.js(`$('log').scrollTop -= 600`);
  await wait(200);
  const at = await p.js(`$('log').scrollTop`);
  await p.js('load()');
  await wait(300);
  assert.strictEqual(await p.js(`$('log').scrollTop`), at);
  assert.deepStrictEqual(p.errors, []);
});
test('畫面：寫到一半的字不會不見；背景工作看得到、停得掉', { skip }, async (t) => {
  const { a, ids, p, shot } = await setup(t),
    whys = () => p.js(`[...document.querySelectorAll('.card .row input')].map((x) => x.value)`);
  await p.click('.it', '結帳金額算錯');
  await send(p, '批准');
  await p.see(`!!document.querySelector('.card.perm')`);
  await p.click('.card .row input');
  await p.type('先不要');
  await a.post('/api/send', { sid: ids.a, text: '危險' });
  await p.see(`document.querySelectorAll('.card.perm').length === 2`);
  assert.deepStrictEqual(await whys(), ['先不要', ''], '又多一件時');
  assert.ok(await p.js(`document.activeElement.closest('.card') === document.querySelector('.card')`), '游標還在原本的地方');
  await p.click('.it', '首頁輪播圖');
  await p.see(`!document.querySelector('.card')`);
  await p.click('.it', '結帳金額算錯');
  await p.see(`document.querySelectorAll('.card.perm').length === 2`);
  assert.deepStrictEqual(await whys(), ['先不要', ''], '切走再回來');
  await wait(600);
  await p.click('.card .danger');
  await p.see(`$('msgs').textContent.includes('被拒絕：使用者拒絕：先不要') && document.querySelectorAll('.card').length === 1`);
  await wait(600);
  await p.click('.card .danger');
  await p.see(`!document.querySelector('.card') && !busy(cur())`);
  await p.js(
    `(() => { const real = fetch; window.fetch = (u, o) => String(u).includes('/api/send') ? new Promise((r) => setTimeout(() => { window.fetch = real; r(new Response('{"error":"斷線"}', { status: 500 })); }, 600)) : real(u, o); })()`,
  );
  await send(p, '第一句');
  await p.type('第二句');
  await p.see(`$('ta').value === '第一句\\n第二句'`, '沒送成功時兩句都在');
  await p.js(`$('ta').value = ''; keepDrafts()`);
  await p.js(
    `$('ta').focus(); for (let i = 0; i < 2; i++) $('ta').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }))`,
  );
  await until(async () => (await a.one(ids.a)).mode === 'acceptEdits', '連按兩下 Shift+Tab 換兩格');
  await send(p, '背景');
  await p.see(`$('prog').textContent.includes('產生報表') && $('prog').textContent.includes('先回覆你了')`);
  await shot('background');
  await p.click('#prog button', '停止');
  await p.see(`!$('prog').textContent`);
  assert.deepStrictEqual(p.errors, []);
});
test('畫面：健康檢查、刪除對話', { skip }, async (t) => {
  const { a, ids, p, shot } = await setup(t);
  await p.click('#set');
  await p.click('.pop button', '健康檢查');
  await p.see(`document.querySelectorAll('.hi').length >= 8`, '檢查完');
  assert.ok(await p.js(`document.querySelector('dialog.health').textContent.includes('30 天')`));
  await shot('health');
  assert.ok(await p.js(`document.querySelector('dialog.health').textContent.includes('已登入：bear@example.com')`));
  assert.ok(!(await (await fetch(a.url + '/api/health')).json()).report.includes('bear@example.com'), '報告會貼給別人看，不帶帳號');
  await p.click('.hi button', '不要自動刪');
  await p.see(`document.querySelectorAll('dialog').length === 2`);
  await p.click('dialog:last-of-type button.primary', '不要自動刪');
  await p.see(
    `document.querySelector('dialog.health').textContent.includes('一直留著') && document.querySelector('.hn').textContent === '好了'`,
  );
  await p.click('dialog.health .row button', '關閉');
  const rules = path.join(a.proj('Shop'), '.claude', 'settings.local.json');
  fs.mkdirSync(path.dirname(rules));
  fs.writeFileSync(rules, JSON.stringify({ permissions: { allow: ['Bash(npm test:*)', 'WebSearch'] } }));
  await p.click('#set');
  await p.click('.pop button', '允許過的操作');
  await p.see(`document.querySelectorAll('.hi').length === 2`);
  await shot('grants');
  await p.click('.hi button', '取消允許');
  await p.see(`document.querySelectorAll('.hi').length === 1`);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(rules, 'utf8')).permissions.allow, ['WebSearch']);
  await p.click('dialog.health .row button', '關閉');

  await p.click('.it', '首頁輪播圖');
  await p.see(`$('msgs').textContent.includes('改成自動播放')`);
  await send(p, '你好');
  await p.see(`$('msgs').textContent.includes('收到：你好') && !busy(cur())`);
  await p.js(`$('ta').value = '寫到一半'; keepDrafts()`);
  await p.js(`more(cur(), 60, 200)`);
  await p.click('.pop button', '刪除');
  await p.see(`!!document.querySelector('dialog.ask3')`);
  await shot('delete');
  assert.strictEqual(await p.js('document.activeElement.textContent'), '取消', '直接按 Enter 不會刪掉');
  await p.click('dialog.ask3 button', '永久刪除');
  await p.see(`sel === '' && !document.querySelector('dialog')`);
  await until(async () => !(await a.one(ids.b)), '刪掉了');
  assert.ok(!(await p.js(`JSON.stringify(localStorage)`)).includes('寫到一半'), '草稿也清掉');
  assert.deepStrictEqual(p.errors, []);
});
test('畫面：復原檔案、改過的檔案', { skip }, async (t) => {
  const { a, p, shot } = await setup(t),
    f = path.join(a.proj('Shop'), 'cart.js');
  await p.click('.it', '首頁輪播圖');
  await p.see(`$('msgs').textContent.includes('改成自動播放')`);
  assert.ok(!(await p.js(`$('msgs').textContent.includes('復原到這之前')`)), '沒有備份的不給按');
  await send(p, '改檔一');
  await p.see(`$('msgs').textContent.includes('收到：改檔一') && !busy(cur())`);
  await send(p, '改檔二');
  await p.see(`$('msgs').textContent.includes('收到：改檔二') && !busy(cur())`);
  assert.strictEqual(await p.js(`[...document.querySelectorAll('.msg.u .cp')].length`), 2);
  await p.js(`[...document.querySelectorAll('.msg.u .cp')][1].click()`);
  await p.see(`!!document.querySelector('dialog') && document.querySelector('dialog').textContent.includes('cart.js')`);
  await shot('undo');
  await p.click('dialog button.primary', '復原檔案');
  await p.see(`!!document.querySelector('dialog.ask3')`);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '改檔一');
  await p.click('dialog.ask3 button.primary', '好');
  await p.see(`$('msgs').textContent.includes('已把 1 個檔案還原')`);
  await p.js(`more(cur(), 60, 200)`);
  await p.click('.pop button', '取消剛才的檔案復原');
  await until(() => fs.readFileSync(f, 'utf8') === '改檔二', '取消復原');
  await p.js(`more(cur(), 60, 200)`);
  await p.click('.pop button', '改過的檔案');
  await p.see(`document.querySelectorAll('.chg').length === 1`);
  await p.js(`document.querySelector('.chg summary').click()`);
  await p.see(`document.querySelector('.chg .diff').textContent.includes('改檔二')`);
  await shot('changes');
  assert.deepStrictEqual(p.errors, []);
});
test('畫面：訊息送到了但沒收到回應，自動再試，不會送兩次，也不會把字放回輸入框', { skip }, async (t) => {
  const { p, a, ids } = await setup(t);
  await p.click('.it', '結帳金額算錯');
  await p.see(`$('msgs').textContent.includes('查一下運費')`);
  await p.js(`window.real = fetch; window.cut = 0; window.fetch = async (u, o) => {
    const r = await real(u, o);
    if (u === '/api/send' && !cut++) throw new TypeError('Failed to fetch');
    return r;
  }`);
  await send(p, '只送一次');
  await p.see(`$('msgs').textContent.includes('收到：只送一次')`);
  await p.see('cut === 2 && !sending');
  await wait(300);
  const { msgs } = await (await fetch(`${a.url}/api/messages?sid=${ids.a}`)).json();
  assert.strictEqual(msgs.filter((m) => m.r === 'u' && m.t === '只送一次').length, 1);
  assert.strictEqual(await p.js(`$('ta').value`), '');
  assert.deepStrictEqual(p.errors, []);
});
test('畫面：清單上的 ⋯ 和圖釘一樣大、不重疊，長標題讓出位置', { skip }, async (t) => {
  const a = await open(t);
  a.chat('Shop', '很長的標題'.repeat(12), ['問', '答'], 5);
  const p = await page(t, a);
  const [x, y] = await p.js(`(() => { const r = document.querySelector('.it').getBoundingClientRect(); return [r.x + 40, r.y + 10]; })()`);
  await p.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await p.see(`getComputedStyle(document.querySelector('.mo')).opacity === '1'`);
  const [title, more, pin] = await p.js(`['.it b', '.mo', '.pn'].map((q) => document.querySelector(q).getBoundingClientRect().toJSON())`);
  assert.deepStrictEqual([more.width, more.height, more.top], [pin.width, pin.height, pin.top]);
  assert.ok(title.right <= more.left && more.right <= pin.left, JSON.stringify([title.right, more.left, more.right, pin.left]));
});
test('畫面：設定裡可以建立桌面圖示，捷徑指到這個資料夾', { skip: skip || (process.platform !== 'win32' && '只有 Windows') }, async (t) => {
  const { a, p } = await setup(t);
  await p.click('#set');
  await p.click('.pop button', '建立桌面圖示');
  await p.see(`$('toast').textContent.includes('圖示了')`, '說已經建好');
  const link = path.join(a.dir, 'Claude Chat.lnk');
  const ps =
    '$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LINK); [Console]::OutputEncoding=[Text.Encoding]::UTF8; $s.Arguments; $s.WorkingDirectory; $s.IconLocation; $s.WindowStyle';
  const got = require('child_process')
    .execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { env: { ...process.env, LINK: link }, encoding: 'utf8' })
    .trim()
    .split(/\r?\n/);
  const root = path.join(__dirname, '..');
  assert.deepStrictEqual(got, ['/c .\\start.cmd', root, path.join(root, 'public', 'icon.ico') + ',0', '7']);
  assert.ok(fs.existsSync(path.join(root, 'public', 'icon.ico')));
  assert.deepStrictEqual(p.errors, []);
});
