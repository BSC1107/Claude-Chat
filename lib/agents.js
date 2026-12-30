'use strict';
// 執行對話：開始和接續、收 Claude 的事件、批准和回答、叫停、閒置時休息
const fs = require('fs');
const crypto = require('crypto');
const claude = require('../runtime/claude');
const policy = require('./policy');
const { explain } = require('./explain');
const S = require('./sessions');
const C = require('./config');
const { UPLOADS } = require('./env');
const { emit } = require('./events');
const { info, refreshLimits } = require('./info');

const IDLE_MS = 5 * 60000; // 閒置多久讓背後的 Claude 程序休息（省記憶體；下次送訊息自動接回）
const STOP_MS = Number(process.env.CHAT_STOP_MS) || 8000; // 叫停後多久沒反應就強制結束

const agents = new Map(); // sid → 正在這裡執行的對話
const starting = new Map(); // sid → 啟動中的 Promise（避免連按兩次開兩個）
const decisions = new Map(); // 等使用者批准或回答的事
const failed = new Map(); // 中斷原因：對話檔裡不會有，要另外顯示

const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isBusy = (a) => a.status !== 'idle'; // 正在回覆，或等使用者決定
const isActive = (a) => isBusy(a) || a.background.length > 0; // 也算上回覆完了、還在背景跑的工作：關掉或休息會中斷它
const activeCount = () => [...agents.values()].filter(isActive).length + starting.size;
const changed = (sid) => {
  emit({ t: 'msg', sid });
  emit({ t: 'state' });
};

// ---------- 批准和回答 ----------
function detailOf(name, input) {
  if (typeof input.command === 'string') return input.command; // Bash、PowerShell、Monitor
  if (name === 'ExitPlanMode') return S.clip(input.plan, 12000);
  return S.clip(JSON.stringify(input, null, 2), 4000);
}
// 白話說明只是幫忙看懂：出錯就不顯示，照樣可以批准或拒絕
function plainOf(tool, input, risk, cwd) {
  try {
    return explain(tool, input, { risk, cwd });
  } catch (err) {
    console.error('白話說明出錯：', err);
    return null;
  }
}
// 停下來等使用者決定；回傳的 Promise 在 decide()、請求取消或對話結束時完成
function ask(a, tool, input, opts) {
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const isQuestion = tool === 'AskUserQuestion' && Array.isArray(input.questions);
    const risk = isQuestion ? '' : policy.riskOf(tool, input, a.cwd, a.where.get(opts.toolUseID));
    const plain = plainOf(tool, input, risk, a.cwd);
    const finish = (result) => {
      if (!decisions.delete(id)) return;
      if (a.status === 'waiting' && ![...decisions.values()].some((d) => d.sid === a.sid)) a.status = 'working';
      emit({ t: 'state' });
      resolve(result);
    };
    decisions.set(id, {
      id,
      sid: a.sid,
      tool,
      input,
      risk,
      finish,
      suggestions: opts.suggestions,
      canAlways: !isQuestion && !risk && Array.isArray(opts.suggestions) && opts.suggestions.length > 0, // 高風險的不給「以後都允許」
      kind: isQuestion ? 'question' : 'permission',
      summary: plain ? plain.what : S.describe(tool, input),
      plain,
      detail: isQuestion ? '' : detailOf(tool, input),
      diff: S.stepOf(tool, input).diff,
      questions: isQuestion ? input.questions : null,
    });
    a.status = 'waiting';
    if (opts.signal) opts.signal.addEventListener('abort', () => finish({ behavior: 'deny', message: '請求已取消' }), { once: true });
    emit({ t: 'state' });
    emit({ t: 'note', sid: a.sid, text: isQuestion ? '有問題要問你' : '等你批准：' + (plain ? plain.what : S.describe(tool, input)) });
  });
}
// 使用者按了按鈕。回傳空字串是成功，不然是錯誤說明
function decide(d, body) {
  if (body.action === 'deny') {
    const why =
      d.kind === 'question'
        ? '使用者沒有回答，請自行判斷或換個方式進行'
        : body.message
          ? '使用者拒絕：' + S.clip(body.message, 2000)
          : '使用者拒絕了這項請求，請不要執行，改用其他方式或停下來說明。';
    d.finish({ behavior: 'deny', message: why });
    return '';
  }
  if (d.kind === 'question') {
    const answers = {};
    for (const q of d.questions) {
      const v = body.answers && body.answers[q.question];
      if (typeof v !== 'string' || !v.trim()) return '還有問題沒有回答';
      answers[q.question] = v.trim();
    }
    d.finish({ behavior: 'allow', updatedInput: { ...d.input, answers } });
    return '';
  }
  if (body.action === 'allow') {
    const result = { behavior: 'allow', updatedInput: d.input };
    if (d.tool === 'ExitPlanMode') {
      const mode = C.modeAfterPlan(d.sid);
      C.keepMode(d.sid, mode);
      result.updatedPermissions = [{ type: 'setMode', mode, destination: 'session' }];
    }
    d.finish(result);
    return '';
  }
  if (body.action === 'always' && d.canAlways) {
    const m = d.suggestions.find((x) => x && x.type === 'setMode');
    if (m) C.keepMode(d.sid, m.mode);
    d.finish({ behavior: 'allow', updatedInput: d.input, updatedPermissions: d.suggestions });
    return '';
  }
  return '不支援的決定';
}

// ---------- 收 Claude 的事件 ----------
function updateTodos(a, name, i) {
  if (name === 'TodoWrite' && Array.isArray(i.todos)) a.todos = i.todos.map((t) => ({ t: S.clip(t.content, 120), s: t.status }));
  else if (name === 'TaskCreate' && i.subject) {
    a.todos = a.todos || [];
    a.todos.push({ id: String(a.todos.length + 1), t: S.clip(i.subject, 120), s: 'pending' });
  } else if (name === 'TaskUpdate' && a.todos && i.taskId) {
    const t = a.todos.find((x) => x.id === String(i.taskId));
    if (t && i.status) t.s = i.status;
    a.todos = a.todos.filter((x) => x.s !== 'deleted');
  }
}
function restLater(a) {
  clearTimeout(a.idle);
  a.idle = setTimeout(() => {
    if (isActive(a)) return; // 背景工作做完時會再重新計時
    a.closing = true;
    a.run.endInput();
  }, IDLE_MS);
}
// 看得出原因的失敗，直接說怎麼處理
function howTo(reason) {
  const t = String(reason);
  if (/\b401\b|\/login|not logged in|authenticat|oauth|invalid api key/i.test(t))
    return '。登入可能過期了：打開終端機輸入 claude，再輸入 /login';
  if (/\bmodel\b.*(not exist|not found|not available|no longer|deprecated|retired|may not have access)|not_found_error/i.test(t))
    return '。這個模型可能不能用了：換一個模型，或到「設定 → 健康檢查」更新核心';
  if (
    /(update|upgrade)\s+(your\s+)?(claude|cli|sdk|to\s)|newer version|minimum version|version.*no longer supported|unsupported version/i.test(
      t,
    )
  )
    return '。Claude 核心可能太舊了：到「設定 → 健康檢查」按「更新核心」';
  if (/ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|fetch failed|network|connection error|unable to connect/i.test(t))
    return '。連不上網路：確認網路後再送一次';
  if (/ENOSPC|no space left/i.test(t)) return '。硬碟滿了：清出空間後再送一次';
  return '';
}
function finishRun(a, e) {
  C.keepWindows(e.windows);
  if (!e.ok) a.live.push({ r: 's', t: a.stopped ? '已叫停' : '沒有正常完成：' + S.clip(e.reason, 500) + howTo(e.reason), ts: now() });
  else if (!a.stopped) emit({ t: 'note', sid: a.sid, done: 1, text: a.background.length ? '先回覆了，背景還在做' : '回覆好了' });
  a.stopped = false;
  a.partial = '';
  a.status = 'idle';
  a.activity = '';
  restLater(a);
  changed(a.sid);
  refreshLimits();
}
const ON = {
  Thinking(a) {
    if (a.activity === '思考中…') return;
    a.activity = '思考中…';
    emit({ t: 'state' });
  },
  OutputDelta(a, e) {
    a.partial += e.text;
    emit({ t: 'delta', sid: a.sid, text: e.text });
  },
  ModelReported(a, e) {
    a.modelUsed = e.model;
  },
  Text(a, e) {
    a.partial = '';
    a.live.push({ r: 'a', t: e.text, ts: now() });
  },
  ToolStarted(a, e) {
    const step = { ...S.stepOf(e.name, e.input, now()), id: e.id };
    a.activity = step.t;
    updateTodos(a, e.name, e.input || {});
    a.live.push(step);
  },
  ToolFinished(a, e) {
    const step = e.isError && a.live.find((x) => x.id === e.id);
    if (!step) return;
    step.err = S.clip(e.output, 1500);
    emit({ t: 'msg', sid: a.sid });
  },
  Background(a, e) {
    a.background = e.tasks.map((t) => ({ id: t.id, text: S.clip(t.text, 120) }));
    if (!isActive(a)) restLater(a);
    emit({ t: 'state' });
  },
  Compacted(a, e) {
    a.ctx = e.context;
    a.live.push({ r: 'n', t: '對話已壓縮，前面的內容整理成摘要', ts: now() });
    emit({ t: 'msg', sid: a.sid });
  },
  MessageDone(a, e) {
    if (e.context) a.ctx = e.context;
    changed(a.sid);
  },
  RunCompleted: finishRun,
  RunFailed: finishRun,
};
// 一件事處理出錯，不能讓整段對話跟著中斷
function handle(a, e) {
  try {
    if (ON[e.type]) ON[e.type](a, e);
  } catch (err) {
    console.error('處理不了 Claude 的訊息，略過：', e.type, err);
  }
}
function broke(a, text) {
  console.error('對話中斷：', a.sid, text);
  failed.set(a.sid, { r: 's', t: text, ts: now() });
}
async function pump(a) {
  try {
    for await (const e of a.run.events()) {
      if (e.working && a.status === 'idle') {
        a.status = 'working';
        clearTimeout(a.idle);
        emit({ t: 'state' });
      }
      handle(a, e);
    }
    // 沒有錯誤就結束，可是話還沒說完：背後的 Claude 自己關掉了
    if (isBusy(a) && !a.closing) broke(a, '背後的 Claude 突然結束了。再送一次訊息就能接續');
  } catch (err) {
    if (!a.forced) broke(a, '連線中斷：' + S.clip(err.message, 500) + (howTo(err.message) || '。再送一次訊息就能接續'));
  } finally {
    drop(a);
  }
}
// 對話的程序結束了：收掉等批准的事，從清單拿掉（之後看紀錄檔）
function drop(a) {
  clearTimeout(a.idle);
  for (const d of [...decisions.values()]) if (d.sid === a.sid) d.finish({ behavior: 'deny', message: '對話已結束' });
  if (agents.get(a.sid) === a) agents.delete(a.sid);
  changed(a.sid);
}

// ---------- 開始、叫停、關閉 ----------
// item：接續的舊對話；沒有就是新對話
async function launch(sid, cwd, item) {
  fs.mkdirSync(UPLOADS, { recursive: true }); // 要先存在，Claude 讀附檔才不用每次請示
  const pref = C.prefOf(sid);
  const lost = info.known && !info.models.some((m) => m.id === pref.model); // 選過的模型後來被拿掉了：用帳號預設的，不要整段不能用
  const old = item ? await S.load(item.file) : { msgs: [], ctx: 0, model: '' };
  const a = {
    sid,
    cwd,
    status: 'idle',
    activity: '',
    partial: '',
    background: [],
    live: [],
    where: new Map(), // 工具編號 → 執行前檢查時的位置，請示時用同一個
    base: old.msgs.slice(),
    ctx: old.ctx,
    modelUsed: old.model,
    todos: null,
    title: item ? item.title : '',
    at: Date.now(),
  };
  a.run = await claude.start({
    sessionId: sid,
    resume: !!item,
    cwd,
    permissionMode: pref.mode,
    model: lost ? '' : pref.model,
    effort: pref.effort,
    extraDirs: [UPLOADS],
    onApproval: (name, input, opts) => ask(a, name, input || {}, opts),
    onPreTool: async (name, input, at = {}) => {
      if (at.id && at.cwd) a.where.set(at.id, at.cwd);
      if (a.where.size > 200) a.where.delete(a.where.keys().next().value);
      await policy.ready(input, cwd, at.cwd);
      const why = policy.riskOf(name, input, cwd, at.cwd);
      return why ? { ask: '高風險操作：' + why } : null;
    },
  });
  if (lost) a.live.push({ r: 'n', t: `原本選的模型（${pref.model}）現在沒有了，這次用帳號預設的模型`, ts: now() });
  agents.set(sid, a);
  pump(a);
  return a;
}
// 等它從清單拿掉；等不到就回傳 false
async function gone(a, ms = 5000) {
  for (let t = 0; t < ms && agents.get(a.sid) === a; t += 100) await sleep(100);
  return agents.get(a.sid) !== a;
}
async function agentFor(sid, cwd, item) {
  const cur = agents.get(sid);
  if (cur && !cur.closing) return cur;
  if (cur && !(await gone(cur))) {
    // 正在休息的先等它收好，太久就直接關
    cur.run.close();
    agents.delete(sid);
  }
  if (!starting.has(sid))
    starting.set(
      sid,
      launch(sid, cwd, item).finally(() => starting.delete(sid)),
    );
  return starting.get(sid);
}
async function closeIdle(sid) {
  const a = agents.get(sid);
  if (!a) return;
  a.closing = true;
  a.run.close();
  await gone(a);
}
// 叫停：先請它停；過一陣子還沒停就強制結束，不會一直卡在執行中
async function stop(a) {
  const mark = (a.stopped = Symbol('stop'));
  setTimeout(() => {
    if (a.stopped === mark && isBusy(a)) forceStop(a);
  }, STOP_MS).unref();
  await Promise.race([a.run.cancel(), sleep(3000)]).catch(() => {}); // 已經停了也沒關係
}
async function forceStop(a) {
  console.error('叫停沒有反應，強制結束：', a.sid);
  a.forced = true;
  a.closing = true;
  failed.set(a.sid, { r: 's', t: '叫停後沒有反應，已經強制結束。再送一次訊息就能接續', ts: now() });
  a.run.close();
  if (!(await gone(a))) drop(a);
}
function closeAll() {
  for (const a of agents.values()) {
    try {
      a.run.close();
    } catch {
      /* 已關 */
    }
  }
}

module.exports = {
  restLater,
  agents,
  starting,
  decisions,
  failed,
  isBusy,
  isActive,
  activeCount,
  decide,
  agentFor,
  closeIdle,
  stop,
  closeAll,
};
