'use strict';
// 畫面會呼叫的功能。每個都收 { req, res, url, body, sid }，回傳要給畫面的資料；丟出 oops(代碼, 說明) 就是失敗
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const S = require('./sessions');
const C = require('./config');
const A = require('./agents');
const files = require('./files');
const move = require('./move');
const core = require('./core');
const purge = require('./purge');
const shortcut = require('./shortcut');
const grants = require('./grants');
const { health } = require('./health');
const uploads = require('./uploads');
const undo = require('./undo');
const { zh } = require('./commands');
const { pullAll, accounts, status, login } = require('./pull');
const { clients, emit } = require('./events');
const { info, EFFORTS, VERSION, refreshLimits, refreshModels, checkUpdate } = require('./info');
const { life, run, quit, renew, setLater } = require('./life');
const { send, IMG, SAFE, oops, isKey, sendImage } = require('./http');
const { ROOT, UPLOADS } = require('./env');
const { isDir, onlyDirs, canRead } = require('./folders');

const OK = { ok: true };
const has = (list, id) => list.some((x) => x.id === id);
const find = async (sid) => (await S.list()).find((x) => x.sid === sid);
async function mustFind(sid) {
  const it = await find(sid);
  if (!it) throw oops(404, '找不到這段對話');
  return it;
}
const projects = async () => [...(await onlyDirs([...(await S.list()), ...A.agents.values()].map((x) => x.cwd)))];
const working = (n) => `還有 ${n} 段對話在執行`;

// ---------- 畫面資料 ----------
function viewOf(x, elsewhere, dirs) {
  const a = A.agents.get(x.sid);
  const p = C.prefOf(x.sid);
  return {
    sid: x.sid,
    title: p.title || x.title,
    pin: !!p.pin,
    cwd: x.cwd,
    ts: a ? Math.max(a.at, x.ts || 0) : x.ts,
    mode: p.mode,
    model: p.model,
    effort: p.effort,
    elsewhere: elsewhere.has(x.sid),
    gone: !dirs.has(x.cwd),
    status: a ? a.status : 'off',
    activity: a ? a.activity : '',
    background: a ? a.background : [],
    undone: undo.has(x.sid), // 剛復原過，還能取消
    todos: a ? a.todos : null,
    modelUsed: a ? a.modelUsed : '',
  };
}
const publicDecision = ({ id, sid, tool, risk, canAlways, kind, summary, plain, detail, diff, questions }) => ({
  id,
  sid,
  tool,
  risk,
  canAlways,
  kind,
  summary,
  plain,
  detail,
  diff,
  questions,
});
async function state(build) {
  const saved = await S.list();
  const elsewhere = await S.openElsewhere(new Set([...A.agents.keys(), ...A.starting.keys()]));
  const known = new Set(saved.map((x) => x.sid));
  const fresh = [...A.agents.values()]
    .filter((a) => !known.has(a.sid))
    .map((a) => ({ sid: a.sid, title: a.title || '新對話', cwd: a.cwd, ts: a.at })); // 剛開、還沒寫進紀錄檔的
  const all = [...fresh, ...saved];
  const dirs = await onlyDirs(all.map((x) => x.cwd));
  return {
    sessions: all.map((x) => viewOf(x, elsewhere, dirs)).sort((a, b) => b.ts - a.ts),
    folders: [...dirs].filter((p) => !/[\\/]\.claude[\\/]worktrees[\\/]/.test(p)), // 只列還有對話的資料夾
    models: info.models,
    modes: C.MODES,
    efforts: EFFORTS,
    limits: info.limits,
    login: info.login,
    update: info.update,
    later: life.later,
    build,
    pid: process.pid,
    version: VERSION,
    decisions: [...A.decisions.values()].map(publicDecision),
  };
}
// 正在執行的看記憶體裡的，其他讀紀錄檔
async function messagesOf(sid) {
  const a = A.agents.get(sid);
  if (a) return { msgs: a.base.concat(a.live), ctx: a.ctx, model: a.modelUsed, partial: a.partial, title: a.title, cwd: a.cwd };
  const it = await mustFind(sid);
  const f = await S.load(it.file);
  const why = A.failed.get(sid);
  return { msgs: why ? f.msgs.concat(why) : f.msgs, ctx: f.ctx, model: f.model, partial: '', title: it.title, cwd: it.cwd };
}

const GET = {
  '/api/state': ({ build }) => state(build),
  async '/api/messages'({ url }) {
    const q = url.searchParams;
    const m = await messagesOf(q.get('sid') || '');
    let n = Math.min(5000, Number(q.get('n')) || 150);
    const at = q.get('from') ? m.msgs.findIndex((x) => x.ts === q.get('from')) : -1;
    if (at >= 0) n = Math.max(n, m.msgs.length - at + 10); // 從搜尋跳過來：至少要給到那一句
    const start = q.has('start') ? Number(q.get('start')) : -1;
    if (start >= 0) n = Math.max(n, m.msgs.length - start); // 畫面上已經有的：不從前面拿掉，往上看時內容才不會跳
    return { total: m.msgs.length, msgs: m.msgs.slice(-n), partial: m.partial, ctx: m.ctx, win: C.windows()[m.model] || 0 };
  },
  // 這段對話改過哪些檔案
  async '/api/changes'({ url }) {
    const m = await messagesOf(url.searchParams.get('sid') || '');
    await isDir(m.cwd); // 先問連不連得到；連不到的不去看檔案還在不在
    return S.changesOf(m.msgs).map((x) => ({
      ...x,
      name: path.relative(m.cwd, x.file) || x.file,
      gone: canRead(x.file) && !fs.existsSync(x.file),
    }));
  },
  // 匯出成 Markdown 檔
  async '/api/export'({ url, res }) {
    const sid = url.searchParams.get('sid') || '';
    const m = await messagesOf(sid);
    const title = C.prefOf(sid).title || m.title || '對話';
    const name =
      title
        .replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ')
        .trim()
        .slice(0, 60) || '對話';
    const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16));
    res.writeHead(200, {
      ...SAFE,
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="chat.md"; filename*=UTF-8''${encoded}.md`,
    });
    res.end(S.toMarkdown(title, m.cwd, m.msgs));
  },
  '/api/health': () => health(),
  '/api/github': () => status(),
  // 允許過、以後不用再問的操作
  '/api/grants': async () => grants.list(await projects()),
  '/api/search'({ url }) {
    const q = (url.searchParams.get('q') || '').trim();
    return q.length < 2 ? [] : S.search(q);
  },
  // / 指令：對話開著就問它（含專案自己的），沒開就用一般清單
  async '/api/commands'({ url }) {
    const a = A.agents.get(url.searchParams.get('sid') || '');
    const list = (a && (await a.run.commands().catch(() => null))) || info.commands;
    return list
      .filter((c) => c && c.name && !c.name.startsWith('__'))
      .map((c) => zh({ name: c.name, desc: S.clip(c.description, 120), hint: S.clip(c.argumentHint, 60) }));
  },
  // @ 選檔案：只列出已知專案資料夾
  async '/api/files'({ url }) {
    const cwd = url.searchParams.get('cwd') || '';
    const known = [...(await S.list()), ...A.agents.values()].some((x) => x.cwd === cwd);
    if (!known || !(await isDir(cwd))) throw oops(403, '不是專案資料夾');
    return files.rank(await files.all(cwd), (url.searchParams.get('q') || '').replace(/\\/g, '/'));
  },
  async '/api/img'({ url, res }) {
    await sendImage(
      res,
      url.searchParams.get('f') || '',
      [...A.agents.values()].map((a) => a.cwd),
    );
  },
  // 你附上的圖。剛送出的還沒寫進紀錄，先從記憶體拿
  async '/api/pic'({ url, res }) {
    const q = url.searchParams;
    const [sid, id, i] = [q.get('sid') || '', q.get('id') || '', Number(q.get('i')) || 0];
    if (!S.UUID.test(sid) || !S.UUID.test(id)) throw oops(400, '編號不正確');
    const a = A.agents.get(sid);
    const now = a && a.pics && a.pics.get(id);
    const im = now ? now[i] : await S.picture((await mustFind(sid)).file, id, i);
    if (!im || !Object.values(IMG).includes(im.type)) throw oops(404, '找不到這張圖');
    send(res, 200, Buffer.from(im.data, 'base64'), im.type);
  },
  '/api/events'({ req, res, url }) {
    res.writeHead(200, { ...SAFE, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(': ok\n\n');
    clients.add(res);
    res.tab = url.searchParams.get('tab') || '';
    life.opened = true;
    life.sure = 0;
    req.on('close', () => {
      if (clients.delete(res)) life.seen = Date.now();
    });
    refreshLimits();
    refreshModels();
    checkUpdate();
  },
};

// ---------- 送訊息 ----------
// 決定要送到哪段對話：正在執行的、接續舊的，或（帶 cwd）開新的
async function targetOf(body, sid) {
  const a = A.agents.get(sid);
  if (a) return { id: sid, cwd: a.cwd, item: null };
  if (body.cwd) {
    const typed = String(body.cwd).trim().replace(/^"|"$/g, '');
    const cwd = path.resolve(typed);
    if (!path.isAbsolute(typed) || !(await isDir(cwd))) throw oops(400, '找不到這個資料夾');
    return { id: crypto.randomUUID(), cwd, item: null, isNew: true };
  }
  const item = await mustFind(sid);
  if (!(await isDir(item.cwd))) throw oops(409, '這段對話的資料夾已經不在了，只能看紀錄');
  if (!body.force && (await S.openElsewhere(new Set(A.starting.keys()))).has(sid)) {
    throw Object.assign(oops(409, '這段對話正開在終端機裡。請先在終端機輸入 /exit 關掉，再從這裡接續'), { more: { elsewhere: true } });
  }
  return { id: sid, cwd: item.cwd, item };
}
function newPref(b) {
  return {
    mode: C.isMode(b.mode) ? b.mode : C.DEFAULT_MODE,
    model: has(info.models, b.model) ? b.model : C.DEFAULT_MODEL,
    effort: has(EFFORTS, b.effort) ? b.effort : '',
  };
}
// 同一則訊息（once 一樣）只收一次：畫面沒收到回應時會再送一遍
const sent = new Map();
function sendOnce(o) {
  const once = String(o.body.once || '').slice(0, 64);
  if (!once) return sendMessage(o);
  if (!sent.has(once)) {
    const p = sendMessage(o);
    sent.set(once, p);
    p.catch(() => sent.delete(once)); // 沒送成的可以再試
    if (sent.size > 100) sent.delete(sent.keys().next().value);
  }
  return sent.get(once);
}
async function sendMessage({ body, sid }) {
  const okImage = (x) => x && Object.values(IMG).includes(x.type) && typeof x.data === 'string';
  const images = (Array.isArray(body.images) ? body.images : [])
    .filter(okImage)
    .slice(0, 4)
    .map(({ type, data }) => ({ type, data }));
  if (rewinding.has(sid)) throw oops(409, '正在復原檔案，請等一下再送');
  const to = await targetOf(body, sid);
  const up = uploads.save(UPLOADS, body.files);
  if (up.error) throw oops(400, up.error);
  const typed = String(body.text || '').trim() || (images.length ? '請看附圖。' : up.paths.length ? '請看附檔。' : '');
  const text = typed + uploads.note(up.paths);
  if (!text) throw oops(400, '沒有內容');

  if (to.isNew) C.setPref(to.id, newPref(body));
  const a = await A.agentFor(to.id, to.cwd, to.item);
  clearTimeout(a.idle);
  A.failed.delete(to.id);
  if (!a.title) a.title = S.clip(text.replace(/\s+/g, ' '), 60);
  if (a.status === 'idle') Object.assign(a, { todos: null, status: 'working', activity: '讀取中…' });
  const id = crypto.randomUUID();
  await undo.forget(to.id).catch(() => {}); // 開始做新的事，就不能再「取消復原」了，不然會蓋掉新改的
  const said = { r: 'u', t: text + (images.length ? `\n［附圖 ${images.length} 張］` : ''), ts: new Date().toISOString(), id, back: true };
  if (images.length) {
    said.pics = images.length;
    a.pics = new Map([...(a.pics || []), [id, images]].slice(-5)); // 只留最近幾句的，更早的紀錄檔裡有
  }
  a.live.push(said);
  a.at = Date.now();
  a.run.send(text + undo.noteFor(to.id), images, id);
  emit({ t: 'msg', sid: to.id });
  emit({ t: 'state' });
  return { ok: true, sid: to.id };
}

// ---------- 復原檔案 ----------
// action：look 看會動到哪些檔案、do 還原到那句話之前、back 取消剛才的復原
const rewinding = new Set(); // 還原到一半時不能送訊息，也不能再按一次
async function rewind(o) {
  if (rewinding.has(o.sid)) throw oops(409, '正在復原，請等一下');
  rewinding.add(o.sid);
  try {
    return await rewindNow(o);
  } finally {
    rewinding.delete(o.sid);
  }
}
async function rewindNow({ body, sid }) {
  const busy = () => {
    const a = A.agents.get(sid);
    if (a && A.isActive(a)) throw oops(409, '這段對話還在執行，等它做完再復原');
  };
  busy();
  if (body.action === 'back') {
    if (!undo.has(sid)) throw oops(404, '沒有可以取消的復原');
    const again = body.force ? [] : await undo.touched(sid);
    if (again.length) throw Object.assign(oops(409, '有檔案在復原之後又改過'), { more: { touched: again.map((f) => path.basename(f)) } });
    const n = await undo.back(sid);
    undo.changed.add(sid);
    emit({ t: 'state' });
    return { ok: true, n };
  }
  const to = await targetOf({ force: body.force }, sid);
  const a = await A.agentFor(to.id, to.cwd, to.item);
  busy();
  A.restLater(a);
  const id = String(body.id || '');
  const see = await a.run.rewind(id, true);
  if (!see.ok) throw oops(409, '這句話沒有留下備份，不能復原');
  const files = see.files.map((f) => ({ file: f, name: path.relative(a.cwd, f), exists: fs.existsSync(f) }));
  if (body.action !== 'do' || !files.length) return { ok: true, files };
  busy();
  await undo.keep(sid, see.files);
  let r;
  try {
    r = await a.run.rewind(id, false);
  } finally {
    await undo.mark(sid, see.files); // 沒成功也要記：下次才分得出使用者有沒有又改過
  }
  if (!r.ok) throw oops(500, '沒有復原成功：' + (r.error || '原因不明'));
  undo.changed.add(sid);
  a.live.push({ r: 'n', t: `已把 ${files.length} 個檔案還原到較早的內容`, ts: new Date().toISOString() });
  emit({ t: 'msg', sid });
  emit({ t: 'state' });
  return { ok: true, files, skipped: r.skipped };
}

// ---------- 搬家 ----------
// 同一個舊位置（含底下）的對話一起改到新位置
async function relink({ body, sid }) {
  const it = await mustFind(sid);
  const to = String(body.cwd || '').trim();
  if (await isDir(it.cwd)) throw oops(409, '原本的資料夾還在，不用重新指定');
  if (!path.isAbsolute(to) || !(await isDir(to))) throw oops(400, '找不到這個資料夾');
  const elsewhere = await S.openElsewhere(new Set(A.agents.keys()));
  const skipped = [];
  let n = 0;
  for (const x of await S.list()) {
    const next = move.remap(x.cwd, it.cwd, path.resolve(to));
    if (!next || (await isDir(x.cwd))) continue;
    const a = A.agents.get(x.sid);
    try {
      if (!(await isDir(next))) throw new Error('新位置沒有對應的資料夾');
      if (elsewhere.has(x.sid)) throw new Error('正開在終端機裡');
      if (a && A.isActive(a)) throw new Error('還在執行');
      await A.closeIdle(x.sid);
      await move.rehome(x.file, x.cwd, next, S.PROJECTS, (f) => files.recycle([f, f.replace(/\.jsonl$/, '')]));
      S.forget(x.file);
      n++;
    } catch (err) {
      console.error('改路徑失敗：', x.sid, err.message);
      skipped.push(`${x.title}：${err.message}`);
    }
  }
  emit({ t: 'state' });
  if (!n) throw oops(409, '沒有改成功：' + (skipped[0] || '找不到對話'));
  return { ok: true, n, skipped };
}

// ---------- 抓最新 ----------
// 沒給 only 只檢查有沒有新版；給了就更新選的那幾個；多給 account 就是這幾個改用這個帳號再檢查
async function pull({ body, build }) {
  if (life.pulling) throw oops(409, '正在抓取，請等一下');
  const only = Array.isArray(body.only) ? body.only.map(String) : null;
  const inUse = [...A.agents.values()].filter(A.isActive).map((a) => a.cwd);
  life.pulling = (async () =>
    pullAll((await state(build)).folders, inUse, ROOT, { only, account: only ? String(body.account || '') : '' }))();
  try {
    const list = await life.pulling;
    return { list, accounts: list.some((x) => x.login) ? await accounts() : [] };
  } finally {
    life.pulling = null;
    checkUpdate(true);
  }
}

const POST = {
  '/api/send': sendOnce,
  '/api/relink': relink,
  '/api/undo': rewind,
  '/api/pull': pull,
  '/api/dirs': ({ body }) => files.dirs(body.path), // 選資料夾
  // 頁面要關了（或重新整理）
  '/api/bye'({ body }) {
    life.bye = Date.now();
    life.sure = body.sure && isKey(body.key) ? life.bye : 0;
    // 說了再見就當它關了：電腦很忙時，連線要過十幾秒才會斷，等到那時會忘了使用者已經答應關閉
    if (body.tab && isKey(body.key))
      for (const c of [...clients])
        if (c.tab === body.tab) {
          clients.delete(c);
          c.end();
        }
    return OK;
  },
  async '/api/stop'({ sid }) {
    const a = A.agents.get(sid);
    if (!a || !A.isBusy(a)) throw oops(404, '目前沒有在執行');
    await A.stop(a);
    return OK;
  },
  // 停掉一項背景工作
  async '/api/stop-task'({ body, sid }) {
    const a = A.agents.get(sid);
    const id = String(body.id || '');
    if (!a || !a.background.some((t) => t.id === id)) throw oops(404, '這項背景工作已經結束了');
    await a.run.stopTask(id);
    return OK;
  },
  // 換授權、模型、思考程度（執行中也會馬上套用）
  async '/api/pref'({ body, sid }) {
    if (!S.UUID.test(sid)) throw oops(400, '對話不正確');
    if (body.mode !== undefined && !C.isMode(body.mode)) throw oops(400, '沒有這個授權');
    if (body.model !== undefined && !has(info.models, body.model)) throw oops(400, '沒有這個模型');
    if (body.effort !== undefined && !has(EFFORTS, body.effort)) throw oops(400, '沒有這個思考程度');
    const a = A.agents.get(sid);
    const p = C.prefOf(sid);
    try {
      if (body.mode !== undefined) {
        if (a) await a.run.setPermissionMode(body.mode);
        if (body.mode === 'plan' && p.mode !== 'plan') p.prev = p.mode;
        p.mode = body.mode;
      }
      if (body.model !== undefined) {
        if (a) await a.run.setModel(body.model);
        if (a) a.modelUsed = '';
        p.model = body.model;
      }
      if (body.effort !== undefined) {
        if (a) await a.run.setEffort(body.effort);
        p.effort = body.effort;
      }
    } catch (err) {
      throw oops(500, '沒有換成功：' + err.message);
    }
    C.setPref(sid, p);
    emit({ t: 'state' });
    return OK;
  },
  async '/api/limits'() {
    await refreshLimits(true);
    return OK;
  },
  // Claude 核心：更新，或退回上一個。執行中的對話不受影響，之後開始的才用新的
  async '/api/core'({ body }) {
    try {
      if (body.action === 'back') core.back();
      else await core.update({ onStep: (text) => emit({ t: 'core', text }) });
    } catch (err) {
      console.error('Claude 核心沒有換成功：' + err.message);
      throw oops(409, err.message);
    }
    refreshModels(true);
    return { ok: true, version: core.status().version };
  },
  async '/api/revoke'({ body }) {
    if (!grants.remove(await projects(), body)) throw oops(404, '這一項已經不在了');
    return OK;
  },
  // 清掉以前刪掉的對話留下的東西
  '/api/sweep': () => purge.sweep(),
  // 讓 Claude Code 不要自動刪掉太久沒用的對話
  '/api/keep'() {
    purge.keepForever();
    return OK;
  },
  // 改名、釘選（只影響這裡的清單，不改 Claude Code 的紀錄）
  '/api/label'({ body, sid }) {
    if (!S.UUID.test(sid)) throw oops(400, '對話不正確');
    const p = C.prefOf(sid);
    if (typeof body.title === 'string') p.title = S.clip(body.title.trim(), 80) || undefined;
    if (typeof body.pin === 'boolean') p.pin = body.pin || undefined;
    C.setPref(sid, p);
    emit({ t: 'state' });
    return OK;
  },
  // 刪掉對話，和它留在各處的東西。bin：移到資源回收筒，不然就是永久刪除
  async '/api/delete'({ body, sid }) {
    const it = await mustFind(sid);
    const a = A.agents.get(sid);
    if (a && A.isActive(a)) throw oops(409, '這段對話還在執行，請先叫停');
    if ((await S.openElsewhere(new Set(A.agents.keys()))).has(sid)) throw oops(409, '這段對話正開在終端機裡，請先關掉再刪');
    await A.closeIdle(sid);
    const left = await purge.purge(it, !!body.bin);
    C.removePref(sid);
    A.failed.delete(sid);
    setTimeout(() => {
      if (!A.agents.has(sid)) purge.again(it, !!body.bin).catch((err) => console.error('刪除對話後的複查：', err.message));
    }, 3000).unref();
    emit({ t: 'state' });
    return { ok: true, left: left.length };
  },
  // 在桌面和開始功能表放一個圖示
  async '/api/shortcut'() {
    try {
      await shortcut.create();
    } catch (err) {
      throw oops(500, err.message);
    }
    return OK;
  },
  // 用檔案總管開啟專案資料夾
  async '/api/open'({ sid }) {
    const it = A.agents.get(sid) || (await find(sid));
    if (!it || !(await isDir(it.cwd))) throw oops(404, '資料夾不在了');
    run(process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open', [path.resolve(it.cwd)]);
    return OK;
  },
  '/api/decide'({ body }) {
    const d = A.decisions.get(String(body.id || ''));
    if (!d) throw oops(404, '這件事已經處理過了');
    const error = A.decide(d, body);
    if (error) throw oops(400, error);
    return OK;
  },
  '/api/quit'({ body }) {
    const n = A.activeCount();
    if (n && !body.force) throw oops(409, working(n));
    setTimeout(quit); // 先把回應送出去
    return OK;
  },
  // 等對話都做完再自動重新啟動或更新；kind 是空的就是取消
  '/api/later'({ body }) {
    setLater(body.kind);
    return { ok: true, later: life.later };
  },
  async '/api/restart'({ body }) {
    const n = A.activeCount();
    if (n && !body.force) throw oops(409, working(n));
    try {
      await renew('restart');
    } catch (err) {
      throw oops(500, '沒有重新啟動成功：' + err.message);
    }
    setTimeout(quit);
    return { ok: true, pid: process.pid };
  },
  // 一鍵更新：換好檔案就重新啟動
  async '/api/update'() {
    if (!info.update) throw oops(409, '目前沒有新版');
    const n = A.activeCount();
    if (n) throw oops(409, working(n) + '，做完再更新');
    await renew('update');
    setTimeout(quit);
    return { ok: true, pid: process.pid };
  },
  // 打開瀏覽器登入 GitHub。畫面按取消或關掉時，這個請求會斷，登入程式也一起停
  async '/api/login'({ res }) {
    if (life.signing) throw oops(409, '已經有一個登入在進行');
    life.signing = true;
    const stop = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) stop.abort();
    });
    try {
      return await login(stop.signal);
    } finally {
      life.signing = false;
    }
  },
};
const WHILE_UPDATING = new Set(['/api/dirs', '/api/bye']); // 正在換新的程式時還能用的

module.exports = { GET, POST, WHILE_UPDATING };
