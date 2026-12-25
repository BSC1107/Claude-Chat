'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { open, until, wait } = require('./app');

test('做完再重新啟動：執行中不動、可以取消，全部做完才換', async (t) => {
  const a = await open(t), sid = a.chat('Shop', '甲', ['問', '答'], 5), { pid } = await a.state(), get = async () => (await a.one(sid)).status;
  assert.strictEqual((await a.post('/api/send', { sid, text: '慢慢做' })).code, 200); await until(async () => (await get()) === 'working', '開始執行');
  assert.strictEqual((await a.post('/api/restart')).code, 409); // 沒有指定要中斷就不重新啟動
  await a.post('/api/later', { kind: 'restart' }); assert.strictEqual((await a.state()).later, 'restart'); await a.post('/api/later', {}); assert.strictEqual((await a.state()).later, '');
  await a.post('/api/later', { kind: 'restart' }); await wait(4000); assert.strictEqual((await a.state()).pid, pid);
  await a.post('/api/send', { sid, text: '好了' }); await until(async () => (await get()) === 'idle', '做完');
  const s = await until(async () => { const x = await a.state(); return x.pid !== pid && x; }, '自己重新啟動'); assert.strictEqual(s.later, '');
});
test('批准：一般指令可以記住，高風險的不行；拒絕會帶上理由', async (t) => {
  const a = await open(t), sid = a.chat('Shop', '甲', ['問', '答'], 5), next = () => until(async () => (await a.state()).decisions[0], '等批准'), last = async () => (await (await fetch(`${a.url}/api/messages?sid=${sid}`)).json()).msgs.at(-1).t;
  await a.post('/api/send', { sid, text: '批准' }); let d = await next(); assert.ok(d.canAlways && !d.risk); assert.strictEqual((await a.one(sid)).status, 'waiting');
  await a.post('/api/decide', { id: d.id, action: 'allow' }); await until(async () => (await last()) === '已批准', '批准後繼續');
  await a.post('/api/send', { sid, text: '危險' }); d = await next(); assert.ok(d.risk && !d.canAlways); assert.strictEqual((await a.post('/api/decide', { id: d.id, action: 'always' })).code, 400);
  await a.post('/api/decide', { id: d.id, action: 'deny', message: '先不要' }); await until(async () => /先不要/.test(await last()), '拒絕後繼續');
});
test('只收自己畫面的請求', async (t) => {
  const a = await open(t); assert.strictEqual((await fetch(a.url + '/api/quit', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}' })).status, 403);
});
