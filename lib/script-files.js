'use strict';
// 指令實際上會執行哪些檔案：把內容讀出來，交給 lib/policy.js 檢查
const fs = require('fs');
const path = require('path');
const { canRead } = require('./folders');

// 包在腳本裡的也要看：bash x.sh、.\x.ps1、x.cmd、npm run x、make x、python x.py、node x.js（讀檔案內容、package.json 的 scripts）
const MAX_SCRIPT = 512 * 1024;
const unquote = (t) => t.replace(/^["']|["']$/g, '');
// (python x.py)、{ make x; }：括號不是檔名的一部分
const word = (t) => {
  const s = t.replace(/^[({]+/, '');
  return unquote(/^[^(]*[)}]+$/.test(s) ? s.replace(/[)}]+$/, '') : s);
};
const winPath = (p) => (process.platform === 'win32' ? p.replace(/^\/([a-z])(?=\/|$)/i, '$1:') : p); // Git Bash 的 /d/x 是 D:/x
const OFFLINE = '要用到網路資料夾或連不到的磁碟裡的檔案，沒辦法先檢查';
// 連不到的位置要二十幾秒才有回答，讀下去整個程式都會停住：不讀，改成先問
const mustReach = (f) => {
  if (!canRead(f)) throw new Error(OFFLINE);
};
// Windows PowerShell 5.1 用 > 存的是 UTF-16；開頭的 BOM 也要拿掉，不然第一行會認不出來
function decode(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le', 2);
  if (b[0] === 0xfe && b[1] === 0xff)
    return b
      .subarray(2, b.length - (b.length % 2))
      .swap16()
      .toString('utf16le');
  return b.toString('utf8').replace(/^\ufeff/, '');
}
const readText = (f) => {
  mustReach(f);
  try {
    const st = fs.statSync(f);
    return st.isFile() && st.size <= MAX_SCRIPT ? decode(fs.readFileSync(f)) : '';
  } catch {
    return '';
  }
};
const noComments = (s) => s.replace(/^(\s*)@(?=[a-z])/gim, '$1').replace(/^\s*(#|::|rem\s).*$/gim, '');
// 一段指令拆成一個一個字；前面的 變數=值、env、timeout 60、then 這些不是真正要執行的程式，先拿掉
const WRAP = /^(env|cross-env|time|timeout|nohup|nice|command|exec)$/i; // 後面可以接自己的選項：timeout -k 5 60、env -u A、nice -n 10
const LEAD = /^(\w+=.*|env|cross-env|time|timeout|nohup|nice|command|exec|winpty|if|elif|while|until|then|do|else|!|\d+[smh]?)$/i;
function words(seg) {
  const s = seg.replace(/^\s*\$\w+\s*=\s*(?=[^\s"'$])/, '').replace(/^\s*(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'])*\s+)+/, '');
  const toks = (s.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((t) => word(t));
  let i = 0;
  while (i < toks.length && LEAD.test(toks[i]))
    if (WRAP.test(toks[i++])) for (; /^-/.test(toks[i] || ''); i++) if (/^(-[ksuCn]|--signal|--kill-after)$/.test(toks[i])) i++;
  return i < toks.length ? toks.slice(i) : toks;
}
function npmScripts(toks, dir) {
  const i = toks.findIndex((t) => /^(npm|pnpm|yarn|bun)(\.cmd)?$/i.test(t));
  if (i < 0) return [];
  const rest = toks
      .slice(i + 1)
      .filter((t, j, all) => !t.startsWith('-') && !/^(--prefix|-C|--cwd|--dir|-w|--workspace|--filter|-F)$/.test(all[j - 1] || '')),
    name = /^(run|run-script)$/.test(rest[0]) ? rest[1] : rest[0];
  if (!name) return [];
  const pre = toks.findIndex((t) => /^(--prefix|-C|--cwd|--dir)$/.test(t)),
    at2 = pre > 0 && toks[pre + 1] ? path.resolve(dir, winPath(toks[pre + 1])) : dir;
  let scripts = {};
  const pkg = readText(path.join(at2, 'package.json'));
  try {
    scripts = JSON.parse(pkg).scripts || {};
  } catch {
    /* 沒有 package.json */
  }
  return ['pre' + name, name, 'post' + name]
    .filter((k) => typeof scripts[k] === 'string')
    .map((k) => ({ name: 'npm run ' + k, text: scripts[k], dir: at2 }));
}
// python x.py、node x.js、npx tsx x.ts、./x.py：會執行哪個檔案
const RUNNER = /^(python[\d.]*|py|node|nodemon|bun|deno|tsx|ts-node)$/i;
const BEFORE_RUNNER =
  /^(\w+=.*|sudo|npx|bunx|npm|pnpm|yarn|dlx|exec|env|time|nohup|start|Start-Process|\/\w|timeout|uv|poetry|pipenv|run|command|do|then|else|&|-\S*|\d+[smh]?)$/i;
const CODE_FILE = /\.(py|pyw|js|mjs|cjs|ts|mts|cts)$/i;
const baseName = (t) => t.replace(/^.*[\\/]/, '').replace(/\.(exe|cmd)$/i, '');
function codeFile(toks, dir) {
  let i = 0;
  while (i < toks.length && !RUNNER.test(baseName(toks[i])) && BEFORE_RUNNER.test(toks[i]))
    i += /^(--with|--python|--extra|--group|--project|--package|-p)$/.test(toks[i]) ? 2 : 1; // uv run --with requests x.py
  if (i >= toks.length) return null;
  let f = '';
  if (!RUNNER.test(baseName(toks[i]))) f = CODE_FILE.test(toks[i]) ? toks[i] : '';
  else
    for (let j = i + 1; j < toks.length && !f; j++) {
      const t = toks[j].replace(/^</, ''); // python < x.py
      if (!t) continue;
      if (t === '-m' && toks[j + 1]) {
        f = toks[j + 1].replace(/\./g, '/') + '.py'; // python -m x
        break;
      }
      if (/^(-[A-Za-z]{0,2}c|-e|-p|-pe|-v|-V|--eval|--print|--check|--version)$/.test(t)) return null; // 不是執行檔案；寫在指令裡的程式碼另外看
      if (/^(-r|--require|--import|--loader|--env-file|-X|-W)$/.test(t)) j++;
      else if (!t.startsWith('-') && !(t === 'run' && /^(bun|deno)$/i.test(baseName(toks[i])))) f = t;
    }
  if (!f) return null;
  const full = path.resolve(dir, winPath(f));
  for (const p of [full, full + '.js', path.join(full, 'index.js')]) {
    const text = readText(p);
    if (text) return { name: path.basename(p), text, code: true };
  }
  return null;
}
// make x：Makefile 裡那個目標（和它需要的目標）會執行的指令
function makeTargets(toks, dir) {
  if (!/^(make|gmake|mingw32-make)$/i.test(baseName(toks[0]))) return [];
  const args = toks.slice(1);
  const c = args.indexOf('-C');
  const f = args.indexOf('-f');
  const at2 = c >= 0 && args[c + 1] ? path.resolve(dir, winPath(args[c + 1])) : dir;
  const names = f >= 0 && args[f + 1] ? [args[f + 1]] : ['GNUmakefile', 'makefile', 'Makefile'];
  const text = names.map((x) => readText(path.resolve(at2, winPath(x)))).find(Boolean);
  if (!text || args.some((t) => /^(-n|--dry-run|--just-print)$/.test(t))) return [];
  const vars = new Map();
  const rules = new Map();
  let first = '';
  let now = [];
  for (const line of text.replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
    const v = /^(\w+)\s*[:?]?=\s*(.*)$/.exec(line);
    const r = /^([^\s:#=][^:#=]*):(?!=)([^;#]*)/.exec(line);
    if (/^\t/.test(line)) for (const x of now) x.run.push(line.trim().replace(/^[@+-]+/, ''));
    else if (v) vars.set(v[1], v[2].trim());
    else if (r) {
      now = r[1]
        .trim()
        .split(/\s+/)
        .map((name) => {
          if (!first && !name.startsWith('.')) first = name;
          if (!rules.has(name)) rules.set(name, { needs: [], run: [] });
          const x = rules.get(name);
          x.needs.push(...r[2].trim().split(/\s+/));
          return x;
        });
    }
  }
  const asked = args.filter((t, i) => !/^-|=/.test(t) && !/^-[Cf]$/.test(args[i - 1] || ''));
  const seen = new Set();
  const run = [];
  const todo = asked.length ? asked : [first];
  while (todo.length && seen.size < 200) {
    const name = todo.pop();
    if (seen.has(name) || !rules.has(name)) continue;
    seen.add(name);
    run.push(...rules.get(name).run);
    todo.push(...rules.get(name).needs);
  }
  const fill = (s) => s.replace(/\$[({](\w+)[)}]/g, (m, k) => (vars.get(k) || m).slice(0, 200));
  return run.length ? [{ name: 'Makefile', text: run.map(fill).join('\n'), dir: at2 }] : [];
}
// git restore src、git checkout -- src/：一次丟掉整個資料夾的修改。單一檔案不問
function dropsFolder(cmd, cwd) {
  let dir = cwd;
  for (const seg of cmd.split(/\r?\n|;|&&|\|\||\||&(?!\d)/)) {
    const toks = words(seg);
    if (/^(cd|pushd|Set-Location|sl)$/i.test(toks[0] || '')) {
      const to = toks.slice(1).find((t) => !/^(-|\/d$)/i.test(t));
      if (cwd && to && dir.length < 1000) dir = path.resolve(dir, winPath(to));
      continue;
    }
    if (baseName(toks[0] || '') !== 'git') continue;
    let base = dir;
    let i = 1;
    for (; i < toks.length && toks[i].startsWith('-'); i++)
      if (/^-[Cc]$/.test(toks[i])) {
        i++;
        if (cwd && toks[i - 1] === '-C' && toks[i]) base = path.resolve(base, winPath(toks[i]));
      }
    const args = toks.slice(i + 1);
    const isFolder = (t) => {
      if (/[\\/]$|[*?]/.test(t)) return true;
      if (cwd) mustReach(path.resolve(base, winPath(t)));
      try {
        return !!cwd && fs.statSync(path.resolve(base, winPath(t))).isDirectory();
      } catch {
        return false;
      }
    };
    let targets = [];
    if (toks[i] === 'restore') {
      if (args.some((t) => /^(--staged|-S)$/.test(t)) && !args.some((t) => /^(--worktree|-W)$/.test(t))) continue;
      targets = args.filter((t, j) => !t.startsWith('-') && !/^(-s|--source)$/.test(args[j - 1] || ''));
    } else if (toks[i] === 'checkout' && !args.some((t) => /^(-b|-B|--orphan)$/.test(t))) {
      const cut = args.indexOf('--');
      targets = cut >= 0 ? args.slice(cut + 1) : args.filter((t) => !t.startsWith('-'));
    }
    if (targets.some(isFolder)) return true;
  }
  return false;
}
// ./deploy：沒有副檔名，看第一行寫要用什麼執行
function noExtension(t, dir) {
  if (!/[\\/]/.test(t) || /\.\w+$/.test(t)) return null;
  const full = path.resolve(dir, winPath(t));
  const text = readText(full);
  const by = /^#!([^\n]*)/.exec(text);
  if (!by) return null;
  const name = path.basename(full);
  return /python|node|bun|deno|tsx/.test(by[1])
    ? { name, text, code: true }
    : { name, text: noComments(text), dir: path.dirname(full), run: dir };
}
const PIPED =
  /(?:^|[\s;&|(])(?:cat|type|gc|Get-Content)\s+(?:-Encoding\s+\w+\s+|-\w+\s+){0,4}("[^"\n]+"|'[^'\n]+'|(?!-)[^\s"';&|]+)(?:\s+-Encoding\s+\w+|\s+-\w+){0,4}\s*\|\s*(?:(?:sudo|env|-\S+|\w+=\S*|[^\s;&|"']{0,300}\/env)\s+){0,6}(?:[^\s;&|"']{0,300}[\\/])?(?:(?:bash|sh|zsh|dash|iex|Invoke-Expression)\b|(?:powershell|pwsh)(?:\.exe)?(?=(?:\s+-(?:nop\w*|nol\w*|noni\w*|noe\w*|sta|mta|(?:ex\w*|ep|w\w*|v\w*|in\w*|o\w*)\s+[^\s;&|]+)){0,8}\s*(?:$|[\n;&|)])|[^\n;&|]{0,200}\s-\s*(?:$|[\n;&|)]))|(python[\d.]*|node)(?=\s*(?:$|[\n;&|)]|-(?:\s|$))))/gi;
// bash -c "$(cat x.sh)"、eval "$(cat x.sh)"、bash <(cat x.sh)：也是執行那個檔案
const SUBST =
  /\b(?:(?:bash|sh|zsh|dash)\s+(?:-\w+\s+){0,4}|eval\s+|source\s+|\.\s+)["']?(?:\$\(|<\(|`)\s*(?:cat\s+|<\s*)("[^"\n]+"|'[^'\n]+'|[^\s"'`;&|)]+)\s*[)`]/g;
// sed "s|a|b|"、grep "a|b"：引號裡的 | 不是管線
const PATTERN = /\b((?:sed|grep|egrep|rg|awk)\s+(?:-\S+\s+){0,6})("[^"\n]*"|'[^'\n]*')/g;
const noBars = (all, head, q) => (/\$\(|`/.test(q) ? all : head + q.replace(/\|/g, ' '));
function scriptsIn(cmd, cwd) {
  const out = [];
  let dir = cwd;
  // cat x.sh | bash
  const parts = cmd
    .replace(PATTERN, noBars)
    .replace(SUBST, (all, f) => `${all}\nbash ${f}\n`)
    .replace(PIPED, (all, f, code) => `${all}\n${code || 'bash'} ${f}\n`)
    .split(/\r?\n|;|&&|\|\||\||&(?!\d)|[{(]\s+|(?<=\))\s*\{/);
  for (const seg of parts) {
    const toks = words(seg);
    if (!toks.length) continue;
    if (/^(cd|pushd|Set-Location|sl)$/i.test(toks[0])) {
      const to = toks.slice(1).find((t) => !/^(-|\/d$)/i.test(t));
      if (to && dir.length < 1000) dir = path.resolve(dir, winPath(to));
      continue;
    }
    out.push(...npmScripts(toks, dir), ...makeTargets(toks, dir));
    // 一次跑好幾個：concurrently "npm run a" "npm run b"、run-s a b；還有 node --run a
    const many = toks.findIndex((t) => /^(concurrently|run-s|run-p|npm-run-all)$/i.test(baseName(t)));
    if (many >= 0 && many < 4)
      for (const t of toks.slice(many + 1, many + 20)) {
        if (/\s/.test(t)) out.push({ name: t.slice(0, 40), text: t, dir });
        else if (!t.startsWith('-')) out.push(...npmScripts(['npm', 'run', t.replace(/^npm:/, '')], dir));
      }
    const own = toks.indexOf('--run');
    if (own > 0 && /^node$/i.test(baseName(toks[own - 1])) && toks[own + 1]) out.push(...npmScripts(['npm', 'run', toks[own + 1]], dir));
    // psql -f x.sql、sqlite3 a.db < x.sql
    if (/^(psql|mysql|mariadb|sqlite3|sqlcmd)$/i.test(baseName(toks[0])))
      for (const t of toks.slice(1)) {
        const f = t.replace(/^(<|-f|-i|--file=)/, '').replace(/^\.read\s+/, '');
        const text = /\.sql$/i.test(f) && readText(path.resolve(dir, winPath(f)));
        if (text) out.push({ name: path.basename(f), text: text.replace(/--[^\n]*/g, ''), sql: true });
      }
    const code = codeFile(toks, dir) || noExtension(toks[0], dir);
    if (code) out.push(code);
    const shell = toks.findIndex((t) =>
      /^(.*[\\/])?(bash|sh|zsh|dash|source|\.|call|powershell|pwsh|cmd|start|Start-Process|sudo)(\.exe)?$/i.test(t),
    ); // 直接執行，或交給 shell 執行
    const f =
      shell === 0
        ? toks.slice(1).find((t) => /\.(sh|bash|ps1|bat|cmd)$/i.test(t)) ||
          (/^(.*[\\/])?(bash|sh|zsh|dash|source|\.)(\.exe)?$/i.test(toks[0]) &&
            (toks.slice(1).find((t) => !/^(-|<$)/.test(t)) || '').replace(/^</, ''))
        : /\.(sh|bash|ps1|bat|cmd)$/i.test(toks[0])
          ? toks[0]
          : '';
    if (f) {
      const full = path.resolve(dir, winPath(f)),
        text = readText(full);
      if (text) out.push({ name: path.basename(f), text: noComments(text), dir: path.dirname(full), run: dir });
    }
  }
  return out;
}

module.exports = { scriptsIn, dropsFolder, OFFLINE };
