'use strict';
// 桌面和開始功能表的「Claude Chat」圖示：點兩下就開，不用去資料夾找 start.cmd。已經有的會換成現在這個位置
const path = require('path');
const { execFile } = require('child_process');
const { ROOT } = require('./env');

// 內容都從環境變數拿，路徑裡有引號、空格、& 也不會出錯。
// 用 cmd.exe 開 start.cmd：這樣才能釘到工作列。7 是縮到最小，黑色視窗不會跳到眼前。
// 前面的 .\ 不能省：只寫 start.cmd，Windows 會當成內建的 start 指令，什麼都不會開
const PS = `
$ErrorActionPreference = 'Stop'
$dirs = if ($env:CHAT_LINK_DIR) { @($env:CHAT_LINK_DIR) } else { @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) }
$shell = New-Object -ComObject WScript.Shell
foreach ($d in $dirs) {
  if (-not $d) { throw 'no folder' }
  $s = $shell.CreateShortcut([IO.Path]::Combine($d, 'Claude Chat.lnk'))
  $s.TargetPath = [IO.Path]::Combine([Environment]::SystemDirectory, 'cmd.exe')
  $s.Arguments = '/c .\\start.cmd'
  $s.WorkingDirectory = $env:CHAT_LINK_ROOT
  $s.IconLocation = [IO.Path]::Combine($env:CHAT_LINK_ROOT, 'public', 'icon.ico') + ',0'
  $s.WindowStyle = 7
  $s.Description = 'Claude Chat'
  $s.Save()
}`;
// dir：只放在這個資料夾（測試用），不給就是桌面和開始功能表
function create({ root = ROOT, dir = process.env.CHAT_LINK_DIR || '' } = {}) {
  if (process.platform !== 'win32') return Promise.reject(new Error('目前只有 Windows 能建立桌面圖示'));
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PS, 'utf16le').toString('base64')];
  const env = { ...process.env, CHAT_LINK_ROOT: path.resolve(root), CHAT_LINK_DIR: dir };
  return new Promise((ok, no) =>
    execFile('powershell.exe', args, { env, windowsHide: true, timeout: 30000 }, (err) => {
      if (!err) return ok();
      console.error('桌面圖示沒有建立成功：', err.message.slice(-600));
      no(new Error('桌面圖示沒有建立成功，可能是公司的設定不允許。一樣可以點 start.cmd 開啟'));
    }),
  );
}
module.exports = { create };
