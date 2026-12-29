'use strict';
// 最後載入：接收即時更新，開始執行
// ---------- 即時更新 ----------
let loading = null,
  again = false;
function load() {
  if (loading) {
    again = true;
    return loading;
  }
  loading = (async () => {
    try {
      do {
        again = false;
        const r = await fetch('/api/state');
        if (r.ok) state = await r.json();
      } while (again);
      if (renewed()) return;
      for (const x of unread) if ((x === sel && document.hasFocus()) || !state.sessions.some((s) => s.sid === x)) unread.delete(x); // 正在看的、已經刪掉的不算
      if (sel && !cur()) {
        sel = '';
        chat = null;
      }
      draw();
    } catch {
      /* 斷線：等重新連上 */
    } finally {
      loading = null;
    }
  })();
  return loading;
}
// 程式自己重新啟動過了：畫面也換成新的。有還沒送出的圖片、附檔，或對話框開著時先等一下，免得弄丟
let firstPid = 0;
function renewed() {
  if (!firstPid) firstPid = state.pid;
  if (
    firstPid === state.pid ||
    document.querySelector('dialog[open]') ||
    sending ||
    [...drafts.values()].some((d) => d.imgs.length || d.files.length)
  )
    return false;
  leave.quiet = true;
  location.reload();
  return true;
}
$('ta').value = draft().text;
grow();
const es = new EventSource('/api/events?tab=' + TAB);
es.onopen = () => {
  load().then(() => {
    fetchChat();
    if (!sel) drawMsgs();
  });
};
es.onerror = () => {
  if (es.readyState !== 1) toast('連線中斷，正在重新連線…');
};
es.onmessage = (ev) => {
  const e = JSON.parse(ev.data);
  if (e.t === 'state') load();
  else if (e.t === 'say') tell(e.text);
  else if (e.t === 'core') coreStep(e.text);
  else if (e.t === 'delta') {
    if (e.sid === sel && chat) {
      chat.partial += e.text;
      drawPartial();
    }
  } else if (e.t === 'msg') {
    if (e.sid === sel) fetchChat();
  } else if (e.t === 'note' && (e.sid !== sel || !document.hasFocus())) {
    unread.add(e.sid);
    const s = state && state.sessions.find((x) => x.sid === e.sid);
    if (!document.hasFocus() && 'Notification' in window && Notification.permission === 'granted') {
      const n = new Notification(s ? clip(s.title, 40) : 'Claude Chat', { body: e.text, tag: e.sid, icon: 'icon.svg' });
      n.onclick = () => {
        window.focus();
        select(e.sid);
        n.close();
      };
    }
    if (e.sid !== sel && !(e.done && $('toast')._ask && $('toast').classList.contains('show'))) {
      toast(`${s ? clip(s.title, 20) : '對話'}：${e.text}`, e.sid);
      $('toast')._ask = !e.done;
    }
    draw();
  } // 「等你批准」的提示還在時，不被「回覆好了」蓋掉（清單上都看得到）
};
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) load();
});
addEventListener('focus', () => {
  if (unread.delete(sel)) draw();
});
setInterval(() => {
  if (!document.hidden) load();
}, 15000); // 終端機那邊的新對話
if (location.hash === '#update') {
  history.replaceState(null, '', '/');
  toast('有新版：還有對話在執行，先不更換。做完後再點一次 start.cmd');
}
