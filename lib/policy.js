'use strict';
const fs = require('fs');
const path = require('path');
const scope = require('./scope');
// 高風險操作：不只靠提示詞，由程式實際攔下
// Claude 用指令做這些事時，一律先問使用者（PreToolUse hook 回傳 ask），授權開到「自動」也一樣。
// git 和子指令之間可以夾全域選項：git -C 資料夾 push、git -c k=v push、git --no-pager push
const G = String.raw`\bgit(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--?[\w-]+(?:=\S+)?))*\s+`;
const g = (rest, flags = 'i') => new RegExp(G + rest, flags);
// 指令開頭的位置（前面可以有 sudo、npx、& 這類，和程式的路徑），免得把別的指令裡提到的字也算進去。
// 先找一次所有開頭，規則只在那些位置比對：指令再長、再多重複也不會卡住
const PREFIX = /(?:sudo|npx|bunx|pnpm\s+dlx|yarn\s+dlx|command|nohup|start|php|bundle\s+exec|&)\s+(?:-\S+\s+)*/iy;
const PROGRAM_DIR = /[^\s;&|"']*[\\/]/y;
let lastText = null;
let lastStarts = [];
function startsOf(text) {
  if (text === lastText) return lastStarts;
  const found = new Set();
  for (const m of text.matchAll(/(?:^|[\n;&|({])[ \t]*(?=[^\s;|({])/g)) {
    let pos = m.index + m[0].length;
    if (found.has(pos)) continue;
    found.add(pos);
    for (PREFIX.lastIndex = pos; PREFIX.test(text) && !found.has(PREFIX.lastIndex); PREFIX.lastIndex = pos)
      found.add((pos = PREFIX.lastIndex));
    PROGRAM_DIR.lastIndex = pos;
    if (PROGRAM_DIR.test(text)) found.add(PROGRAM_DIR.lastIndex);
  }
  lastText = text;
  lastStarts = [...found];
  return lastStarts;
}
function at(rest) {
  const re = new RegExp(rest, 'iy');
  return {
    test: (text) =>
      startsOf(text).some((pos) => {
        re.lastIndex = pos;
        return re.test(text);
      }),
  };
}
// 同一段裡先出現 first、後面才有 rest：每段只從第一個 first 往後看一次，重複再多也不會變慢
const NET = String.raw`\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b`;
function inOrder(first, rest) {
  const a = new RegExp(first, 'i');
  return {
    test: (text) =>
      text.split(/[\n;]/).some((seg) => {
        const m = a.exec(seg);
        return !!m && rest.test(seg.slice(m.index + m[0].length));
      }),
  };
}
const RULES = [
  // 看不出真正會執行什麼的：先解碼、或把變數裡的東西當指令
  [
    /\b(base64\s+(-d|-D|--decode)|xxd\s+-r|openssl\s+(enc|base64)\s[^\n;&|]*-d)\b[^\n;]{0,400}\|\s*(sudo\s+)?((ba|z|da)?sh|python[\d.]*|node|perl)\b/i,
    '執行看不出內容的指令',
  ],
  [at(String.raw`(eval|(bash|sh|zsh)\s+-l?c)\s+"?\$(?!\()`), '執行看不出內容的指令'],
  [at(String.raw`(iex|Invoke-Expression)\b(?!\s*$)`), '執行看不出內容的指令'],
  [/\bFromBase64String\b[^\n]{0,400}\b(iex|Invoke-Expression|Invoke-Command|\.Invoke\()/i, '執行看不出內容的指令'],
  [at(String.raw`(sudo\s+\S|runas\s|Start-Process\b[^\n;|]*\s-Verb\s+["']?RunAs\b)`), '用系統管理員身分執行'],
  [
    at(
      String.raw`((winget|choco|scoop)\s+(install|uninstall|upgrade|remove)\b|msiexec\b|(npm|pnpm)\s+(i|install|add|uninstall)\s[^\n;&|]*(-g|--global)\b|yarn\s+global\s+(add|remove)\b|(Install|Uninstall)-(Module|Package)\b)`,
    ),
    '安裝或移除電腦上的軟體',
  ],
  [
    at(
      String.raw`(crontab\s+(?!-l\b)\S|schtasks(\.exe)?\b[^\n;&|]*\s\/(create|change|delete)\b|(Register|Set|Unregister)-ScheduledTask\b|New-Service\b|sc(\.exe)?\s+(create|config|delete)\b|reg(\.exe)?\s+add\b[^\n;&|]*\\Run(Once)?\b)`,
    ),
    '設定會自動執行的程式',
  ],
  [
    /(>>?|\b(tee|Set-Content|Add-Content|Out-File)\b[^\n;&|]*?)\s*["']?[^\s"';&|]*(\.(bashrc|bash_profile|zshrc|profile)\b|[\\/]\.git[\\/]hooks[\\/]|[\\/]\.ssh[\\/]|\.claude[\\/]settings(\.local)?\.json|(^|[\s"'])\$PROFILE\b)/i,
    '改會自動執行或放密碼的設定檔',
  ],
  [g(String.raw`config\b[^\n;&|]*\score\.(hooksPath|sshCommand|fsmonitor)[\s=]+[^\s;&|]`), '改會自動執行或放密碼的設定檔'],
  [
    inOrder(
      NET,
      /(@|-InFile\s+|--post-file[= ])["']?[^\s"';&|]{0,400}(\.env\b|id_(rsa|ed25519)\b|credentials|\.pem\b|\.pfx\b|\.ssh[\\/])/i,
    ),
    '把放密碼的檔案傳到網路上',
  ],
  [g(String.raw`config\b[^\n;&|]*\salias\.\S+\s+["']?[^\n;&|]*\b(push|reset|clean|rebase|rm)\b`), '替高風險的 Git 指令取別名'],
  [g(String.raw`stash\s+(drop|clear)\b`), '丟掉暫存起來的改動（stash）'],
  [g(String.raw`(update-ref\s+(-\S+\s+)*-d|reflog\s+(expire|delete)|gc\b[^\n;&|]*--prune=)`), '清掉 Git 的復原紀錄'],
  [g(String.raw`branch\s+[^\n;&|]*(\s|^)(-f|--force)\b|(?:branch\s+)(-f|--force)\b`), '強制移動分支'],
  [
    g(String.raw`(switch\b[^\n;&|]*\s(-f|--force|--discard-changes)|worktree\s+remove\b[^\n;&|]*\s(-f|--force))(?=\s|$|[;&|)])`),
    '丟掉還沒提交的改動',
  ],
  [at(String.raw`gh\s+api\b[^\n;&|]*\s(-X|--method)[\s=]*(DELETE|PUT|PATCH|POST)\b`), '改 GitHub 上的資料'],
  [at(String.raw`gh\s+workflow\s+run\b`), '啟動 GitHub 上的自動流程'],
  [at(String.raw`(vercel|netlify)\b[^\n;&|]*\s--prod\b|\bwrangler\s+(pages\s+)?(deploy|publish)\b`), '部署或發佈'],
  [
    at(
      String.raw`(wrangler\s+(pages\s+)?(deploy|publish)|railway\s+up|gcloud\s[^\n;&|]*\bdeploy|heroku\s+container:release|eas\s+(submit|update)|firebase\s+deploy|serverless\s+deploy|sls\s+deploy|cdk\s+(deploy|destroy)|pulumi\s+(up|destroy))\b`,
    ),
    '部署或發佈',
  ],
  [
    at(
      String.raw`(aws\s+s3\s+(rm|rb)\b|aws\s+s3\s+sync\b[^\n;&|]*\s--delete\b|gsutil\s+(-m\s+)?rm\b|az\s[^\n;&|]*\bdelete\b|gcloud\s[^\n;&|]*\bdelete\b)`,
    ),
    '刪除雲端上的資料',
  ],
  [
    at(String.raw`(docker|podman)[\s-]+(compose\s+[^\n;&|]*down\b[^\n;&|]*\s(-v|--volumes)|(system|volume|image)\s+prune|volume\s+rm)\b`),
    '刪除 Docker 的資料',
  ],
  [
    at(
      String.raw`(prisma\s+(migrate\s+reset|db\s+push\b[^\n;&|]*--force-reset)|(rails|rake)\s+db:(drop|reset)|(artisan|php\s+artisan)\s+(migrate:(fresh|reset)|db:wipe)|dropdb\s|redis-cli\b[^\n;&|]*\bFLUSH(ALL|DB))`,
    ),
    '清空資料庫',
  ],
  [at(String.raw`(psql|mysql|mariadb|sqlite3|sqlcmd)\b[^\n]*\bDELETE\s+FROM\s+[\w."\x60\[\]]+\s*(;|"|'|$)`), '刪除整張資料表的內容'],
  [at(String.raw`(robocopy(?:\.exe)?\b[^\n;&|]*\s\/(MIR|PURGE)\b|rsync\b[^\n;&|]*\s--delete)`), '同步時會刪除檔案（不會進資源回收筒）'],
  [/\[(System\.)?IO\.Directory\]::Delete\(/i, '遞迴刪除資料夾（不會進資源回收筒）'],
  [
    at(
      String.raw`(Clear-RecycleBin\b|diskpart\b|mkfs(\.\w+)?\s|format(\.com)?\s+[a-z]:|dd\s[^\n;&|]*\bof=\/dev\/|Format-Volume\b|Clear-Disk\b)`,
    ),
    '清空資源回收筒或磁碟',
  ],
  [at(String.raw`(shutdown(\.exe)?\s+[\/-]|Stop-Computer\b|Restart-Computer\b|reboot\b)`), '關機或重新開機'],
  [
    at(String.raw`(reg(\.exe)?\s+delete\b|(Remove-Item|ri|Remove-ItemProperty)\b[^\n;&|]*\b(HKCU|HKLM|HKEY_\w+|Registry::))`),
    '刪除 Windows 登錄資料',
  ],
  [
    at(String.raw`(taskkill(\.exe)?\b[^\n;&|]*\s\/IM\b|(Stop-Process|spps|kill)\b[^\n;&|]*\s-(Name|ProcessName)\b|killall\s|pkill\s)`),
    '關掉所有同名的程式（可能連 Claude Chat 一起關掉）',
  ],
  [
    inOrder(NET, /\|\s*(sudo\s+)?((ba|z|da)?sh|iex|Invoke-Expression|(python[\d.]*|node)(?=\s*-?\s*($|[;&|)])))(?=\s|$|[;&|)])/i),
    '直接執行從網路抓下來的程式',
  ],
  [
    inOrder(String.raw`\b(iex|Invoke-Expression)\b`, /\b(iwr|irm|curl|wget|Invoke-WebRequest|Invoke-RestMethod|DownloadString)\b/i),
    '直接執行從網路抓下來的程式',
  ],
  [at(String.raw`(powershell|pwsh)(\.exe)?\s[^\n;&|]*-e(nc(odedcommand)?|c)?\s+[A-Za-z0-9+\/=]{4,}`), '執行看不出內容的編碼指令'],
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
  [
    /\b(npm|pnpm|yarn)\s+publish\b|\bkubectl\s+(apply|delete|rollout)\b|\b(fly|vercel|netlify|firebase)\s+deploy\b|\bterraform\s+(apply|destroy)\b|\bhelm\s+(install|upgrade|uninstall)\b/i,
    '部署或發佈',
  ],
  [
    /\bgh\s+(pr\s+merge|release\s+(create|upload|delete|edit)|repo\s+(delete|archive|edit))\b|\bdocker\s+(image\s+)?push\b|\b(cargo|dotnet\s+nuget|gem)\s+(publish|push)\b|\btwine\s+upload\b/i,
    '部署或發佈',
  ],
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
const SAFE_DEL =
  /^(\.\/)?(node_modules|dist|build|out|\.cache|\.next|coverage|__pycache__|\.pytest_cache|tmp|temp|\.tmp[\w.-]*)\/?$|^(\$\{?(TEMP|TMP|TMPDIR)\}?|\$env:(TEMP|TMP)|%(TEMP|TMP)%|\/tmp)[\\/][^\s]+$/i;
const isRedirect = (t) => /^\d?>/.test(t) || /^\d?>&\d$/.test(t);
// 每一段指令（; && || | 換行分開）都檢查；Unix rm、PowerShell Remove-Item／ri／rm／del、cmd rd／rmdir／del /s 都算
const DEL_CMD = /^(rm|remove-item|ri|rmdir|rd|del|erase)$/i;
const RIMRAF = /^rimraf$/i; // 本來就是遞迴刪除，不用加 -r
const isRec = (t) =>
  /^-[fivRrdI]*[rR][fivRrdI]*$/.test(t) || /^-r(e(c(u(r(s(e)?)?)?)?)?)?$/i.test(t) || /^--recursive$/i.test(t) || /^\/s$/i.test(t);
const PARAM_WITH_VALUE = /^-(ErrorAction|EA|WarningAction|WA|Include|Exclude|Filter|ErrorVariable|EV)$/i;
function segmentDelete(seg) {
  const toks = seg.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  const lastRec = toks.findLastIndex(isRec);
  const first = toks.findIndex((t) => !/^(do|then|else|sudo|[({&]+)$/i.test(t)); // 真的在執行的指令在這裡，不是內嵌程式碼裡剛好有 del 這個字
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i].replace(/^[(&]+/, '').replace(/^.*[\\/]/, ''); // /bin/rm、\rm 也是 rm
    const rim = RIMRAF.test(w);
    if (!(DEL_CMD.test(w) || rim) || (i > 0 && /^git$/i.test(toks[i - 1]))) continue; // git rm 可從版本紀錄救回，不算
    const rest = toks.slice(i + 1);
    const rec = rim || lastRec > i;
    if (!rec && i !== first) continue;
    const targets = [];
    for (let j = 0; j < rest.length; j++) {
      const t = rest[j];
      if (PARAM_WITH_VALUE.test(t)) {
        j++;
        continue;
      }
      if (/^--?[\w-]+$/.test(t) || /^\/[a-z]$/i.test(t) || isRedirect(t)) continue;
      targets.push(t.replace(/["']/g, '').replace(/\)+$/, ''));
    }
    if (!rec) {
      if (targets.some((t) => /[*?]/.test(t) && !SAFE_GLOB.test(t))) return 'many'; // rm *、del src\*.js
      continue;
    }
    if (!targets.length) return 'tree'; // 目標從管線或變數來，看不出刪什麼
    return targets.some((t) => t.includes('..') || !SAFE_DEL.test(t)) ? 'tree' : ''; // 後面的都是它的參數，已經看過了
  }
  return '';
}
// 用萬用字元刪也不用問的：暫存區、建置產物資料夾裡的，和紀錄檔、暫存檔這類
const SAFE_GLOB =
  /^(\.\/)?(node_modules|dist|build|out|\.cache|\.next|coverage|__pycache__|tmp|temp)[\\/]|^(\$\{?(TEMP|TMP|TMPDIR)\}?|\$env:(TEMP|TMP)|%(TEMP|TMP)%|\/tmp)[\\/]|[\\/]AppData[\\/]Local[\\/]Temp[\\/]|\.(log|tmp|temp|bak|old|pyc|map|tsbuildinfo)$/i;
// 迴圈裡一個一個刪：for f in *; do rm $f; done
function loopDelete(cmd) {
  if (TEMPISH.test(cmd)) return false;
  let depth = 0; // 在幾層 do … done 裡面
  for (const seg of splitCmd(cmd)) {
    const s = seg.trim();
    if (/^do\b/.test(s)) depth++;
    if (depth && /^(do\s+)?(rm|unlink)\s+(-\S+\s+)*["']?\$/.test(s)) return true;
    if (/^done\b/.test(s)) depth--;
    if (/^foreach\s*\([^)]*\)\s*\{\s*(Remove-Item|ri|rm|del)\s/i.test(s)) return true;
  }
  return false;
}
const manyDelete = (cmd) => splitCmd(cmd).some((s) => segmentDelete(s) === 'many') || loopDelete(cmd);
// 內嵌的程式碼裡遞迴刪除：python -c "shutil.rmtree(…)"、node -e "fs.rmSync(…, { recursive: true })"
const INLINE =
  /\b(?:python[\d.]*|py|node|deno|bun|perl|ruby)(?:\.exe)?\s+(?:[\w.=:\/-]+\s+){0,6}?(?:-c|-e|-p|eval)\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/gi;
const inlineDelete = (cmd) =>
  [...cmd.matchAll(INLINE)].some((m) => {
    const code = m[1] ?? m[2];
    return /\b(rmtree|emptyDir(Sync)?|rimraf|rm_rf)\b/.test(code) || (/\brm(dir)?(Sync)?\s*\(/.test(code) && code.includes('recursive'));
  });
// 先抓下來、再執行：curl -o x.sh … && bash x.sh
const NET_RE = new RegExp(NET, 'i');
const SAVE_AS = /(?:\s-o\s+|\s--output[= ]|\s-OutFile\s+|>\s*)["']?([^\s"']+)/i;
function runsDownload(cmd) {
  const got = []; // 存成什麼檔、那一段之後的內容從哪裡開始
  for (const part of cmd.matchAll(/[^\n;&|]+/g)) {
    const first = part[0].search(NET_RE);
    const m = first < 0 ? null : SAVE_AS.exec(part[0].slice(first));
    if (m) got.push([m[1], part.index + part[0].length]);
    if (got.length >= 40) break;
  }
  return got.some(([file, end]) => {
    const name = path.basename(file.replace(/\\/g, '/'));
    return splitCmd(cmd.slice(end)).some((seg) => {
      const toks = (seg.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((t) => t.replace(/^[({"']+|["')}]+$/g, ''));
      const i = toks.findIndex((t) => path.basename(t.replace(/\\/g, '/')) === name);
      return (
        i >= 0 &&
        toks
          .slice(0, i)
          .every((t) =>
            /^(&|sudo|source|\.|-.*|Bypass|(.*[\\/])?(bash|sh|zsh|python[\d.]*|py|node|powershell|pwsh|start|Start-Process|msiexec|cmd)(\.exe)?|\/[a-z]+)$/i.test(
              t,
            ),
          )
      );
    });
  });
}
// X=push; git $X：同一個指令裡設定的變數先換成內容再檢查
function expandVars(cmd) {
  let out = cmd;
  const seen = new Set();
  for (const m of [
    ...cmd.matchAll(/(?:^|[;\n&|]\s*|\bexport\s+)\$?([A-Za-z_]\w*)\s*=\s*(?:"([^"$`]*)"|'([^']*)'|([^\s;&|$`"'()]+))/g),
  ].slice(0, 30)) {
    const value = m[2] ?? m[3] ?? m[4];
    if (seen.has(m[1])) continue; // 同一個名字設定好幾次：換了也不準
    seen.add(m[1]);
    if (value.length < 200) out = out.replace(new RegExp(`\\$(\\{${m[1]}\\}|${m[1]}\\b)`, 'g'), () => value);
    if (out.length > 200000) break;
  }
  return out;
}
// 從管線接過來整批刪：Get-ChildItem … | Remove-Item、… | xargs rm。來源是暫存區的不算
const TEMPISH = /(\$env:|%|\$\{?)(TEMP|TMP|TMPDIR)\b|(^|[\s"'])\/tmp\//i;
function pipedDelete(cmd) {
  return String(cmd)
    .split(/\r?\n|;|&&|\|\|/)
    .some((line) => {
      const p = line.split('|').map((x) => x.trim());
      return p.some(
        (x, i) =>
          i > 0 &&
          (/^(Remove-Item|ri|rm|del|erase|rd|rmdir)(\s|$)/i.test(x) ||
            /^xargs\s[^|]*\brm(\s|$)/i.test(x) ||
            /^(%|ForEach-Object|foreach)\s*\{[^}]*\b(Remove-Item|ri|rm|del)\b/i.test(x)) &&
          !TEMPISH.test(p.slice(0, i).join('|')),
      );
    });
}
const splitCmd = (cmd) => String(cmd).split(/\r?\n|;|&&|\|\||\|/);
const recursiveDelete = (cmd) => splitCmd(cmd).some((s) => segmentDelete(s) === 'tree');
// 同一個指令的各種寫法都要檢查：原樣、去掉偽裝的（"git" push、g^it、git.exe、$(…)、反引號）、包在 bash -c "…"／eval "…" 裡面的
const SHELL_C =
  /(?:^|[\s;&|(])(?:\S*[\\/])?(?:bash|sh|zsh|dash|cmd|powershell|pwsh|wsl)(?:\.exe)?\s[^\n;&|]*?(?:-l?c|\/[ck]|-Command)\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/gi;
const EVAL = /(?:^|[\s;&|(])eval\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/gi;
function variants(cmd, depth = 0) {
  const n = cmd
    .replace(/\$\(|`|<\(/g, ' ; ')
    .replace(/(\w)\^(?=\w)/g, '$1')
    .replace(/(["'])[^"'\n]*?([\w-]+)\.exe\1/gi, '$2')
    .replace(/(["'])([\w.\/\\:~-]*)\1/g, '$2')
    .replace(/\b([\w-]+)\.exe\b/gi, '$1');
  const out = n === cmd ? [cmd] : [cmd, n];
  if (depth < 3)
    for (const re of [SHELL_C, EVAL])
      for (const m of cmd.matchAll(re)) out.push(...variants((m[1] ?? m[2] ?? '').replace(/\\(["\\$`])/g, '$1'), depth + 1));
  return out;
}
// 回傳風險說明；沒有風險回傳空字串
const CFG_FILE = /[\\/]\.data(-[\w]+)?[\\/]+config\.json$/i;
// 改了以後會自動執行、放密碼，或放寬 Claude 權限的檔案
const KEY_FILE =
  /[\\/]\.git[\\/](hooks[\\/]|config$)|[\\/]\.ssh[\\/]|[\\/]\.claude[\\/](settings(\.local)?\.json|\.credentials\.json)$|[\\/]\.(bashrc|bash_profile|zshrc|profile|gitconfig|npmrc)$|[\\/](Microsoft\.PowerShell_|Microsoft\.VSCode_)?profile\.ps1$|[\\/]Start Menu[\\/]Programs[\\/]Startup[\\/]|[\\/]drivers[\\/]etc[\\/]hosts$/i;
function fileRisk(f, cwd) {
  return CFG_FILE.test(f) ? '改 Claude Chat 的設定檔' : KEY_FILE.test(f) ? '改會自動執行或放密碼的設定檔' : scope.fileRisk(f, cwd);
}

// 包在腳本裡的也要看：bash x.sh、.\x.ps1、x.cmd、npm run x（讀檔案內容、package.json 的 scripts）
const MAX_SCRIPT = 512 * 1024;
const unquote = (t) => t.replace(/^["']|["']$/g, '');
const winPath = (p) => (process.platform === 'win32' ? p.replace(/^\/([a-z])(?=\/|$)/i, '$1:') : p); // Git Bash 的 /d/x 是 D:/x
const readText = (f) => {
  try {
    const st = fs.statSync(f);
    return st.isFile() && st.size <= MAX_SCRIPT ? fs.readFileSync(f, 'utf8') : '';
  } catch {
    return '';
  }
};
const noComments = (s) => s.replace(/^\s*(#|::|rem\s).*$/gim, '');
function npmScripts(toks, dir) {
  const i = toks.findIndex((t) => /^(npm|pnpm|yarn|bun)(\.cmd)?$/i.test(t));
  if (i < 0) return [];
  const rest = toks.slice(i + 1).filter((t) => !t.startsWith('-')),
    name = /^(run|run-script)$/.test(rest[0]) ? rest[1] : rest[0];
  if (!name) return [];
  const pre = toks.findIndex((t) => /^(--prefix|-C|--cwd|--dir)$/.test(t)),
    at2 = pre > 0 && toks[pre + 1] ? path.resolve(dir, winPath(toks[pre + 1])) : dir;
  let scripts = {};
  try {
    scripts = JSON.parse(readText(path.join(at2, 'package.json'))).scripts || {};
  } catch {
    /* 沒有 package.json */
  }
  return ['pre' + name, name, 'post' + name]
    .filter((k) => typeof scripts[k] === 'string')
    .map((k) => ({ name: 'npm run ' + k, text: scripts[k], dir: at2 }));
}
function scriptsIn(cmd, cwd) {
  const out = [];
  let dir = cwd;
  for (const seg of cmd.split(/\r?\n|;|&&|\|\||\||&(?!\d)/)) {
    const toks = (seg.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((t) => unquote(t.replace(/^[({]+/, '')));
    if (!toks.length) continue;
    if (/^(cd|pushd|Set-Location|sl)$/i.test(toks[0])) {
      const to = toks.slice(1).find((t) => !/^(-|\/d$)/i.test(t));
      if (to && dir.length < 1000) dir = path.resolve(dir, winPath(to));
      continue;
    }
    out.push(...npmScripts(toks, dir));
    const shell = toks.findIndex((t) => /^(.*[\\/])?(bash|sh|zsh|dash|source|\.|call|powershell|pwsh|cmd|start|sudo)(\.exe)?$/i.test(t)); // 直接執行，或交給 shell 執行
    const f =
      shell === 0
        ? toks.slice(1).find((t) => /\.(sh|bash|ps1|bat|cmd)$/i.test(t)) ||
          (/^(.*[\\/])?(bash|sh|zsh|dash|source|\.)(\.exe)?$/i.test(toks[0]) && toks.slice(1).find((t) => !t.startsWith('-')))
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
function scriptRisk(cmd, cwd, depth) {
  if (!cwd || depth > 3) return '';
  for (const s of scriptsIn(cmd, cwd)) {
    const why = commandRisk(s.text, s.run || s.dir, depth + 1);
    if (why) return /寫在 .* 裡）$/.test(why) ? why : `${why}（寫在 ${s.name} 裡）`;
  }
  return '';
}
// cwd 有給：連同指令會執行的腳本一起檢查。檢查出錯時當作有風險，不放行
function riskOf(tool, input, cwd = '') {
  try {
    if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool))
      return fileRisk(String((input && (input.file_path || input.notebook_path)) || ''), cwd);
    return input && typeof input.command === 'string' ? commandRisk(input.command, cwd, 0) : ''; // Bash、PowerShell、Monitor，和以後會執行指令的工具
  } catch (err) {
    console.error('風險檢查出錯：', err);
    return '風險檢查出錯，沒辦法確認安不安全';
  }
}
function commandRisk(cmd, cwd, depth) {
  const full = expandVars(cmd);
  const last = variants(full);
  const vs = full === cmd ? last : [...variants(cmd), ...last];
  for (const v of vs) for (const [re, why] of RULES) if (re.test(v)) return why;
  if (ownApi(cmd)) return '呼叫 Claude Chat 自己的介面（等於替使用者按按鈕）';
  if (vs.some(recursiveDelete) || vs.some(inlineDelete)) return '遞迴刪除資料夾（不會進資源回收筒）';
  if (vs.some(runsDownload)) return '直接執行從網路抓下來的程式';
  if (vs.some(pipedDelete) || last.some(manyDelete)) return '批次刪除檔案（不會進資源回收筒）';
  for (const v of new Set(vs)) {
    const why = scope.commandRisk(v, cwd);
    if (why) return why;
  }
  return scriptRisk(cmd, cwd, depth);
}

module.exports = { riskOf };
