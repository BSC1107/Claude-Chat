'use strict';
// 回覆的排版：Markdown、程式碼區塊、圖片
// ---------- Markdown（先跳脫 HTML，再轉成少數安全標籤） ----------
const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function inline(x) {
  const keep = [];
  const hold = (s) => {
    keep.push(s);
    return `\u0000${keep.length - 1}\u0000`;
  };
  return esc(x.replace(/\u0000/g, ''))
    .replace(/`([^`]+)`/g, (m, c) => hold('<code>' + c + '</code>'))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, t, u) =>
      hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`),
    )
    .replace(/https?:\/\/[^\s<>()，。、；：）」\u0000]+/g, (u) => hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`))
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
    .replace(/\u0000(\d+)\u0000/g, (m, i) => keep[i]);
}
function mdHtml(src) {
  const L = String(src || '').split('\n'),
    out = [];
  let i = 0;
  const LI = /^\s*([-*•]|\d+[.)])\s+/;
  while (i < L.length) {
    const l = L[i];
    let m;
    if ((m = /^\s*(`{3,})/.exec(l))) {
      const end = new RegExp('^\\s*' + m[1]),
        b = [];
      i++;
      while (i < L.length && !end.test(L[i])) b.push(L[i++]);
      i++;
      out.push('<div class="pre"><pre>' + esc(b.join('\n')) + '</pre><button type="button">複製</button></div>');
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(L[i + 1] || '')) {
      const cells = (x, t) =>
        '<tr>' +
        x
          .trim()
          .replace(/^\||(?<!\\)\|$/g, '')
          .replace(/`[^`]*`|\\\|/g, (c) => c.replace(/\\?\|/g, '\u0001'))
          .split('|')
          .map((c) => `<${t}>${inline(c.trim().replace(/\u0001/g, '|'))}</${t}>`)
          .join('') +
        '</tr>';
      let t = cells(l, 'th');
      i += 2;
      while (i < L.length && /^\s*\|.*\|\s*$/.test(L[i])) t += cells(L[i++], 'td');
      out.push('<div class="tw"><table>' + t + '</table></div>');
      continue;
    }
    if ((m = /^\s*(#{1,6})\s+(.*)$/.exec(l))) {
      out.push(`<div class="h h${m[1].length}">${inline(m[2])}</div>`);
      i++;
      continue;
    }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(l)) {
      out.push('<hr>');
      i++;
      continue;
    }
    if (LI.test(l)) {
      const n = /^\s*(\d+)/.exec(l);
      let t = '';
      while (i < L.length && LI.test(L[i])) {
        t += `<li${/^\s{2,}/.test(L[i]) ? ' class="sub"' : ''}>${inline(L[i].replace(LI, ''))}</li>`;
        i++;
      }
      out.push(n ? `<ol start="${n[1]}">${t}</ol>` : `<ul>${t}</ul>`);
      continue;
    }
    if (/^\s*>/.test(l)) out.push('<blockquote>' + inline(l.replace(/^\s*>\s?/, '')) + '</blockquote>');
    else out.push(l.trim() ? '<p>' + inline(l) + '</p>' : '<div class="gap"></div>');
    i++;
  }
  return out.join('');
}
const copy = (t, b) =>
  navigator.clipboard.writeText(t).then(
    () => {
      if (!b) return toast('已複製');
      b.textContent = '已複製';
      setTimeout(() => {
        b.textContent = '複製';
      }, 1500);
    },
    () => toast('複製失敗'),
  );
document.addEventListener('click', (e) => {
  const b = e.target.closest('.pre button');
  if (b) copy(b.previousSibling.textContent, b);
});
function md(t, cls) {
  const d = h('div', { class: cls });
  d.innerHTML = mdHtml(t);
  return d;
}
function shotPaths(t, cwd) {
  // 完整路徑、相對於專案的路徑、![說明](路徑)、`含空格的 路徑`；網址不算
  const X = '\\.(?:png|jpe?g|gif|webp)',
    out = [],
    add = (p) => {
      p = p.trim().replace(/^<|>$/g, '');
      if (/^[a-z][a-z\d+.-]+:|^[\\/]{2}/i.test(p)) return;
      if (!/^[A-Za-z]:[\\/]/.test(p)) {
        if (!cwd) return;
        p = cwd.replace(/[\\/]+$/, '') + '/' + p.replace(/^\.?[\\/]+/, '');
      }
      out.push(p.replace(/\\/g, '/'));
    };
  const rest = t
    .replace(/https?:\/\/[^\s)>]+/g, ' ')
    .replace(new RegExp('!?\\[[^\\]\\n]*\\]\\(([^()\\n]+?' + X + ')\\)|`([^`\\n]+?' + X + ')`', 'gi'), (m, a, b) => {
      add(a || b);
      return ' ';
    });
  for (const p of rest.match(new RegExp('(?:[A-Za-z]:[\\\\/])?[^\\s<>"\'`|*?:()（）「」，。、；：]+?' + X + '(?![\\w.])', 'gi')) || [])
    add(p);
  return [...new Set(out)].slice(0, 12);
}
function shots(t, cwd) {
  // 回覆裡寫到的圖檔直接顯示；不能看的就不顯示
  const ps = shotPaths(t, cwd);
  if (!ps.length) return null;
  return h(
    'div',
    { class: 'shots' },
    ps.map((p) => {
      const im = h('img', {
        src: '/api/img?f=' + encodeURIComponent(p),
        alt: p,
        title: p,
        onclick: () => zoom(im.src),
        onerror: () => im.remove(),
      });
      return im;
    }),
  );
}
// 放大看圖：點一下或按 Esc 關掉
function zoom(src) {
  const d = h('dialog', { class: 'zoom', onclick: () => d.close() }, h('img', { src, alt: '' }));
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
}
