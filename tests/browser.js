'use strict';
// 測試用：開一個看不見的 Edge／Chrome，像人一樣點和打字。沒有瀏覽器或 Node 太舊（沒有 WebSocket）時，畫面測試會跳過
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { until, wait } = require('./app');
const e = process.env,
  exe = [
    [e['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'],
    [e.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'],
    [e.ProgramFiles, 'Google/Chrome/Application/chrome.exe'],
    [e.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'],
    ['/usr/bin', 'google-chrome'],
    ['/usr/bin', 'chromium'],
    ['/Applications', 'Google Chrome.app/Contents/MacOS/Google Chrome'],
  ]
    .filter(([r]) => r)
    .map(([r, p]) => path.join(r, p))
    .find((p) => fs.existsSync(p));
const skip = !exe ? '找不到 Edge 或 Chrome' : typeof WebSocket === 'undefined' ? '需要 Node 22 以上' : false;
const CODES = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38 };
async function page(t, app) {
  const prof = app.proj('browser');
  const browser = spawn(
    exe,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      '--user-data-dir=' + prof,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1200,860',
      app.url + '/',
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  const ended = new Promise((ok) => browser.on('exit', ok));
  const port = await until(() => fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8').split('\n')[0], '瀏覽器啟動', 30000);
  const target = await until(
    async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.startsWith(app.url)),
    '頁面',
    30000,
  );
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = no;
  });
  let n = 0;
  const waits = new Map(),
    errors = [],
    dialogs = []; // 瀏覽器自己跳出來的提示
  ws.onmessage = (m) => {
    const j = JSON.parse(m.data);
    if (j.method === 'Runtime.exceptionThrown')
      errors.push(j.params.exceptionDetails.exception?.description || j.params.exceptionDetails.text);
    if (j.method === 'Page.javascriptDialogOpening') dialogs.push(j.params.type);
    if (waits.has(j.id)) {
      waits.get(j.id)(j.result || {});
      waits.delete(j.id);
    }
  };
  const cmd = (method, params = {}) =>
    new Promise((ok) => {
      waits.set(++n, ok);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  app.closing.push(async () => {
    await Promise.race([cmd('Runtime.evaluate', { expression: 'leave.quiet = true' }), wait(1000)]); // 還有對話在執行也直接關，不問
    await Promise.race([cmd('Browser.close'), wait(2000)]);
    ws.close();
    browser.kill(); // 分頁自己關掉的話，上面那句送不到
    await Promise.race([ended, wait(5000)]); // 真的結束了才能刪資料夾，不然它會再寫回來
    await wait(300);
  });
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  const js = async (x) => {
    const r = await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails)
      throw new Error(x.slice(0, 100) + '：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result && r.result.value;
  };
  const see = (x, what) => until(() => js(x), what || x);
  // 點畫面上看得到的位置：被別的東西蓋住就算失敗。text：同樣的選擇器裡，找有這段文字的
  const click = async (q, text = '') => {
    const at = await until(
      () =>
        js(
          `(() => { const el = [...document.querySelectorAll(${JSON.stringify(q)})].find((x) => x.textContent.includes(${JSON.stringify(text)}) && x.checkVisibility()); if (!el || el.disabled) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, top = document.elementFromPoint(x, y); return top && (el === top || el.contains(top)) ? [x, y] : null; })()`,
        ),
      `點得到「${q} ${text}」`,
    );
    for (const type of ['mousePressed', 'mouseReleased'])
      await cmd('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 });
    await wait(60);
  };
  const key = async (k, mod = {}) => {
    const code = k.length === 1 ? 'Key' + k.toUpperCase() : k,
      modifiers = (mod.alt ? 1 : 0) + (mod.ctrl ? 2 : 0) + (mod.shift ? 8 : 0);
    for (const type of ['keyDown', 'keyUp'])
      await cmd('Input.dispatchKeyEvent', {
        type,
        key: k,
        code,
        modifiers,
        windowsVirtualKeyCode: CODES[k] || k.toUpperCase().charCodeAt(0),
        ...(type === 'keyDown' && k === 'Enter' ? { text: '\r' } : {}),
      });
    await wait(60);
  };
  const type = async (text) => {
    await cmd('Input.insertText', { text });
    await wait(60);
  };
  // 在對話上轉滾輪：dy 負的是往上，n 次
  const wheel = async (dy, n = 1, gap = 16) => {
    const [x, y] = await js(`(() => { const r = $('log').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    for (let i = 0; i < n; i++) {
      await cmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy });
      await wait(gap);
    }
  };
  const size = (width, height) => cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const shot = async (f) => fs.writeFileSync(f, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await see('!!state && !document.querySelector("#list:empty")', '畫面載入');
  return { cmd, wheel, js, see, click, key, type, size, shot, errors, dialogs };
}
module.exports = { page, skip };
