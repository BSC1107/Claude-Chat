'use strict';
// 即時更新：把變動推給開著的畫面（SSE）
const clients = new Set();

function emit(ev) {
  const data = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of clients) write(res, data);
}
function write(res, data) {
  try {
    res.write(data);
  } catch {
    clients.delete(res);
  }
}
setInterval(() => {
  for (const res of clients) write(res, ': ping\n\n');
}, 25000).unref();

module.exports = { clients, emit };
