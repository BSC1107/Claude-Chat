'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const scope = require('./scope');
const { codeRisk: checkCode } = require('./code-risk');
const { scriptsIn, dropsFolder, OFFLINE } = require('./script-files');
const { isDir } = require('./folders');
// 高風險操作：不只靠提示詞，由程式實際攔下
// Claude 用指令做這些事時，一律先問使用者（PreToolUse hook 回傳 ask），授權開到「自動」也一樣。
// git 和子指令之間可以夾全域選項：git -C 資料夾 push、git -c k=v push、git --no-pager push
const G = String.raw`\bgit(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--?[\w-]+(?:=\S+)?))*\s+`;
const g = (rest, flags = 'i') => new RegExp(G + rest, flags);
// 指令開頭的位置（前面可以有 sudo、npx、& 這類，和程式的路徑），免得把別的指令裡提到的字也算進去。
// 先找一次所有開頭，規則只在那些位置比對：指令再長、再多重複也不會卡住
// 也認得 變數=值、env、timeout 60、then／do、docker exec 容器 這些常見的寫法
const VALUE = String.raw`(?:"[^"\n]*"|'[^'\n]*'|\$\([^()\n]*\)|(?!\$\()[^\s;&|"'])+`;
const opts = (names) => String.raw`(?:(?:-(?:${names})\s+${VALUE}|(?!-(?:${names})\s)-${VALUE})\s+)*`; // names：後面還要接一個值的選項
const BOX = opts(
  '[euwvpfhlnc]|-(?:env|env-file|user|workdir|volume|publish|name|network|file|index|profile|project-name|entrypoint|platform|mount|namespace|container|context)',
);
const PREFIX = new RegExp(
  [
    String.raw`[A-Za-z_]\w*=(?:${VALUE})?\s+`,
    String.raw`(?:env|cross-env|cross-env-shell|dotenv)\s+${opts('[uCecvp]')}`,
    String.raw`timeout\s+${opts('[ks]|-(?:signal|kill-after)')}[\d.]+[smhd]?\s+`,
    String.raw`(?:if|then|do|else|elif|while|until|!)\s+`,
    String.raw`cmd(?:\.exe)?\s+(?:\/\w\s+)+`,
    String.raw`(?:docker|podman)[\s-]+${BOX}(?:compose\s+${BOX})?(?:exec|run)\s+${BOX}${VALUE}\s+`,
    String.raw`kubectl\s+${BOX}exec\s+${BOX}${VALUE}\s+${BOX}`,
    String.raw`(?:sudo|npx|bunx|bun\s+x|(?:npm|pnpm|yarn)\s+(?:exec|dlx)|pnpm|yarn|(?:uv|poetry|pipenv)\s+run|xargs|command|exec|time|nice|winpty|nohup|start|php|bundle\s+exec|&)\s+${opts('[pnIP]|-package')}`,
  ].join('|'),
  'iy',
);
const PROGRAM_DIR = /[^\s;&|"']{0,1000}[\\/]/y;
let lastText = null;
let lastStarts = [];
function startsOf(text) {
  if (text === lastText) return lastStarts;
  const found = new Set();
  for (const m of text.matchAll(/(?:^|[\n;&|({])[ \t]*(?=[^\s;|({])/g)) {
    let pos = m.index + m[0].length;
    if (found.has(pos)) continue;
    found.add(pos);
    for (;;) {
      PREFIX.lastIndex = PROGRAM_DIR.lastIndex = pos;
      const next = PREFIX.test(text) ? PREFIX.lastIndex : PROGRAM_DIR.test(text) ? PROGRAM_DIR.lastIndex : pos;
      if (found.has(next)) break;
      found.add((pos = next));
    }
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
    /\b(base64\s+(-d|-D|--decode)|xxd\s+-r|openssl\s+(enc|base64)\s[^\n;&|]*-d)\b[^\n;]{0,400}\|\s*(?:(?:sudo|env|-u\s+\S+|-\S+|\w+=\S*|[^\s;&|"']{0,300}\/env)\s+){0,6}(?:[^\s;&|"']{0,300}[\\/])?((ba|z|da)?sh|python[\d.]*|node|perl|ruby)\b/i,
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
      String.raw`(crontab\s+(?!-l\b)\S|schtasks(\.exe)?\b[^\n;&|]*\s\/(create|change|delete)\b|(Register|Set|Unregister)-ScheduledTask\b|New-Service\b|sc(\.exe)?\s+(create|config|delete)\b|(reg(\.exe)?\s+add|(Set|New)-ItemProperty)\b[^\n;&|]*\\Run(Once)?\b)`,
    ),
    '設定會自動執行的程式',
  ],
  [
    /(>>?|\b(tee|Set-Content|Add-Content|Out-File)\b[^\n;&|]{0,300}?)\s{0,20}["']?[^\s"';&|]{0,300}(\.(bashrc|bash_profile|zshrc|profile)\b|\.git[\\/]hooks[\\/]|\.ssh[\\/]|\.claude[\\/]settings(\.local)?\.json|(^|[\s"'])\$PROFILE\b)/i,
    '改會自動執行或放密碼的設定檔',
  ],
  // 複製、搬過去，或直接在裡面改（目標在最後面）；從那裡複製出來備份的不算
  [
    at(
      String.raw`(cp|copy|copy-item|cpi|mv|move|move-item|mi|ln|install|sed\s+(?:-\S+\s+)*-i)\b[^\n;&|]*\s["']?[^\s"';&|]*(\.(bashrc|bash_profile|zshrc|profile)|\.git[\\/]hooks[\\/][^\s"';&|]*|\.ssh[\\/][^\s"';&|]*|\.claude[\\/]settings(\.local)?\.json)["']?\s*(?=$|[\n;&|)])`,
    ),
    '改會自動執行或放密碼的設定檔',
  ],
  [g(String.raw`config\b[^\n;&|]*\score\.(hooksPath|sshCommand|fsmonitor)[\s=]+[^\s;&|]`), '改會自動執行或放密碼的設定檔'],
  [
    inOrder(
      NET,
      /(@|-InFile\s+|--post-file[= ]|\s-T\s*|--upload-file[= ])["']?[^\s"';&|]{0,400}(\.env\b|id_(rsa|ed25519)\b|credentials|\.pem\b|\.pfx\b|\.ssh[\\/])/i,
    ),
    '把放密碼的檔案傳到網路上',
  ],
  [
    /\b(cat|type|gc|Get-Content)\s[^\n;|]*(\.env\b|id_(rsa|ed25519)\b|credentials|\.pem\b|\.pfx\b|\.ssh[\\/])[^\n;|]*\|[^\n;]{0,200}\b(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|nc)\b/i,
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
  [at(String.raw`gh\s+repo\s+create\b[^\n;&|]*\s--(push|public)\b`), '把程式碼放上 GitHub'],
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
  [
    at(String.raw`(psql|mysql|mariadb|sqlite3|sqlcmd)\b[^\n]*\b(TRUNCATE\s|DROP\s+SCHEMA\b)|(npx\s+)?supabase\s+db\s+(reset|push)\b`),
    '清空資料庫',
  ],
  [at(String.raw`(psql|mysql|mariadb|sqlite3|sqlcmd)\b[^\n]*\bDELETE\s+FROM\s+[\w."\x60\[\]]+\s*(;|"|'|$)`), '刪除整張資料表的內容'],
  [
    at(
      String.raw`((python[\d.]*|py)\s+(-\S+\s+)*)?([^\s;&|]*[\\/])?manage\.py\s+(flush|reset_db)\b|(mongosh|mongo)\b[^\n]*\b(dropDatabase\s*\(|\.drop\s*\(|deleteMany\s*\(\s*\{\s*\})|sequelize(-cli)?\s+db:(drop|migrate:undo:all)\b|dotnet[\s-]+ef\s+database\s+drop\b|heroku\s+pg:reset\b|prisma\s+db\s+push\b[^\n;&|]*\s--accept-data-loss\b|typeorm\b[^\n;&|]*\sschema:drop\b|mysqladmin\b[^\n;&|]*\sdrop\s|mix\s+ecto\.(drop|reset)\b|alembic\s+downgrade\s+base\b|flyway\b[^\n;&|]*\sclean\b`,
    ),
    '清空資料庫',
  ],
  [g('subtree\\s+push\\b'), '推送到遠端（push）'],
  [
    at(
      String.raw`gh-pages\s+(?!--?(version|help|V|h)\b)\S|(changeset|lerna|poetry|uv|pdm|hatch|flit|vsce|ovsx|jsr|deno)\s+publish\b(?![^\n;&|#]*\s--dry-run\b)|semantic-release\b(?![^\n;&|#]*\s(--dry-run|-d)\b)|vercel\s*(?=$|[\n;&|)]|deploy\b|--(?!version|help)\w|-[^-vh\s])|flyctl\s+deploy\b|kamal\s+(deploy|setup)\b|docker[\s-]compose\s+([^\n;&|]*\s)?push\b|docker\s+(buildx\s+)?build\b[^\n;&|]*\s--push\b`,
    ),
    '部署或發佈',
  ],
  // 寫在後面幾行，或從管線接過去
  [
    at(
      String.raw`(psql|mysql|mariadb|sqlite3|sqlcmd)\b[^\n]*<<[\s\S]{0,4000}?\b(TRUNCATE\s|DROP\s+SCHEMA\b|DELETE\s+FROM\s+[\w."\x60\[\]]+\s*(;|\n|$))`,
    ),
    '清空資料庫',
  ],
  [
    /\b(?:DELETE\s+FROM\s+[\w."`]{1,200}|(?:TRUNCATE|DROP\s+SCHEMA)\s[^\n|]{0,200}?|FLUSH(?:ALL|DB))\s{0,9};?\s{0,9}["']?\s{0,9}\|[^\n]{0,200}\b(?:psql|mysql|mariadb|sqlite3|sqlcmd|redis-cli)\b/i,
    '清空資料庫',
  ],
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
    /\b(Get-Process|gps)(?![^\n;|#]{0,300}\s-Id\b)\s+[^\s;|][^\n;|]{0,300}\|[^\n;]{0,200}\b(Stop-Process|spps|kill)\b/i,
    '關掉所有同名的程式（可能連 Claude Chat 一起關掉）',
  ],
  [
    /(?:^|[\s;&|(])(?:(?:ba|z|da)?sh|eval|source|\.|python[\d.]*|node)\s+(?:-\S{1,20}\s+){0,4}["']?(?:\$\(|<\(|`)\s*(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b/i,
    '直接執行從網路抓下來的程式',
  ],
  [
    inOrder(
      NET,
      /\|\s*(?:(?:sudo|env|-u\s+\S+|-\S+|\w+=\S*|[^\s;&|"']{0,300}\/env)\s+){0,6}(?:[^\s;&|"']{0,300}[\\/])?((ba|z|da)?sh|iex|Invoke-Expression|(?:powershell|pwsh)(?:\.exe)?(?=(?:\s+-(?:nop\w*|nol\w*|noni\w*|noe\w*|sta|mta|(?:ex\w*|ep|w\w*|v\w*|in\w*|o\w*)\s+[^\s;&|]+)){0,8}\s*(?:$|[\n;&|)])|[^\n;&|]{0,200}\s-\s*(?:$|[\n;&|)]))|(python[\d.]*|node|perl|ruby)(?=\s*(-(?=\s|$|[;&|)])|$|[;&|)])))(?=\s|$|[;&|)])/i,
    ),
    '直接執行從網路抓下來的程式',
  ],
  [
    inOrder(String.raw`\b(iex|Invoke-Expression)\b`, /\b(iwr|irm|curl|wget|Invoke-WebRequest|Invoke-RestMethod|DownloadString)\b/i),
    '直接執行從網路抓下來的程式',
  ],
  [at(String.raw`(powershell|pwsh)(\.exe)?\s[^\n;&|]*-e(nc(odedcommand)?|c)?\s+[A-Za-z0-9+\/=]{4,}`), '執行看不出內容的編碼指令'],
  [g(String.raw`push\b(?!\s+-n\s|[^\n;&|#"'\x60$]*\s--dry-run(?=\s|$|[;&|)]))`), '推送到遠端（push）'], // 只是試跑（--dry-run）不算
  [g(String.raw`(merge|rebase)(?![\w-])[^\n;&|]*\b(main|master|production|prod)\b`), '合併或改寫主線分支'], // merge-base 只是查詢，不算
  [/\bgit\s+(checkout|switch)\s+(main|master)\b[\s\S]*\bgit\s+(merge|rebase|cherry-pick)(?![\w-])/i, '合併進主線分支'],
  [g(String.raw`tag\s+(?!-l\b|--list\b)[^\s-]`), '打版本標籤'],
  [g(String.raw`tag\s+(-d|--delete)\b`), '刪除版本標籤'],
  [at(String.raw`gh\s+(secret|issue|variable|label|run|gist)\s+delete\b`), '改 GitHub 上的資料'],
  [
    at(
      String.raw`(npm\s+(unpublish|deprecate)|terraform\s+-chdir=\S+\s+(apply|destroy)|kubectl\s+(-\S+\s+\S+\s+)*scale\b[^\n;&|]*\s--replicas=0|heroku\s+apps:destroy)\b`,
    ),
    '部署或發佈',
  ],
  [at(String.raw`aws\s+\S+\s+(terminate|delete)-\S+`), '刪除雲端上的資料'],
  [
    at(String.raw`(php\s+)?artisan\s+migrate:refresh\b|Invoke-Sqlcmd\b[^\n]*\b(TRUNCATE\s|DROP\s|DELETE\s+FROM\s+[\w.\[\]]+\s*(;|"|'|$))`),
    '清空資料庫',
  ],
  [g(String.raw`branch\s+(-[a-z]*D|-d|--delete)\b`, ''), '刪除分支'],
  [g(String.raw`reset\b[^\n;&|]*\s--(hard|merge|keep)\b`), '丟掉還沒提交的改動'], // 選項寫在後面也算：git reset HEAD~3 --hard
  [g(String.raw`clean\b(?![^\n;&|#]*\s(-[a-z]*n[a-z]*|--dry-run)\b)[^\n;&|]*\s(-[a-z]*f|--force)`), '丟掉還沒提交的改動'], // git clean -d -f；只是預覽（-n）不算
  [g(String.raw`checkout\b[^\n;&|]*\s(-f|--force|\.\/?|:\/)(?=\s|$|[;&|)])`), '丟掉還沒提交的改動'], // git checkout .、git checkout -- .、git checkout -f
  [
    g(
      String.raw`restore\b(?:(?=[^\n;&|#]*\s(?:--worktree|-W)\b)|(?![^\n;&|#]*\s(?:--staged|-S)\b))[^\n;&|]*\s(\.\/?|:\/)(?=\s|$|[;&|)])`,
      '',
    ),
    '丟掉還沒提交的改動',
  ], // 只取消暫存（--staged）不算
  [/\bgit\s+filter-(branch|repo)\b/i, '改寫已提交的歷史'],
  [g(String.raw`commit\b[^\n;&|]*\s--amend\b`), '改寫已提交的歷史'],
  [g(String.raw`rebase\b(?![^\n;&|#]*\s--(abort|continue|skip|quit|show-current-patch|edit-todo)\b)`), '改寫已提交的歷史'],
  [
    /(^|[\s;&|(])find\s(?!\s*(?!\S*\.\.)[\w.][\w.\/-]*\s+(?:-type\s+f\s+)?-name\s+["']?\*\.(pyc|pyo|tmp|tsbuildinfo)["']?\s+(-type\s+f\s+)?-delete\s*($|[\n;&|)]))[^\n;&|]*\s(-delete\b|-exec(dir)?\s+\S*\brm\b)/i,
    '批次刪除檔案（不會進資源回收筒）',
  ],
  [
    /\b(npm|pnpm|yarn)\s+(--?[\w-]+(=\S+)?\s+([\w.@/-]+\s+)?){0,4}publish\b(?![^\n;&|#]*\s--dry-run\b)|\bkubectl\s+(--?[\w-]+(=\S+)?\s+([\w.:/-]+\s+)?){0,4}(apply|delete|rollout)\b|\b(fly|vercel|netlify|firebase)\s+deploy\b|\bterraform\s+(apply|destroy)\b|\bhelm\s+(install|upgrade|uninstall)\b/i,
    '部署或發佈',
  ],
  [
    /\bgh\s+(pr\s+merge|release\s+(create|upload|delete|edit)|repo\s+(delete|archive|edit))\b|\bdocker\s+(image\s+)?push\b|\b(cargo|dotnet\s+nuget|gem)\s+(publish|push)\b|\btwine\s+upload\b/i,
    '部署或發佈',
  ],
  [/(^|[\s;&|(])(ssh|scp|rsync)\s+[^\n]*@/i, '連到遠端主機操作'],
  [at(String.raw`(ssh(?!\s+-V\b)|scp|sftp)\s+[^\s|&;]|rsync\s[^\n;&|]*\s[\w.-]{2,}:`), '連到遠端主機操作'],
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
  /^(\.[\\/])?(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$|^(\.[\\/])?(node_modules|dist|build|out|\.cache|\.next|coverage|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.venv|venv|target|\.turbo|\.nuxt|\.output|\.svelte-kit|\.parcel-cache|\.vite|\.nyc_output|test-results|playwright-report|tmp|temp|\.tmp[\w.-]*)([\\/][^\s]*)?$|^(?![\\/~$%]|[a-z]:)[^\s]*[\\/](node_modules|__pycache__|dist|\.next|\.turbo|\.cache|\.venv|\.pytest_cache)[\\/]?$|^([a-z]:|\/[a-z])[\\/]Users[\\/][^\\/]+[\\/]AppData[\\/]Local[\\/]Temp[\\/][^\s\\/*?]+|^(\$\{?(TEMP|TMP|TMPDIR)\}?|\$env:(TEMP|TMP)|%(TEMP|TMP)%|\/tmp)[\\/](?![*?.\\/]+$)[^\s]+$/i;
const isRedirect = (t) => /^\d?>/.test(t) || /^\d?>&\d$/.test(t);
// 每一段指令（; && || | 換行分開）都檢查；Unix rm、PowerShell Remove-Item／ri／rm／del、cmd rd／rmdir／del /s 都算
const DEL_CMD = /^(rm|remove-item|ri|rmdir|rd|del|erase)$/i;
const RIMRAF = /^rimraf$/i; // 本來就是遞迴刪除，不用加 -r
const isRec = (t) =>
  /^-[fivRrdI]*[rR][fivRrdI]*$/.test(t) ||
  /^-r(e(c(u(r(s(e)?)?)?)?)?)?(:\$?true)?$/i.test(t) ||
  /^--recursive$/i.test(t) ||
  /^\/s$/i.test(t);
const PARAM_WITH_VALUE = /^-(ErrorAction|EA|WarningAction|WA|Include|Exclude|Filter|ErrorVariable|EV)$/i;
function segmentDelete(seg) {
  const toks = seg.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  const lastRec = toks.findLastIndex(isRec);
  const first = toks.findIndex((t) => !/^(do|then|else|if|!|sudo|env|time|nohup|command|cmd|\/[a-z]|\w+=.*|[({&]+)$/i.test(t)); // 真的在執行的指令在這裡，不是內嵌程式碼裡剛好有 del 這個字
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i].replace(/^[(&]+/, '').replace(/^.*[\\/]/, ''); // /bin/rm、\rm 也是 rm
    const rim = RIMRAF.test(w);
    if (!(DEL_CMD.test(w) || rim) || (i > 0 && /^git$/i.test(toks[i - 1]))) continue; // git rm 可從版本紀錄救回，不算
    const rec = rim || lastRec > i;
    if (!rec && i !== first) continue;
    const rest = toks.slice(i + 1);
    const targets = [];
    for (let j = 0; j < rest.length; j++) {
      const t = rest[j];
      if (PARAM_WITH_VALUE.test(t)) {
        j++;
        continue;
      }
      if (/^--?[\w-]+$/.test(t) || /^\/[a-z]$/i.test(t) || isRedirect(t)) continue;
      targets.push(
        ...t
          .replace(/["']/g, '')
          .replace(/[)}]+$/, '')
          .split(',')
          .filter(Boolean),
      );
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
  /^(\.[\\/])?(node_modules|dist|build|out|\.cache|\.next|coverage|__pycache__|tmp|temp)[\\/]|^(\$\{?(TEMP|TMP|TMPDIR)\}?|\$env:(TEMP|TMP)|%(TEMP|TMP)%|\/tmp)[\\/](?![*?.\\/]+$)|[\\/]AppData[\\/]Local[\\/]Temp[\\/](?![*?.\\/]+$)|\.(log|tmp|temp|bak|old|pyc|map|tsbuildinfo)$/i;
// 迴圈裡一個一個刪：for f in *; do rm $f; done
function loopDelete(cmd) {
  if (TEMPISH.test(cmd)) return false;
  let depth = 0; // 在幾層 do … done 裡面
  for (const seg of splitCmd(cmd)) {
    const s = seg.trim();
    if (/^do\b/.test(s)) depth++;
    if (depth && /^(do\s+)?(rm|unlink)\s+(-\S+\s+)*["']?\$/.test(s)) return true;
    if (/^done\b/.test(s)) depth--;
  }
  return false;
}
// PowerShell 的迴圈：foreach (…) { … }、… | ForEach-Object { … }，大括號裡可以有好幾行。來源是暫存區的不算
const PS_LOOP =
  /\bforeach\s*\(([^\n)]{0,300}\)?[^\n){]{0,100})\)?\s*\{|([^\n|]{0,300})\|\s*(?:ForEach-Object|foreach|%)\s*(?:-\w+\s*)?\{/gi;
function psLoopDelete(cmd) {
  if (!/\bforeach|%\s*\{/i.test(cmd)) return false;
  for (const m of cmd.matchAll(PS_LOOP)) {
    if (TEMPISH.test(m[1] || m[2] || '')) continue;
    let depth = 1;
    let i = m.index + m[0].length;
    const from = i;
    for (; i < cmd.length && i < from + 4000 && depth; i++) depth += cmd[i] === '{' ? 1 : cmd[i] === '}' ? -1 : 0;
    if (/(^|[\n;{|(])\s*(Remove-Item|ri|rm|del|erase)\s|(?:\.|::)Delete\s*\(/i.test(cmd.slice(from, i))) return true;
  }
  return false;
}
const manyDelete = (cmd) => splitCmd(cmd).some((s) => (tick(), segmentDelete(s) === 'many')) || loopDelete(cmd) || psLoopDelete(cmd);
// 內嵌的程式碼裡遞迴刪除：python -c "shutil.rmtree(…)"、node -e "fs.rmSync(…, { recursive: true })"
const INLINE =
  /\b(?:python[\d.]*|py|node|deno|bun|perl|ruby)(?:\.exe)?\s+(?:[\w.=:\/-]+\s+){0,6}?(?:-[A-Za-z]{0,2}[cep]|--eval|--print|eval)(?:\s+|=)(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/gi;
const inlineDelete = (cmd) =>
  [...cmd.matchAll(INLINE)].some((m) => {
    if (!/^(perl|ruby)/i.test(m[0])) return false; // Python、Node 的由 lib/code-risk.js 看
    return /\b(rmtree|rm_rf|rm_r|remove_dir|remove_entry_secure)\b/.test(m[1] ?? m[2]);
  });
// 先抓下來、再執行：curl -o x.sh … && bash x.sh
const NET_RE = new RegExp(NET, 'i');
const SAVE_AS = /(?:\s-[a-z]*o\s+|\s--output[= ]|\s--output-document[= ]|\s-OutFile\s+|>\s*)["']?([^\s"']+)/i;
const URL_NAME = /https?:\/\/[^\s"'?#]*\/([^\s"'?#/]+)/i;
// 存成什麼檔名：有寫就用寫的；curl -O、wget 沒寫的用網址最後一段
function savedAs(part) {
  const url = (URL_NAME.exec(part) || [])[1];
  const m = SAVE_AS.exec(part);
  const own = /^wget\b/i.test(part) ? !m : /\s(-[a-z]*O[a-z]*|--remote-name)(\s|$)/.test(part);
  return [m && m[1] !== '-' && m[1], own && url].filter(Boolean);
}
function runsDownload(cmd) {
  const got = []; // 存成什麼檔、那一段之後的內容從哪裡開始
  for (const part of cmd.matchAll(/[^\n;&|]+/g)) {
    const first = part[0].search(NET_RE);
    if (first >= 0) for (const name of savedAs(part[0].slice(first))) got.push([name, part.index + part[0].length]);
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
    ...cmd.matchAll(
      /(?:^|[;\n&|]\s*|\bexport\s+)\$?([A-Za-z_]\w*)\s*=\s*(?:"((?:\$(?:HOME|\{HOME\}|env:\w+))?[^"$`]*)"|'([^']*)'|((?:\$(?:HOME|\{HOME\}|env:\w+))?[^\s;&|$`"'()]+))/gi,
    ),
  ].slice(0, 30)) {
    const value = m[2] ?? m[3] ?? m[4];
    if (seen.has(m[1])) continue; // 同一個名字設定好幾次：換了也不準
    seen.add(m[1]);
    if (value.length < 200) out = out.replace(new RegExp(`\\$(\\{${m[1]}\\}|${m[1]}\\b)`, 'g'), () => value);
    if (out.length > 200000) break;
  }
  return out;
}
// PowerShell 取得桌面、文件位置的寫法，換成一般的路徑
const homePaths = (cmd) =>
  cmd
    .replace(
      /(\(\s*)?\[(?:System\.)?Environment\]::GetFolderPath\(\s*["']?(?:\[[\w.]+\]::)?(Desktop|DesktopDirectory|MyDocuments|Personal|UserProfile)["']?\s*\)(\s*\))?/gi,
      (m, a, k) => '$HOME' + (/^desk/i.test(k) ? '\\Desktop' : /^user/i.test(k) ? '' : '\\Documents'),
    )
    .replace(
      /\(?\bJoin-Path\s+(?:-Path\s+)?["']?(\$HOME|\$env:USERPROFILE)((?:\\[\w\\.-]*)?)["']?\s+(?:-ChildPath\s+)?["']?([\w\\/.-]+)["']?\)?/gi,
      (m, a, b, c) => '"' + a + b + '\\' + c + '"',
    );
// [IO.File]::Delete("…")、WriteAllText("…") 換成一般指令的樣子，才看得出動到哪裡
const fileCalls = (cmd) =>
  cmd.replace(/\[(?:System\.)?IO\.File\]::(Delete|Move|WriteAll\w*|AppendAll\w*)\(\s*/gi, (m, k) =>
    /^(d|m)/i.test(k) ? ' ; Remove-Item ' : ' ; Set-Content ',
  );
// 先找出叫某個名字的程式，再全部關掉。用埠號或指定的編號去關的不算
const LISTS_PROC = /\b(?:Get-Process|gps)\b(?![^\n;|#]{0,300}\s-Id\b)|\bWin32_Process\b/i;
function killsByName(cmd) {
  if (/\bps\s[^\n;]{0,300}\|[^\n;]{0,300}\bxargs\s[^\n;|]{0,60}\bkill\b|\bpgrep\s[^\n;]{0,300}\|[^\n;]{0,100}\bkill\b/i.test(cmd))
    return true;
  if (/\bkill\s[^\n;|]{0,30}(?:\$\(|`)\s*(?:ps|pgrep|pidof)\s/i.test(cmd)) return true;
  if (/\bwmic\s+process\b[^\n;|]{0,300}\b(?:delete|terminate)\b/i.test(cmd)) return true;
  if (!LISTS_PROC.test(cmd) || /\bOwningProcess\b/i.test(cmd)) return false;
  if (/\.Kill\s*\(|\bTerminate\b/i.test(cmd)) return true;
  return [...cmd.matchAll(/\b(?:Stop-Process|spps)\b([^\n;|]{0,200})/gi)].some((m) => !/\s-Id\s+["']?(?:\d|\$PID\b)/i.test(m[1]));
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
const recursiveDelete = (cmd) => splitCmd(cmd).some((s) => (tick(), segmentDelete(s) === 'tree'));
// 同一個指令的各種寫法都要檢查：原樣、去掉偽裝的（"git" push、g^it、git.exe、$(…)、反引號）、包在 bash -c "…"／eval "…" 裡面的
const SHELL_C =
  /(?:^|[\s;&|(])(?:[^\s;&|(]*[\\/])?(?:bash|sh|zsh|dash|cmd|powershell|pwsh|wsl)(?:\.exe)?\s[^\n;&|]*?(?:-l?c|\/[ck]|-Command)\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/gi;
const EVAL = /(?:^|[\s;&|(])eval\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/gi;
// plain：不拿掉引號，看程式碼時用，'dist' 才不會被看成變數
function variants(cmd, depth = 0, plain = false) {
  const n = cmd
    .replace(/(^|\s)\/\/(?=[a-z]{1,10}(?=[\s:]|$))/gi, '$1/') // Git Bash 要寫成 taskkill //F
    .replace(/\$\(|`|<\(/g, ' ; ')
    .replace(/(\w)\^(?=\w)/g, '$1')
    .replace(/(["'])[^"'\n]*?([\w-]+)\.exe\1/gi, '$2')
    .replace(/(["'])([\w.\/\\:~-]*)\1/g, '$2')
    .replace(/\b([\w-]+)\.exe\b/gi, '$1')
    .replace(/(\s(?:@[\w.-]+\/)?[a-z][\w.-]{0,80})@(?:latest|next|canary|beta|[\^~]?\d[\w.-]*)(?=\s)/gi, '$1'); // npx wrangler@latest deploy
  const out = plain || n === cmd ? [cmd] : [cmd, n];
  if (depth < 3)
    for (const re of [SHELL_C, EVAL])
      for (const m of cmd.matchAll(re)) out.push(...variants((m[1] ?? m[2] ?? '').replace(/\\(["\\$`])/g, '$1'), depth + 1, plain));
  return out;
}
// 分成好幾行寫的接回一行：行尾的 \（bash）、`（PowerShell）、|
const joinLines = (cmd) => cmd.replace(/[ \t]*[\\`]\r?\n[ \t]*/g, ' ').replace(/\|[ \t]*\r?\n\s*/g, '| ');
// 回傳風險說明；沒有風險回傳空字串
const CFG_FILE = /[\\/]\.data(-[\w]+)?[\\/]+config\.json$/i;
// 改了以後會自動執行、放密碼，或放寬 Claude 權限的檔案
const KEY_FILE =
  /[\\/]\.git[\\/](hooks[\\/]|config$)|[\\/]\.ssh[\\/]|[\\/]\.claude[\\/](settings(\.local)?\.json|\.credentials\.json)$|[\\/]\.(bashrc|bash_profile|zshrc|profile|gitconfig|npmrc)$|[\\/](Microsoft\.PowerShell_|Microsoft\.VSCode_)?profile\.ps1$|[\\/]Start Menu[\\/]Programs[\\/]Startup[\\/]|[\\/]drivers[\\/]etc[\\/]hosts$/i;
function fileRisk(f, cwd) {
  return CFG_FILE.test(f) ? '改 Claude Chat 的設定檔' : KEY_FILE.test(f) ? '改會自動執行或放密碼的設定檔' : scope.fileRisk(f, cwd);
}

// 提交訊息、搜尋的字裡提到 git push、DROP TABLE 不是真的要做：先拿掉再檢查。
// 只處理看得很清楚的寫法，其他一律照原樣檢查，寧可多問。拿掉太多就等於放行，改這裡要特別小心
const COMMIT_DOC = /^([^\n"'`#]*\bgit\s+commit\b[^\n"'`#]*"\$\(cat <<\s*'(\w+)'\r?\n)(?!\2\r?\n)[\s\S]*?\n(\2\r?\n)/;
const COMMIT_F =
  /^([^\n"'`#]*\bgit\s+commit\b[^\n"'`#]*\s(?:-F|--file)[ =]?\s*-\s*<<\s*'(\w+)'[^\n"'`#]*\r?\n)(?!\2(?:\r?\n|$))[\s\S]*?\n(\2(?:\r?\n|$))/;
const COMMIT_HERE = /^([^\n"'`#]*\bgit\s+commit\b[^\n"'`#]*@')\r?\n[^']*\n('@)/;
const SEARCH = /^(grep|egrep|fgrep|rg|findstr|Select-String|sls)(\.exe)?$/i;
const PIPE_ON = /\|\s*(?!(?:head|tail|wc|grep|rg|sort|uniq|cut|less|more|Select-Object|select)\b)\S/i; // 搜尋結果再交給別的程式：不算看得清楚
const TRICKY = /\\["']|`|\$[({'"]|<<|[‘’‚‛“”„]/; // 跳脫字元、代換、PowerShell 也當引號的彎引號：引號從哪裡到哪裡會看錯
const NOTE_DOC =
  /^((?:cd\s+[^\s"'`#;&|<>]+\s*&&\s*)?cat\s*>>?\s*[^\s"'`#;&|<>$]+\.(?:md|txt)\s*<<\s*'(\w+)'\r?\n)(?!\2(?:\r?\n|$))[\s\S]*?\n(\2(?:\r?\n|$))/i; // 寫進說明文件的內容
// 後面又用到那個檔案（例如 sh a.txt）就不能拿掉
function dropNote(all, head, end, tail, at, cmd) {
  const file = /([^\s\\/>]+)\s*<<[^\n]*\n$/.exec(head)[1];
  const rest = cmd.slice(at + all.length);
  return rest.includes(file) || /(^|[\s;&|(\\/])((ba|z|da)?sh|source|\.|xargs|python[\d.]*|node)\s/i.test(rest) ? all : head + tail; // bash *.txt 也算
}
const SAY = /^(echo|printf|Write-Host|Write-Output)$/i;
function quiet(cmd) {
  const s = cmd.replace(COMMIT_DOC, '$1$3').replace(COMMIT_F, '$1$3').replace(COMMIT_HERE, '$1\n$2').replace(NOTE_DOC, dropNote);
  if (!/["']/.test(s) || TRICKY.test(s)) return s;
  const bare = s.replace(/"[^"]*"|'[^']*'/g, '""');
  const piped = PIPE_ON.test(bare);
  const says = !piped && !/[>|(]/.test(bare); // 只是顯示在畫面上，沒有存檔也沒有交給別的程式
  let words = []; // 這一段到目前為止的字
  let out = '';
  for (const [t] of s.matchAll(/"[^"]*"|'[^']*'|[\n;&|]+|[^\S\n]+|[^\s"';&|]+|["']/g)) {
    const last = words[words.length - 1] || '';
    if (/^[\n;&|]/.test(t)) words = [];
    else if (/^["']/.test(t)) {
      if (t.length === 1) return s; // 引號沒有成對
      const message = words[0] === 'git' && words.includes('commit') && /^(-[a-z]*m|--message=?)$/.test(last);
      const search =
        SEARCH.test(words[0] || '') || (words[0] === 'git' && words[1] === 'grep' && !words.some((w) => /^(-\w*O|--open)/.test(w)));
      const pattern = search && !piped && !/>$/.test(last) && !words.some((w) => /^--(pre|hostname)/.test(w));
      const said = says && SAY.test(words[0] || '');
      const gh = words[0] === 'gh' && /^(pr|issue)$/.test(words[1]) && /^(--title|--body|-t|-b)=?$/.test(last);
      out += message || pattern || said || gh ? '""' : t;
      words.push(t);
      continue;
    } else if (t.trim()) {
      if (t.includes('#')) return s; // 註解裡的撇號不是引號
      words.push(t);
    }
    out += t;
  }
  return out;
}

// 腳本太大、太複雜時不能讓整個程式停住：看不完就先問
const MAX_MS = 1500;
let deadline = 0;
const TOO_LONG = '腳本太大看不完，沒辦法確認安不安全';
const tick = () => {
  if (Date.now() > deadline) throw new Error(TOO_LONG);
};
const codeRisk = (text, depth) => checkCode(text, { command: (cmd) => commandRisk(cmd, '', depth + 1), ownApi: OWN_API, tick });
const inlineRisk = (cmd, depth) => {
  for (const m of cmd.matchAll(INLINE)) {
    const why = codeRisk(m[2] ?? m[1].replace(/\\(["\\$`])/g, '$1'), depth);
    if (why) return why;
  }
  // python - <<EOF，或同一個指令裡先寫出檔案再執行：這時檔案還不在，看指令裡的內容
  return cmd.includes('<<') && /(^|[\s;&|])(python[\d.]*|py|node|bun|deno|tsx)(\.exe)?\s/i.test(cmd) ? codeRisk(cmd, depth) : '';
};

// 交給 psql、sqlite3 執行的 .sql
const WIPE_SQL = /(?:^|;)\s*(?:TRUNCATE\s|DROP\s+(?:TABLE|DATABASE|SCHEMA)\s|DELETE\s+FROM\s+[\w."`[\]]+\s*(?:;|$(?![\s\S])))/im;
function scriptRisk(cmd, cwd, depth, here) {
  if (!cwd || depth > 3) return '';
  for (const s of scriptsIn(cmd, here)) {
    tick();
    const run = s.run || s.dir;
    const why = s.sql
      ? WIPE_SQL.test(s.text)
        ? '清空資料庫'
        : ''
      : s.code
        ? codeRisk(s.text, depth + 1)
        : commandRisk(s.text, scope.under(path.resolve(run), path.resolve(cwd)) ? cwd : run, depth + 1, run); // 在專案的子資料夾裡執行，範圍還是整個專案
    if (why) return /寫在 .* 裡）$/.test(why) ? why : `${why}（寫在 ${s.name} 裡）`;
  }
  return '';
}
// 正在比對的規則自己停不下來，所以再加一道：時間到了就由外面強制中斷，整個程式才不會跟著停住
const CALL = Symbol.for('claude-chat.risk');
const LIMITED = new vm.Script("globalThis[Symbol.for('claude-chat.risk')]()");
function limited(fn) {
  const outer = globalThis[CALL];
  globalThis[CALL] = fn;
  try {
    return LIMITED.runInThisContext({ timeout: MAX_MS + 500 });
  } catch (err) {
    throw err.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? new Error(TOO_LONG) : err;
  } finally {
    globalThis[CALL] = outer;
  }
}
// 檢查前先問一下：專案和指令提到的磁碟連不連得到。連不到的，檢查時就不會去讀（folders.canRead）
// 指令裡寫的其他網路位置（\\\\主機\\…）不主動去連，直接當成看不到、先問
async function ready(input, cwd, here) {
  const cmd = input && typeof input.command === 'string' ? input.command.slice(0, 20000) : '';
  if (!cmd || !cwd) return;
  const drives = process.platform === 'win32' ? [...cmd.matchAll(/(?:^|[\s"'=(])(?:([a-z]):|\/([a-z])(?=\/))/gi)] : [];
  const roots = new Set(drives.map((m) => (m[1] || m[2]).toUpperCase() + ':\\'));
  await Promise.all([...new Set([cwd, here || cwd]), ...[...roots].slice(0, 6)].map(isDir));
}
// cwd：專案資料夾，有給就連同指令會執行的腳本一起檢查；here：這個指令開始時真正的位置（Claude 可能已經 cd 到子資料夾）。檢查出錯時當作有風險，不放行
function riskOf(tool, input, cwd = '', here = '') {
  deadline = Date.now() + MAX_MS;
  try {
    if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool))
      return fileRisk(String((input && (input.file_path || input.notebook_path)) || ''), cwd);
    return input && typeof input.command === 'string' ? limited(() => commandRisk(input.command, cwd, 0, here || cwd)) : ''; // Bash、PowerShell、Monitor，和以後會執行指令的工具
  } catch (err) {
    if (err.message === TOO_LONG || err.message === OFFLINE) return err.message;
    console.error('風險檢查出錯：', err);
    return '風險檢查出錯，沒辦法確認安不安全';
  }
}
function commandRisk(raw, cwd, depth, here = cwd) {
  if (depth > 5) return '';
  const cmd = homePaths(quiet(raw));
  const full = expandVars(cmd);
  const last = [...new Set([full, joinLines(full)])].flatMap((x) => variants(x));
  const vs = full === cmd ? last : [...new Set([cmd, joinLines(cmd)])].flatMap((x) => variants(x)).concat(last);
  // 同一個指令有好幾種風險時全部列出來，不要只講第一個
  const found = new Set();
  for (const v of vs)
    for (const [re, why] of RULES) {
      tick();
      if (!found.has(why) && re.test(v)) found.add(why);
    }
  if (vs.some(killsByName)) found.add('關掉所有同名的程式（可能連 Claude Chat 一起關掉）');
  if (found.size) {
    if (vs.some(recursiveDelete)) found.add('遞迴刪除資料夾（不會進資源回收筒）');
    return [...found].join('；');
  }
  if (ownApi(cmd) || vs.some(ownApi)) return '呼叫 Claude Chat 自己的介面（等於替使用者按按鈕）';
  if (vs.some(recursiveDelete) || vs.some(inlineDelete)) return '遞迴刪除資料夾（不會進資源回收筒）';
  if (vs.some(runsDownload)) return '直接執行從網路抓下來的程式';
  if (vs.some(pipedDelete) || last.some(manyDelete)) return '批次刪除檔案（不會進資源回收筒）';
  if (vs.some((v) => dropsFolder(v, here))) return '丟掉整個資料夾還沒提交的改動';
  const plain = [...new Set([cmd, full, joinLines(full)])].flatMap((x) => variants(x, 0, true));
  const count = (list) => Math.max(...list.map((x) => [...x.matchAll(INLINE)].length));
  // 去掉偽裝才看得出來的（"node" -e …），就連那幾種寫法一起看
  for (const v of count(vs) > count(plain) ? [...plain, ...vs] : plain) {
    const why = inlineRisk(v, depth);
    if (why) return why;
  }
  for (const v of new Set(vs)) {
    const why = scope.commandRisk(fileCalls(v), cwd, here);
    if (why) return why;
  }
  for (const v of new Set([cmd, ...vs])) {
    const why = scriptRisk(v, cwd, depth, here);
    if (why) return why;
  }
  return '';
}

const reasons = [...new Set(RULES.map(([, why]) => why))]; // 測試用：每一種原因都要有白話說明（lib/explain.js）
module.exports = { riskOf, ready, reasons };
