'use strict';
// 高風險操作：不只靠提示詞，由程式實際攔下
// Claude 用指令做這些事時，一律先問使用者（PreToolUse hook 回傳 ask），授權開到「自動」也一樣。
// git 和子指令之間可以夾全域選項：git -C 資料夾 push、git -c k=v push、git --no-pager push
const G = String.raw`\bgit(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--?[\w-]+(?:=\S+)?))*\s+`;
const g = (rest, flags = 'i') => new RegExp(G + rest, flags);
const RULES = [
  [g(String.raw`push\b`), '推送到遠端（push）'],
  [g(String.raw`(merge|rebase)(?![\w-])[^\n;&|]*\b(main|master|production|prod)\b`), '合併或改寫主線分支'], // merge-base 只是查詢，不算
  [/\bgit\s+(checkout|switch)\s+(main|master)\b[\s\S]*\bgit\s+(merge|rebase|cherry-pick)(?![\w-])/i, '合併進主線分支'],
  [g(String.raw`tag\s+(?!-l\b|--list\b)[^\s-]`), '打版本標籤'],
  [g(String.raw`branch\s+(-[a-z]*D|-d|--delete)\b`, ''), '刪除分支'],
  [g(String.raw`reset\b[^\n;&|]*\s--hard\b`), '丟掉還沒提交的改動'], // 選項寫在後面也算：git reset HEAD~3 --hard
  [g(String.raw`clean\b(?![^\n;&|]*\s(-[a-z]*n[a-z]*|--dry-run)\b)[^\n;&|]*\s(-[a-z]*f|--force)`), '丟掉還沒提交的改動'], // git clean -d -f；只是預覽（-n）不算
  [g(String.raw`checkout\b[^\n;&|]*\s(-f|--force|\.\/?|:\/)(?=\s|$|[;&|)])`), '丟掉還沒提交的改動'], // git checkout .、git checkout -- .、git checkout -f
  [g(String.raw`restore\b(?![^\n;&|]*\s(--staged|-S)\b)[^\n;&|]*\s(\.\/?|:\/)(?=\s|$|[;&|)])`, ''), '丟掉還沒提交的改動'], // 只取消暫存（--staged）不算
  [/\bgit\s+filter-(branch|repo)\b/i, '改寫已提交的歷史'],
  [g(String.raw`commit\b[^\n;&|]*\s--amend\b`), '改寫已提交的歷史'],
  [g(String.raw`rebase\b(?![^\n;&|]*\s--(abort|continue|skip|quit|show-current-patch|edit-todo)\b)`), '改寫已提交的歷史'],
  [/(^|[\s;&|(])find\s[^\n;&|]*\s(-delete\b|-exec(dir)?\s+\S*\brm\b)/i, '批次刪除檔案（不會進資源回收筒）'],
  [/\b(npm|pnpm|yarn)\s+publish\b|\bkubectl\s+(apply|delete|rollout)\b|\b(fly|vercel|netlify|firebase)\s+deploy\b|\bterraform\s+(apply|destroy)\b|\bhelm\s+(install|upgrade|uninstall)\b/i, '部署或發佈'],
  [/\bgh\s+(pr\s+merge|release\s+(create|upload|delete|edit)|repo\s+(delete|archive|edit))\b|\bdocker\s+(image\s+)?push\b|\b(cargo|dotnet\s+nuget|gem)\s+(publish|push)\b|\btwine\s+upload\b/i, '部署或發佈'],
  [/(^|[\s;&|(])(ssh|scp|rsync)\s+[^\n]*@/i, '連到遠端主機操作'],
  [/\b(DROP\s+(TABLE|DATABASE)|TRUNCATE\s+TABLE)\b/i, '刪除資料庫資料表'],
  [/\.data(-[\w]+)?[\\/]+config\.json/i, '讀寫 Claude Chat 的設定檔'],
];
// 用指令呼叫 Claude Chat 自己會改資料的介面（等於替使用者按按鈕）：只看正式服務的埠號，只讀的 GET 不算
const OWN_PORT = Number(process.env.CHAT_PORT) || 47831;
const OWN_API = new RegExp(String.raw`(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0):${OWN_PORT}\b`, 'i');
const WRITES = /(^|\s)(-X|--request|-d|--data[\w-]*|--json|-F|--form[\w-]*|-T|-Method|-Body)(\s|=|$)|\b(POST|PUT|DELETE|PATCH)\b/i;
const ownApi = (cmd) => OWN_API.test(cmd) && WRITES.test(cmd);
// 遞迴刪除：建置產物、暫存資料夾、系統暫存區底下的東西不算（整個暫存區本身仍算）
const SAFE_DEL = /^(\.\/)?(node_modules|dist|build|out|\.cache|\.next|coverage|__pycache__|\.pytest_cache|tmp|temp|\.tmp[\w.-]*)\/?$|^(\$\{?(TEMP|TMP|TMPDIR)\}?|\$env:(TEMP|TMP)|%(TEMP|TMP)%|\/tmp)[\\/][^\s]+$/i;
const isRedirect = (t) => /^\d?>/.test(t) || /^\d?>&\d$/.test(t);
// 每一段指令（; && || | 換行分開）都檢查；Unix rm、PowerShell Remove-Item／ri／rm／del、cmd rd／rmdir／del /s 都算
const DEL_CMD = /^(rm|remove-item|ri|rmdir|rd|del|erase)$/i;
const RIMRAF = /^rimraf$/i; // 本來就是遞迴刪除，不用加 -r
const isRec = (t) => /^-[fivRrdI]*[rR][fivRrdI]*$/.test(t) || /^-r(e(c(u(r(s(e)?)?)?)?)?)?$/i.test(t) || /^--recursive$/i.test(t) || /^\/s$/i.test(t);
const PARAM_WITH_VALUE = /^-(ErrorAction|EA|WarningAction|WA|Include|Exclude|Filter|ErrorVariable|EV)$/i;
function segmentDelete(seg) {
  const toks = seg.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i].replace(/^[(&]+/, '').replace(/^.*[\\/]/, ''); // /bin/rm、\rm 也是 rm
    const rim = RIMRAF.test(w);
    if (!(DEL_CMD.test(w) || rim) || (i > 0 && /^git$/i.test(toks[i - 1]))) continue; // git rm 可從版本紀錄救回，不算
    const rest = toks.slice(i + 1);
    if (!rim && !rest.some(isRec)) continue;
    const targets = [];
    for (let j = 0; j < rest.length; j++) {
      const t = rest[j];
      if (PARAM_WITH_VALUE.test(t)) { j++; continue; }
      if (/^--?[\w-]+$/.test(t) || /^\/[a-z]$/i.test(t) || isRedirect(t)) continue;
      targets.push(t.replace(/["']/g, '').replace(/\)+$/, ''));
    }
    if (!targets.length) return true; // 目標從管線或變數來，看不出刪什麼
    if (targets.some((t) => t.includes('..') || !SAFE_DEL.test(t))) return true;
  }
  return false;
}
function recursiveDelete(cmd) { return String(cmd).split(/\r?\n|;|&&|\|\||\|/).some(segmentDelete); }
// 同一個指令的各種寫法都要檢查：原樣、去掉偽裝的（"git" push、g^it、git.exe、$(…)、反引號）、包在 bash -c "…"／eval "…" 裡面的
const SHELL_C = /(?:^|[\s;&|(])(?:\S*[\\/])?(?:bash|sh|zsh|dash|cmd|powershell|pwsh|wsl)(?:\.exe)?\s[^\n;&|]*?(?:-l?c|\/[ck]|-Command)\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/gi;
const EVAL = /(?:^|[\s;&|(])eval\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/gi;
function variants(cmd, depth = 0) {
  const n = cmd.replace(/\$\(|`|<\(/g, ' ; ').replace(/(\w)\^(?=\w)/g, '$1')
    .replace(/(["'])[^"'\n]*?([\w-]+)\.exe\1/gi, '$2').replace(/(["'])([\w.\/\\:~-]*)\1/g, '$2').replace(/\b([\w-]+)\.exe\b/gi, '$1');
  const out = n === cmd ? [cmd] : [cmd, n];
  if (depth < 3) for (const re of [SHELL_C, EVAL]) for (const m of cmd.matchAll(re)) out.push(...variants((m[1] ?? m[2] ?? '').replace(/\\(["\\$`])/g, '$1'), depth + 1));
  return out;
}
// 回傳風險說明；沒有風險回傳空字串
const CFG_FILE = /[\\/]\.data(-[\w]+)?[\\/]+config\.json$/i;
function riskOf(tool, input) {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return CFG_FILE.test(String((input && (input.file_path || input.notebook_path)) || '')) ? '改 Claude Chat 的設定檔' : '';
  if (!/^(Bash|PowerShell)$/.test(tool)) return '';
  const cmd = String((input && input.command) || '');
  const vs = variants(cmd);
  for (const v of vs) for (const [re, why] of RULES) if (re.test(v)) return why;
  if (ownApi(cmd)) return '呼叫 Claude Chat 自己的介面（等於替使用者按按鈕）';
  if (vs.some(recursiveDelete)) return '遞迴刪除資料夾（不會進資源回收筒）';
  return '';
}

module.exports = { riskOf };
