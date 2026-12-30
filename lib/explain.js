'use strict';
// 等批准的事，用白話說：要做什麼、會怎樣、能不能復原。由規則產生，不用等、不花額度。
// 只負責說明，要不要問由 lib/policy.js 決定。看不懂的就直接說看不懂，不能讓人以為沒事
const path = require('path');
const scope = require('./scope');

const NO = '不能復原';
// 高風險的原因（lib/policy.js 給的）→ [要做什麼, 會怎樣, 能不能復原]
const RISKS = {
  執行看不出內容的指令: ['執行一段看不出內容的指令', '真正要做的事被藏起來了，沒辦法先看到', '不知道會做什麼，所以也不確定救不救得回來'],
  執行看不出內容的編碼指令: [
    '執行一段編碼過的指令',
    '內容被轉成亂碼，沒辦法先看到真正要做的事',
    '不知道會做什麼，所以也不確定救不救得回來',
  ],
  用系統管理員身分執行: ['用系統管理員的權限執行', '可以改到整台電腦的設定，不只這個專案', '要看它改了什麼，不一定救得回來'],
  安裝或移除電腦上的軟體: ['在這台電腦安裝或移除軟體', '影響整台電腦，不只這個專案', '可以再裝回來或移除，但設定可能會不見'],
  設定會自動執行的程式: ['設定一個以後會自動執行的程式', '之後開機或時間到了，它會自己跑，不會再問你', '可以，之後把那個設定刪掉就好'],
  改會自動執行或放密碼的設定檔: ['改一個重要的設定檔', '這種檔案會自動執行，或放著密碼和權限，改錯會影響安全', '要有備份才能改回來'],
  把放密碼的檔案傳到網路上: ['把放密碼或金鑰的檔案傳到網路上', '拿到的人可能可以用你的帳號', '不能收回，只能趕快換掉密碼和金鑰'],
  '替高風險的 Git 指令取別名': ['替危險的 Git 指令取一個簡短的別名', '以後用別名執行時，比較看不出它在做危險的事', '可以，把別名刪掉就好'],
  '丟掉暫存起來的改動（stash）': ['刪掉用 Git 暫存起來的改動', '之前先收起來、還沒用回去的修改會不見', '很難救回來'],
  '清掉 Git 的復原紀錄': ['清掉 Git 的復原紀錄', '以後做錯時，少了可以找回舊版本的路', NO],
  強制移動分支: ['強制把分支移到別的版本', '原本分支上的進度可能會看不到', '記得原本的版本編號才找得回來'],
  丟掉還沒提交的改動: ['丟掉還沒提交的修改', '改到一半、還沒存進 Git 的內容會不見', NO],
  丟掉整個資料夾還沒提交的改動: ['丟掉整個資料夾裡還沒提交的修改', '那個資料夾裡改到一半的內容會不見', NO],
  '改 GitHub 上的資料': ['直接改 GitHub 上的資料', '改的是網路上的正式資料，其他人馬上會看到', '要看改了什麼，刪掉的通常救不回來'],
  '把程式碼放上 GitHub': ['在 GitHub 建立專案，把程式碼放上去', '如果是公開專案，任何人都看得到', '可以刪掉專案，但可能已經有人看過或下載'],
  '啟動 GitHub 上的自動流程': [
    '啟動 GitHub 上的自動流程',
    '它可能會測試、打包，或直接發佈到正式環境',
    '開始後可以取消，已經發佈的收不回來',
  ],
  部署或發佈: ['把新版本發佈出去', '使用者會用到這個新版本', '通常要再發佈一次舊版才能換回來'],
  刪除雲端上的資料: ['刪除雲端上的資料', '正式環境正在用的東西可能會不見', '除非雲端有備份，不然救不回來'],
  '刪除 Docker 的資料': ['刪除 Docker 的資料', '容器存的資料（例如資料庫內容）可能一起不見', NO],
  清空資料庫: ['清空資料庫', '裡面的資料會全部不見', '有備份才救得回來'],
  刪除整張資料表的內容: ['刪掉一整張資料表的內容', '那張表的資料會全部不見', '有備份才救得回來'],
  刪除資料庫資料表: ['刪掉資料表或整個資料庫', '裡面的資料和結構都會不見', '有備份才救得回來'],
  '推送到遠端（push）': [
    '把程式碼上傳到遠端（例如 GitHub）',
    '看得到這個專案的人，都會看到這次的修改',
    '可以再上傳一版改回來，但別人可能已經看過',
  ],
  '同步時會刪除檔案（不會進資源回收筒）': ['讓兩個資料夾的內容變成一樣', '目的地多出來的檔案會被刪掉', '不能復原，不會進資源回收筒'],
  '遞迴刪除資料夾（不會進資源回收筒）': ['刪掉整個資料夾和裡面所有東西', '裡面的檔案會全部不見', '不能復原，不會進資源回收筒'],
  '批次刪除檔案（不會進資源回收筒）': ['一次刪掉很多檔案', '符合條件的檔案會全部不見', '不能復原，不會進資源回收筒'],
  清空資源回收筒或磁碟: ['清空資源回收筒，或整個磁碟', '裡面的東西會全部不見', NO],
  關機或重新開機: ['把電腦關機或重新開機', '所有開著的程式都會關掉，沒存檔的會不見', '電腦可以再打開，沒存檔的救不回來'],
  '刪除 Windows 登錄資料': ['刪掉 Windows 的系統設定（登錄檔）', '刪錯的話，軟體或 Windows 可能不正常', '有先備份才救得回來'],
  '關掉所有同名的程式（可能連 Claude Chat 一起關掉）': [
    '把同一個名字的程式全部關掉',
    '你正在用的也會一起關，沒存檔的會不見，可能連 Claude Chat 也關掉',
    '程式可以再打開，沒存檔的救不回來',
  ],
  直接執行從網路抓下來的程式: ['從網路下載程式，馬上執行', '沒有先看過內容，來源有問題的話電腦可能中毒', '執行下去就收不回來'],
  合併或改寫主線分支: ['合併或改寫 Git 的主線', '大家共用的正式版本可能會跟著變', '還沒上傳前，用 Git 可以退回去'],
  合併進主線分支: ['把修改合併進 Git 的主線', '大家共用的正式版本會跟著變', '還沒上傳前，用 Git 可以退回去'],
  打版本標籤: ['在 Git 標記一個版本', '有些專案會因此自動發佈新版本', '可以，把標籤刪掉就好；已經發佈的收不回來'],
  刪除版本標籤: ['刪掉 Git 的版本標籤', '之後比較難找到那個版本', '記得是哪一版就可以重新標'],
  刪除分支: ['刪掉一個 Git 分支', '沒有合併過的進度可能會不見', '記得版本編號才找得回來'],
  改寫已提交的歷史: ['改寫 Git 已經存好的紀錄', '舊的紀錄會被換掉，跟別人的版本可能會對不起來', '短時間內通常還找得回來，但要會用 Git'],
  連到遠端主機操作: ['連到另一台電腦或伺服器', '動到的是那一台的東西，可能是正式環境', '要看在那邊做了什麼'],
  '讀寫 Claude Chat 的設定檔': ['讀或改 Claude Chat 自己的設定檔', '可能會改到對話的名稱、釘選和授權', '可以，有留一份上次的備份'],
  '改 Claude Chat 的設定檔': ['改 Claude Chat 自己的設定檔', '可能會改到對話的名稱、釘選和授權', '可以，有留一份上次的備份'],
  '呼叫 Claude Chat 自己的介面（等於替使用者按按鈕）': [
    '代替你按 Claude Chat 裡的按鈕',
    '可能會替你按下批准、刪掉對話或重新啟動',
    '要看它按了什麼，刪掉的對話可能救不回來',
  ],
  刪除或搬走專案以外的檔案: [
    '刪掉或搬走這個專案以外的檔案',
    '動到的不是這個專案的東西，可能是你其他的檔案',
    '搬走的找得回來，刪掉的不會進資源回收筒',
  ],
  改專案以外的檔案: ['改這個專案以外的檔案', '動到的是你的個人資料夾或系統資料夾', '要有備份才能改回來'],
  '腳本太大看不完，沒辦法確認安不安全': [
    '執行一個太大、檢查不完的程式',
    '沒辦法先確認裡面有沒有危險的動作',
    '不知道會做什麼，所以也不確定救不救得回來',
  ],
  '要用到網路資料夾或連不到的磁碟裡的檔案，沒辦法先檢查': [
    '執行放在網路資料夾、或現在連不到的磁碟裡的東西',
    '讀不到內容，沒辦法先確認裡面有沒有危險的動作',
    '不知道會做什麼，所以也不確定救不救得回來',
  ],
  '風險檢查出錯，沒辦法確認安不安全': [
    '執行一個沒辦法檢查的指令',
    '檢查時出錯，不確定裡面有沒有危險的動作',
    '不知道會做什麼，所以也不確定救不救得回來',
  ],
};
const PLACE = /（在(系統資料夾|你的個人資料夾)）$/;
const INSIDE = /（寫在 (.*) 裡）$/;
function riskInfo(reason) {
  const file = (INSIDE.exec(reason) || [])[1] || '';
  const bare = reason.replace(INSIDE, '').replace(PLACE, '');
  const known = Object.hasOwn(RISKS, bare) ? RISKS[bare] : null;
  return { file, known };
}

const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
const bare = (t) => t.replace(/^["']|["']$/g, '');
const base = (t) =>
  bare(t)
    .replace(/^.*[\\/]/, '')
    .replace(/\.(exe|cmd)$/i, '');
const names = (list) => {
  const seen = [...new Set(list.map((t) => clip(bare(t), 60)).filter(Boolean))];
  return (
    seen
      .slice(0, 3)
      .map((x) => `「${x}」`)
      .join('、') + (seen.length > 3 ? `等 ${seen.length} 個` : '')
  );
};
const host = (list) => {
  for (const t of list) {
    const m = /^["']?https?:\/\/(?:[^/@\s]*@)?([^/\s"'?#:]+)/i.exec(t);
    if (m) return m[1];
  }
  return '';
};
// 引號外面的 ; && || | 和換行才是分段
function segments(cmd) {
  const out = [];
  let now = '';
  let quote = '';
  let pipe = false;
  const cut = (next) => {
    if (now.trim()) out.push({ text: now.trim(), pipe });
    now = '';
    pipe = next;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === quote) quote = '';
      now += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      now += c;
    } else if (c === '\n' || c === ';') cut(false);
    else if (c === '&' && cmd[i + 1] === '&') {
      cut(false);
      i++;
    } else if (c === '|') {
      const or = cmd[i + 1] === '|';
      cut(!or);
      if (or) i++;
    } else if (c === '&' && now.trim() && !/>$/.test(now) && cmd[i + 1] !== '>')
      cut(false); // 放到背景跑，後面還有別的
    else now += c;
  }
  cut(false);
  return out;
}

const look = (t) => ({ t, read: true });
const act = (t) => ({ t });
const files = (args) => args.filter((t) => !/^-|^\/[a-z]$/i.test(t));
const GIT = {
  status: () => look('看 Git 目前改了哪些檔案'),
  diff: () => look('看改了哪些內容'),
  log: () => look('看 Git 的版本紀錄'),
  show: () => look('看某一版的內容'),
  blame: () => look('看每一行是誰改的'),
  'ls-files': () => look('列出 Git 管理的檔案'),
  'rev-parse': () => look('查 Git 的版本資訊'),
  fetch: () => act('從遠端抓最新的版本資訊，不會改到你的檔案'),
  pull: () => act('從遠端抓最新的程式碼，更新這個資料夾'),
  clone: (a) => act('從網路下載一份專案' + (host(a) ? `（${host(a)}）` : '')),
  add: () => act('把修改放進「準備提交」的清單'),
  commit: () => act('把修改存成 Git 的一個版本（只存在這台電腦）'),
  push: (a) => {
    const to = files(a);
    const where = (to[0] ? `「${bare(to[0])}」` : '遠端') + (to[1] ? `的「${bare(to[1]).replace(/^\+/, '')}」` : '');
    const force = a.some((t) => /^(-f|--force.*)$/.test(t) || /^\+/.test(t));
    if (a.some((t) => /^(-d|--delete)$/.test(t)) || to.some((t) => /^:/.test(t))) return act('刪掉遠端上的分支或標籤');
    return act(force ? `強制把程式碼上傳到${where}，會蓋掉那邊原本的版本` : `把程式碼上傳到${where}`);
  },
  checkout: () => act('切換 Git 分支，或把檔案換回舊的內容'),
  switch: () => act('切換 Git 分支'),
  merge: () => act('把另一個分支的修改合併進來'),
  stash: () => act('用 Git 暫存或取回改到一半的內容'),
  branch: (a) =>
    files(a).length || a.some((t) => /^-[a-z]*[dmcf]/i.test(t)) ? act('建立、改名或刪除 Git 分支') : look('看有哪些 Git 分支'),
  worktree: (a) => (a[0] === 'list' ? look('看 Git 開了哪些工作資料夾') : act('新增或移除 Git 的工作資料夾')),
  tag: (a) => (files(a).length && !a.some((t) => /^(-l|--list)$/.test(t)) ? act('新增或刪除 Git 版本標籤') : look('看有哪些版本標籤')),
  remote: (a) =>
    a.length && a[0] !== '-v' && a[0] !== 'show' && a[0] !== 'get-url' ? act('改 Git 的遠端位置') : look('看 Git 的遠端位置'),
  reset: () => act('把 Git 退回某個版本，或取消準備提交的清單'),
  restore: () => act('把檔案換回 Git 裡的內容'),
  clean: () => act('刪掉 Git 沒有管理的檔案'),
  rebase: () => act('重新整理 Git 的提交紀錄'),
  'cherry-pick': () => act('把某一次的修改搬過來'),
  rm: () => act('刪掉檔案，並告訴 Git'),
  mv: () => act('搬移或改名檔案，並告訴 Git'),
  'merge-base': () => look('查 Git 的版本資訊'),
  'cat-file': () => look('看某一版的內容'),
  grep: () => look('在檔案裡找文字'),
  init: () => act('讓這個資料夾開始用 Git 管理'),
};
const install = (a) => {
  const what = files(a.slice(1));
  return act(what.length ? `下載並安裝套件${names(what)}` : '下載並安裝這個專案需要的套件');
};
const runs = (a) => {
  const name = /^(run|run-script)$/.test(a[0]) ? a[1] : a[0];
  if (/^(i|install|add|ci)$/.test(a[0] || '')) return install(a);
  if (/^(uninstall|remove|rm|un)$/.test(a[0] || '')) return act(`移除套件${names(files(a.slice(1)))}`);
  if (/^(ls|list|view|outdated|audit|-v|--version)$/.test(a[0] || '') && !a.includes('fix')) return look('查套件的資訊');
  if (/^(test|t)$/.test(name || '')) return act('執行這個專案的測試');
  if (/^(build)$/.test(name || '')) return act('把這個專案打包成可以使用的版本');
  if (/^(start|dev|serve)$/.test(name || '')) return act('把這個專案的程式跑起來');
  return name && !name.startsWith('-') ? act(`執行這個專案設定好的「${clip(bare(name), 40)}」`) : null;
};
const pip = (a) =>
  a[0] === 'install'
    ? install(a)
    : a[0] === 'uninstall'
      ? act('移除 Python 套件')
      : /^(list|show|freeze)$/.test(a[0] || '')
        ? look('查 Python 套件的資訊')
        : null;
const code = (what) => (a) => {
  const f = files(a)[0];
  if (a.some((t) => /^(-v|-V|--version)$/.test(t))) return look(`查 ${what} 的版本`);
  if (a.some((t) => /^(-[A-Za-z]{0,2}c|-e|-p|-pe|--eval|--print|-)$/.test(t))) return { t: `執行一小段臨時寫的 ${what} 程式`, vague: true };
  if (what === 'Python' && a[0] === '-m' && a[1])
    return /^pip$/.test(a[1]) ? pip(a.slice(2)) : { t: `執行 Python 的「${clip(a[1], 40)}」`, vague: true };
  return f ? { t: `執行程式檔${names([f])}`, vague: true } : null;
};
const shellFile = (a) => {
  const f = a.find((t) => /\.ps1["']?$/i.test(t));
  return { t: f ? `執行腳本${names([base(f)])}` : '執行一段 PowerShell 指令', vague: true };
};
const web = (a) => {
  const h = host(a);
  const sends =
    a.some((t) => /^(-d|--data.*|--json|-F|--form.*|-T|--upload-file|-Body|-InFile)$/i.test(t)) ||
    a.some((t) => /^(POST|PUT|PATCH|DELETE)$/i.test(t));
  if (!h) return null;
  return act(sends ? `把資料送到 ${h}` : a.some((t) => /^(-o|-O|--output|-OutFile)$/i.test(t)) ? `從 ${h} 下載檔案` : `連到 ${h} 讀取內容`);
};
const remove = (a) => {
  const what = files(a);
  const all = a.some((t) => /^-[a-z]*r[a-z]*$/i.test(t) || /^(--recursive|\/s)$/i.test(t));
  return what.length ? act(`刪掉${names(what)}${all ? '，連同裡面所有東西' : ''}`) : act('刪掉前面找到的檔案');
};
const two = (verb) => (a) => {
  const what = files(a);
  return what.length > 1 ? act(`把${names(what.slice(0, -1))}${verb}${names(what.slice(-1))}`) : null;
};
const read = (a) => look(files(a).length ? `看${names(files(a))} 的內容` : '看檔案內容');
const list = () => look('列出資料夾裡有哪些檔案');
const seek = () => look('在檔案裡找文字');
const make = (a) => act(`建立資料夾${names(files(a))}`);
const write = (a) => act(files(a).length ? `寫入檔案${names(files(a).slice(0, 1))}` : '寫入檔案');
const COMMANDS = {
  git: (a) => {
    let i = 0;
    while (i < a.length && a[i].startsWith('-')) i += /^-[Cc]$/.test(a[i]) ? 2 : 1;
    const go = Object.hasOwn(GIT, a[i] || '') && GIT[a[i]];
    return go ? go(a.slice(i + 1)) : null;
  },
  npm: runs,
  pnpm: runs,
  yarn: runs,
  bun: runs,
  npx: (a) => (files(a)[0] ? { t: `下載並執行工具${names([files(a)[0]])}`, vague: true } : null),
  pip,
  pip3: pip,
  python: code('Python'),
  python3: code('Python'),
  py: code('Python'),
  node: code('Node.js'),
  bash: (a) => (files(a)[0] && !a.some((t) => /^-l?c$/.test(t)) ? { t: `執行腳本${names([files(a)[0]])}`, vague: true } : null),
  curl: web,
  wget: web,
  iwr: web,
  irm: web,
  'invoke-webrequest': web,
  'invoke-restmethod': web,
  rm: remove,
  del: remove,
  erase: remove,
  rd: remove,
  rmdir: remove,
  ri: remove,
  'remove-item': remove,
  mv: two('搬到或改名成'),
  move: two('搬到或改名成'),
  'move-item': two('搬到或改名成'),
  cp: two('複製到'),
  copy: two('複製到'),
  'copy-item': two('複製到'),
  sed: (a) => (a.some((t) => /^(-[a-z]*i|--in-place)/.test(t)) ? act('直接修改檔案裡的文字') : { t: '整理檔案裡的文字', vague: true }),
  find: (a) =>
    a.some((t) => /^-(delete|exec|execdir|ok|okdir|fprint.*|fls)$/.test(t)) ? { t: '找出檔案，再對它們做事', vague: true } : look('找檔案'),
  wc: () => look('算檔案有幾行'),
  diff: () => look('比較兩個檔案'),
  du: () => look('看佔了多少空間'),
  df: () => look('看硬碟剩多少空間'),
  docker: (a) =>
    /^(ps|logs|images|inspect|version|info|stats)$/.test(a[0] || '')
      ? look('看 Docker 的狀態')
      : { t: '操作 Docker（在隔離環境裡跑的程式）', vague: true },
  gh: (a) =>
    /^(view|list|status|diff|checks)$/.test(a[1] || '') || (a[0] === 'auth' && a[1] === 'status')
      ? look('看 GitHub 上的資料')
      : { t: '操作 GitHub', vague: true },
  tar: () => act('壓縮或解壓縮檔案'),
  unzip: () => act('解壓縮檔案'),
  'new-item': () => act('建立檔案或資料夾'),
  msbuild: () => act('把專案編譯成可以執行的程式'),
  dotnet: (a) =>
    a[0] === 'test'
      ? act('執行這個專案的測試')
      : a[0] === 'build'
        ? act('把專案編譯成可以執行的程式')
        : { t: '執行 .NET 工具', vague: true },
  powershell: shellFile,
  pwsh: shellFile,
  'start-process': (a) => (files(a)[0] ? { t: `打開程式${names([files(a)[0]])}`, vague: true } : null),
  mkdir: make,
  md: make,
  touch: (a) => act(`建立空白檔案${names(files(a))}`),
  'set-content': write,
  'add-content': write,
  'out-file': write,
  tee: write,
  cat: read,
  type: read,
  head: read,
  tail: read,
  gc: read,
  'get-content': read,
  ls: list,
  dir: list,
  tree: list,
  'get-childitem': list,
  gci: list,
  grep: seek,
  rg: seek,
  findstr: seek,
  'select-string': seek,
  pwd: () => look('看目前在哪個資料夾'),
  which: () => look('查程式裝在哪裡'),
  where: () => look('查程式裝在哪裡'),
  'test-path': () => look('看檔案在不在'),
  taskkill: () => act('關掉執行中的程式'),
  kill: () => act('關掉執行中的程式'),
  'stop-process': () => act('關掉執行中的程式'),
  ssh: () => act('連到另一台電腦下指令'),
  scp: () => act('在兩台電腦之間複製檔案'),
};
// 接在管線後面、只是整理顯示結果的
const TIDY =
  /^(head|tail|grep|rg|sort|uniq|wc|cut|less|more|select-object|select|sort-object|measure-object|format-table|format-list|ft|fl|out-string|findstr|select-string|where-object|tr|awk|column|nl|out-null|tee-object|jq)$/i;
const QUIET =
  /^(cd|pushd|popd|set-location|sl|echo|printf|write-host|write-output|sleep|start-sleep|true|exit|export|set|date|wait|clear)$/i;
const HIDDEN = /\$\(|`|<\(|\$\{/; // 裡面還有別的指令
const LEAD = /^(sudo|then|do|else|&|command|time|nohup|timeout|env|!|[A-Za-z_]\w*=.*)$/i;
const KEYWORD =
  /^(if|for|foreach|while|until|case|esac|fi|done|end|break|continue|function|return|try|catch|finally|param|\[|\[\[|test|foreach-object|%|xargs)$/i;

function explainCommand(command) {
  const cmd = command.slice(0, 8000);
  const steps = [];
  const looks = [];
  const unknown = [];
  let vague = command.length > cmd.length || HIDDEN.test(cmd);
  let onlyRead = !vague;
  const add = (list, t) => list.includes(t) || list.push(t);
  for (const { text, pipe } of segments(scope.withoutBodies(cmd).replace(/[ \t]*[\\`]\r?\n[ \t]*/g, ' '))) {
    const toks = [];
    const all = text.match(/\d?>>?&?|<<?-?|(?:"[^"]*"|'[^']*'|[^\s"'<>])+/g) || [];
    let saves = false;
    for (let i = 0; i < all.length; i++) {
      if (!/^(\d?>>?&?|<<?-?)$/.test(all[i])) {
        toks.push(all[i]);
        continue;
      }
      const to = all[++i] || ''; // 後面接的是檔名，或 2>&1 的 1
      if (/^</.test(all[i - 1]) || /&$/.test(all[i - 1]) || /^(\/dev\/null|\$null|nul)$/i.test(to)) continue;
      add(steps, /^["']?[\w$~.%/\\\u4e00-\u9fff-]/.test(to) ? `把結果寫進檔案${names([to])}` : '把結果寫進檔案');
      saves = true;
      onlyRead = false;
    }
    while (toks.length && LEAD.test(toks[0])) {
      if (/^timeout$/i.test(toks.shift())) while (/^(-|\d)/.test(toks[0] || '')) toks.shift();
    }
    if (!toks.length || /^#/.test(toks[0])) continue;
    const name = base(toks[0]).toLowerCase();
    if (KEYWORD.test(name) || /^[$@{}()[\]]/.test(toks[0])) {
      vague = true; // 迴圈、條件、變數：裡面實際跑幾次、跑什麼說不準
      onlyRead = false;
      continue;
    }
    const args = toks.slice(1);
    if (QUIET.test(name) || (pipe && TIDY.test(name) && !args.includes('-o'))) continue;
    if (saves && name === 'cat') continue; // cat > 檔案 <<EOF：上面已經說了
    const step = Object.hasOwn(COMMANDS, name) ? COMMANDS[name](args) : /^get-[a-z]+$/.test(name) ? look('查這台電腦上的資訊') : null;
    if (step) add(step.read ? looks : steps, step.t);
    else add(unknown, /^[a-z][\w.-]{1,30}$/i.test(name) ? name : '');
    if (!step || step.vague) vague = true;
    if (!step || !step.read) onlyRead = false;
  }
  if (looks.length) steps.unshift(...(looks.length === 1 || onlyRead ? looks : ['查看檔案和紀錄']));
  if (unknown.length) steps.push(`執行${names(unknown) || '其他指令'}（看不出會做什麼）`);
  return { steps, vague, onlyRead: onlyRead && steps.length > 0 };
}

// 不是下指令的工具
function explainTool(tool, input, cwd) {
  const file = String(input.file_path || input.notebook_path || '');
  if (file) {
    const full = cwd ? path.resolve(cwd, file) : file;
    const shown = cwd && scope.under(full, path.resolve(cwd)) ? path.relative(path.resolve(cwd), full) || file : file;
    if (tool === 'Read') return { what: `看檔案「${shown}」的內容`, effect: '只是看，不會改任何東西', undo: '' };
    if (tool === 'Write')
      return { what: `寫入檔案「${shown}」`, effect: '原本就有這個檔案的話，內容會整個換掉', undo: '可以，用這段對話裡的「復原」' };
    if (/^(Edit|MultiEdit|NotebookEdit)$/.test(tool))
      return { what: `修改檔案「${shown}」`, effect: '只改下面標出來的地方', undo: '可以，用這段對話裡的「復原」' };
  }
  if (tool === 'WebFetch') {
    const h = host([String(input.url || '')]);
    return { what: `打開網頁${h ? `（${h}）` : ''}讀內容`, effect: '只讀網頁，那個網站會知道有人來看', undo: '' };
  }
  if (tool === 'WebSearch') return { what: `上網搜尋「${clip(String(input.query || ''), 60)}」`, effect: '搜尋的字會送到網路上', undo: '' };
  if (/^(Glob|Grep)$/.test(tool)) return { what: '找檔案或檔案裡的文字', effect: '只是看，不會改任何東西', undo: '' };
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (m)
    return {
      what: `使用外接工具「${m[1].replace(/_/g, ' ')}」的「${m[2].replace(/_/g, ' ')}」`,
      effect: '可能會讀或改那個服務裡的資料，請看下面的內容',
      undo: '要看那個服務，不一定可以',
    };
  return { what: `使用「${tool}」這個功能`, effect: '看不出會有什麼影響，請看下面的內容', undo: '不確定' };
}

// 回傳 { what, steps, effect, undo, says }；says 是 Claude 自己的說法，看不出全部內容時才附上
function explain(tool, input = {}, { risk = '', cwd = '' } = {}) {
  if (tool === 'AskUserQuestion' || tool === 'ExitPlanMode') return null;
  const isCommand = typeof input.command === 'string';
  const seen = isCommand ? explainCommand(input.command) : null;
  const plain = isCommand
    ? {
        what: '',
        effect: seen.onlyRead
          ? '只是查看，不會改任何東西'
          : seen.vague
            ? '沒有發現已知的危險動作，但看不出全部內容'
            : '沒有發現已知的危險動作',
        undo: seen.onlyRead ? '' : '不一定，要看實際改了什麼',
      }
    : explainTool(tool, input, cwd);
  let { what, effect, undo } = plain;
  let steps = isCommand ? seen.steps : [];
  if (risk) {
    const list = risk.split('；').map(riskInfo);
    const known = list.filter((x) => x.known);
    const inFile = list.find((x) => x.file);
    what = [...new Set(known.map((x) => x.known[0]))].join('，還有') || '做一件有風險的事';
    if (inFile) what = `執行「${clip(inFile.file, 60)}」，它會${what}`;
    effect = [...new Set(known.map((x) => x.known[1]))].join('；') || risk;
    const undos = [...new Set(known.map((x) => x.known[2]))];
    undo = undos.filter((x) => !undos.some((y) => y !== x && y.startsWith(x))).join('；') || '不確定';
    if (!isCommand) steps = [plain.what];
  } else if (isCommand) {
    if (steps.length === 1) [what, steps] = [steps[0], []];
    else what = steps.length ? `依序做 ${steps.length} 件事` : '執行一個指令（看不出會做什麼）';
  }
  const extra = steps.length > 5 ? [`還有 ${steps.length - 5} 件，請看下面的指令`] : [];
  const says = isCommand && seen.vague && typeof input.description === 'string' ? clip(input.description.trim(), 200) : '';
  return { what, steps: [...steps.slice(0, 5), ...extra], effect, undo, says };
}

module.exports = { explain, riskInfo };
