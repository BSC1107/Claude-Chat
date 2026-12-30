'use strict';
// Python、Node 的程式碼：看得出來的危險動作。只看這個檔案本身，不追它引用的其他檔案
const SAFE_DIR = /^(tmp|temp|dist|build|out|node_modules|coverage|\.?cache|__pycache__|\.next|\.pytest_cache|\.tmp[\w.-]*)$/i;
const TEMP_MADE = /\b(mkdtemp(Sync)?|tempfile|gettempdir|tmpdir|TemporaryDirectory|TMPDIR|TEMP|TMP)\b/g; // 系統暫存區
const TEMP_ENV = /\b(?:environ(?:\.get)?|getenv|env)\s*[[(]\s*["'](?:TMPDIR|TEMP|TMP)["']/; // os.environ['TEMP']
const TEMP_PATH = /^(\/tmp\/|[a-z]:[\\/]+users[\\/]+[^\\/]+[\\/]+appdata[\\/]+local[\\/]+temp[\\/])/i;
const ELSEWHERE = /^([a-z]:|[\\/~]|\$)/i; // 絕對路徑、家目錄
const HOMEISH = /homedir|expanduser|USERPROFILE|HOMEPATH|Path\.home|\bHOME\b/;
const DELETE_CALL = /\b(rmtree|emptyDir(?:Sync)?|rimraf(?:Sync|\.sync)?|removeSync|rm(?:dir)?(?:Sync)?)\s*\(/g;
const RUN_CALL =
  /\b(?:system|popen|Popen|run|call|executemany|prepare|(?:execute|query)Raw(?:Unsafe)?|check_call|check_output|getoutput|getstatusoutput|exec(?:File)?(?:Sync)?|spawn(?:Sync)?|execa|execute|executescript|query)\s*\(|\$(?=`)/g;
const LISTING = /\b(glob|iglob|rglob|listdir|scandir|iterdir|walk|readdir(?:Sync)?)\s*\(([^\n]*)/; // 列出資料夾裡的檔案
const LITERAL = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
const WIPE_SQL = /(^|;)\s*(TRUNCATE\s|DROP\s+(TABLE|DATABASE|SCHEMA)\s|DELETE\s+FROM\s+[\w."`[\]]+\s*(;|$))/i;
const WIPE_CALL = /\.deleteMany\s*\(\s*(\{\s*\})?\s*\)/; // Prisma、Mongoose 不帶條件的
// 真的會執行指令的呼叫（regex.exec 不算）
const RUNS =
  /(?:(?<!\.)\bexec|\b(?:child_process|cp)(?:["']\))?\.exec|\bexec(?:File)?Sync|\bexecFile|\bspawn(?:Sync)?|\bexeca|\bsystem|\b[pP]open|\bcheck_call|\bcheck_output|\bgetoutput|\bsubprocess\.\w+)\s*\(\s*([^\n]{0,80})/;
const WRITES = /\b(post|put|delete|patch)\b|\b(data|body|json)\s*[=:]/i;
const MAX = 600; // 一次呼叫、一個變數的內容最多看這麼長

const literals = (s) => [...s.matchAll(LITERAL)].map((x) => x[1] ?? x[2] ?? x[3]);
const outside = (s, fn) => {
  let at = 0;
  let out = '';
  for (const m of s.matchAll(LITERAL)) {
    out += fn(s.slice(at, m.index)) + m[0];
    at = m.index + m[0].length;
  }
  return out + fn(s.slice(at));
};
// 從開頭到這一段結束：對應的右括號，或（變數的內容）括號外的換行、分號、逗號
function piece(code, from, inCall) {
  let depth = 0;
  let quote = '';
  const end = Math.min(code.length, from + MAX);
  for (let i = from; i < end; i++) {
    const c = code[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (/["'`]/.test(c)) quote = c;
    else if (/[([{]/.test(c)) depth++;
    else if (/[)\]}]/.test(c) && --depth < 0) return code.slice(from, i);
    else if (!inCall && !depth && /[\n;,]/.test(c)) return code.slice(from, i);
  }
  return code.slice(from, end);
}
// 變數 → 它被設定成什麼（同一個檔案裡的）
function assignments(code) {
  const vars = new Map();
  const add = (name, text) => {
    if (!vars.has(name)) vars.set(name, []);
    vars.get(name).push(text);
  };
  for (const m of code.matchAll(/(?<![\w.$])([A-Za-z_]\w*)[ \t]*(?::[ \t]*[\w.[\]]{1,40}[ \t]*)?\+?=(?![=>])[ \t]*/g))
    add(m[1], () => piece(code, m.index + m[0].length));
  for (const m of code.matchAll(/\bas[ \t]+(\w+)[ \t]*:/g))
    add(m[1], () =>
      code
        .slice(Math.max(0, m.index - 200), m.index)
        .split('\n')
        .pop(),
    );
  return vars;
}
// for (const d of ['dist', 'build'])、for d in ['dist', 'build']：迴圈變數會是哪些字。看不出來的不算
function loopWords(code, vars) {
  const loops = new Map();
  // 放在變數裡的清單：只設定過一次、之後沒有再加東西的才算
  const fixed = (name) => {
    const set = vars.get(name) || [];
    if (set.length !== 1 || new RegExp(`(?<![\\w.$])${name}\\s*(?:\\[|\\.(?:push|unshift|splice|fill|append|extend|insert)\\b)`).test(code))
      return '';
    const m = /^\s*[[(]([\s\S]*)[\])]\s*$/.exec(set[0]());
    return m ? m[1] : '';
  };
  const own = new Set(); // 下面 forEach 認得的那幾個參數在哪裡
  const add = (name, list) => {
    const plain = !!list && !list.replace(LITERAL, '').replace(/[\s,]/g, '') && !vars.has(name);
    const old = loops.get(name);
    loops.set(name, plain && old !== null ? [...(old || []), ...literals(list)] : null);
  };
  for (const m of code.matchAll(/\bfor\s*\(?\s*(?:(?:const|let|var)\s+)?([A-Za-z_]\w*)\s+(?:of|in)\s+/g)) {
    const from = m.index + m[0].length;
    const [name] = /^[A-Za-z_]\w*(?=\s*[):])/.exec(code.slice(from, from + 80)) || [];
    add(m[1], /^[[(]/.test(code[from] || '') ? piece(code, from + 1, true) : name ? fixed(name) : '');
  }
  // ['dist', 'build'].forEach((d) => …)
  for (const m of code.matchAll(
    /(?:\[([^[\]]{0,400})\]|(?<![\w.$])([A-Za-z_]\w*))\s*\.forEach\s*\(\s*(?:async\s*)?\(?\s*([A-Za-z_]\w*)/g,
  )) {
    add(m[3], m[1] ?? fixed(m[2]));
    own.add(m.index + m[0].length - m[3].length);
  }
  // 函式的參數剛好和迴圈變數同名：那個名字會是什麼就說不準了
  for (const m of code.matchAll(
    /\b(?:function\b[^(\n]{0,80}|def\s+\w+\s*)\(([^()]{0,300})\)|(?:\(([^()]{0,300})\)|(?<![\w.$])([A-Za-z_]\w*))\s*=>|\blambda\s+([^:\n]{0,100}):/g,
  )) {
    const from = m.index + (m[2] === undefined ? 0 : 1);
    for (const x of (m[1] ?? m[2] ?? m[3] ?? m[4]).matchAll(/[A-Za-z_]\w*/g))
      if (loops.has(x[0]) && !own.has(from + x.index)) loops.set(x[0], null);
  }
  return loops;
}
function safeInLoop(target, vars, loops) {
  const m = /(?<![\w.$])([A-Za-z_]\w*)\s*\)?\s*$/.exec(target);
  const list = m && loops.get(m[1]);
  if (!list || !list.length) return isSafe(target, vars); // 不是迴圈變數，或看不出有哪些
  return list.every((x) => isSafe(target.slice(0, m.index) + JSON.stringify(x) + target.slice(m.index + m[1].length), vars));
}
// 自己包的小函式：const sh = (c) => execSync(c)、def git(*a): subprocess.run(['git', *a])。回傳名稱 → 固定在前面的程式
function wrappers(code) {
  const out = new Map();
  for (const m of code.matchAll(
    /\bdef\s+(\w+)\s*\([^)\n]{0,200}\)[^:\n]{0,60}:|\bfunction\s+(\w+)\s*\([^)\n]{0,200}\)\s*\{|\b(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^)\n]{0,200}\)|\w+)\s*=>/g,
  )) {
    if (out.size >= 30) break;
    const from = m.index + m[0].length;
    let body = code.slice(from, from + MAX);
    if (m[1]) body = body.split(/\n(?=[^\s#])/)[0];
    else if (m[2]) body = piece(code, from, true);
    else if (/^\s*\{/.test(body)) body = piece(code, from + body.indexOf('{') + 1, true);
    else body = piece(code, from);
    const run = RUNS.exec(body);
    if (!run) continue;
    const first = /^\[?\s*(["'])([\w.-]+)\1\s*,|^f?["'`]([\w.-]+(?: [\w.-]+)*) \$?\{/.exec(run[1] || '');
    out.set(m[1] || m[2] || m[3], first ? first[2] || first[3] : '');
  }
  return out;
}
// 變數只是剛好叫 tmpdir、TMP，在檔案裡另外設定過的：看它的內容，不看名字
const usesTemp = (bare, vars) =>
  [...bare.matchAll(TEMP_MADE)].some(
    (m) => !vars.has(m[0]) || /\.\s*$/.test(bare.slice(0, m.index)) || /^\s*\(/.test(bare.slice(m.index + m[0].length)),
  );
// 整個系統暫存區本身，不是裡面的某個東西
const TEMP_ITSELF =
  /^(?:(?:[\w.]+|require\(["'][\w:]+["']\))\.)?(?:(?:tmpdir|gettempdir)\(\)|env\.(?:TEMP|TMP|TMPDIR)|(?:environ(?:\.get)?|getenv|env)[[(]["'](?:TEMP|TMP|TMPDIR)["'][\])])$/;
const isWholeTemp = (expr, vars, depth = 0) => {
  const s = expr.trim();
  return (
    TEMP_ITSELF.test(s) ||
    (depth < 3 && /^[A-Za-z_]\w*$/.test(s) && (vars.get(s) || []).slice(0, 20).some((x) => isWholeTemp(x(), vars, depth + 1)))
  );
};
// 刪的是專案裡的建置產物，或系統暫存區。看不出來的都不算
function isSafe(expr, vars, depth = 0) {
  const target = expr.replace(/\{[^{}]*\}/g, '');
  const texts = literals(target);
  if (!depth && isWholeTemp(target, vars)) return false;
  if (HOMEISH.test(target) || texts.some((t) => ELSEWHERE.test(t) && !TEMP_PATH.test(t))) return false;
  if (texts.some((t) => TEMP_PATH.test(t) && !t.includes('..'))) return true;
  const bare = target.replace(LITERAL, ' ');
  const up = texts.some((t) => t.includes('..'));
  if ((usesTemp(bare, vars) || TEMP_ENV.test(target)) && !up) return true;
  const [name] = /(?<![\w.])(?!(?:path|os|str|Path|join|resolve|fs|r|f|new|await|const)\b)[A-Za-z_]\w*(?!\w*\s*[.(])/.exec(bare) || [];
  const known = name && vars.get(name);
  const from =
    known && depth < 3 ? known.slice(0, 20).every((x) => isSafe(x(), vars, depth + 1)) : !!name && !known && /^(tmp|temp)/i.test(name);
  if (from && !up) return true;
  // 'dist'、path.join(__dirname, 'dist')：開頭的變數不能是別的地方
  const last = texts[texts.length - 1];
  if (last === undefined || (known && !from && known.some((x) => HOMEISH.test(x()) || literals(x()).some((t) => ELSEWHERE.test(t)))))
    return false;
  const parts = last
    .replace(/^\.[\\/]+/, '')
    .split(/[\\/]+/)
    .filter(Boolean);
  return parts.length > 0 && (SAFE_DIR.test(parts[parts.length - 1]) || (SAFE_DIR.test(parts[0]) && !up));
}

// fs.rmSync('src', opts)：選項放在變數裡
function optionsOf(args, vars) {
  const m = /,\s*([A-Za-z_]\w*)\s*$/.exec(args);
  const known = m && vars.get(m[1]);
  return known
    ? known
        .slice(0, 5)
        .map((x) => x())
        .join(' ')
    : '';
}
// command：檢查一般指令；ownApi：Claude Chat 自己的網址；tick：花太久時會丟出錯誤，當作有風險
function codeRisk(source, { command, ownApi, tick }) {
  const code = source
    .replace(/^[ \t]*(#|\/\/).*$/gm, '')
    .replace(/("""|''')([\s\S]*?)\1/g, (all, q, text) => '`' + text.replace(/`/g, ' ') + '`'); // Python 三個引號的字串，換成後面認得的寫法
  if (WIPE_CALL.test(code)) return '清空資料庫';
  if (ownApi.test(code) && WRITES.test(code)) return '呼叫 Claude Chat 自己的介面（等於替使用者按按鈕）';
  const vars = assignments(code);
  const loops = loopWords(code, vars);
  for (const m of code.matchAll(DELETE_CALL)) {
    tick();
    if (/\b(def|function)\s+$/.test(code.slice(Math.max(0, m.index - 12), m.index))) continue;
    const args = piece(code, m.index + m[0].length, true);
    if (/^rm(dir)?(Sync)?$/.test(m[1]) && !/recursive\s*:\s*(true|!0|1)/.test(args + optionsOf(args, vars))) continue;
    const target = piece(args, 0);
    if (!safeInLoop(target, vars, loops)) return '遞迴刪除資料夾（不會進資源回收筒）';
  }
  // 列出資料夾，再一個一個刪。只刪暫存檔、建置產物的不算
  for (const m of code.matchAll(/\bos\.(?:remove|unlink)\s*\(|\.unlink\s*\(|\bunlink(?:Sync)?\s*\(|\brm(?:Sync)?\s*\(/g)) {
    tick();
    const before = code.slice(Math.max(0, m.index - 400), m.index);
    const after = code.slice(m.index, m.index + 400).split(/[\n;]/)[0]; // [os.remove(f) for f in glob.glob('*.csv')]
    const near = LISTING.test(before) ? before : /\bfor\b/.test(after) ? after : '';
    const list = LISTING.exec(near);
    if (!list) continue;
    const from = piece(list[2], 0);
    if (!isSafe(from, vars, 1) && !/\.(log|tmp|temp|bak|old|pyc|map)\b/i.test(near)) return '批次刪除檔案（不會進資源回收筒）';
  }
  // 從程式裡執行的指令：把字串接起來，當成一般指令檢查。['git', 'push'] 也看得出來，先放進變數的也換回來
  const seen = new Set();
  const mine = wrappers(code);
  const calls = [...code.matchAll(RUN_CALL)];
  if (mine.size) {
    const names = [...mine.keys()].join('|');
    calls.push(...code.matchAll(new RegExp('(?<!\\b(?:def|function)\\s+)(?<![\\w.$])(' + names + ')\\s*\\(', 'g')));
  }
  for (const m of calls) {
    tick();
    const from = m.index + m[0].length;
    const raw = m[0] === '$' ? '`' + piece(code, from + 1, true).split('`')[0] + '`' : piece(code, from, true);
    let left = 6;
    const args = outside(raw, (s) =>
      s.replace(/(?<![\w.$])([A-Za-z_]\w*)(?![\w.(=:])/g, (name) => {
        const known = vars.get(name);
        return known && left-- > 0
          ? known
              .slice(0, 5)
              .map((x) => x())
              .join(' , ')
          : name;
      }),
    );
    if (literals(args).some((x) => WIPE_SQL.test(x))) return '清空資料庫';
    // 逗號、方括號隔開的是不同的字；用 + 或緊接著的是同一個字
    const said = literals(args)
      .map((x, i) => (i && /\s/.test(x) && !/["']/.test(x) ? `"${x}"` : x))
      .join(' ');
    const lead = said && mine.get(m[1]);
    const cmd = lead ? lead + ' ' + said : said;
    if (!cmd || seen.has(cmd)) continue;
    seen.add(cmd);
    const why = command(cmd);
    if (why) return why;
  }
  return '';
}

module.exports = { codeRisk };
