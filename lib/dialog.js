'use strict';
// 系統視窗（是／否）。從背景程式開的視窗，Windows 會壓在別的視窗後面，所以開出來後要自己把它拉到最上層、最前面
const FRONT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices; using System.Windows.Forms;
public static class Front {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumThreadWindows(uint t, Each e, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int t, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  static Timer timer; static int left = 5;
  public static void Watch() { timer = new Timer(); timer.Interval = 100; timer.Tick += delegate { Raise(); }; timer.Start(); }
  static void Raise() {
    uint me = GetCurrentThreadId(); IntPtr found = IntPtr.Zero;
    EnumThreadWindows(me, delegate(IntPtr h, IntPtr l) { StringBuilder c = new StringBuilder(32); GetClassName(h, c, 32); if (c.ToString() == "#32770" && IsWindowVisible(h)) found = h; return true; }, IntPtr.Zero);
    if (found == IntPtr.Zero) return;
    SetWindowPos(found, new IntPtr(-1), 0, 0, 0, 0, 0x43);
    IntPtr fg = GetForegroundWindow();
    if (fg != found) { uint other = GetWindowThreadProcessId(fg, IntPtr.Zero); bool on = other != 0 && other != me && AttachThreadInput(me, other, true); SetForegroundWindow(found); if (on) AttachThreadInput(me, other, false); }
    if (fg == found || --left <= 0) timer.Stop();
  }
}
'@
[Windows.Forms.Application]::EnableVisualStyles(); [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; [Front]::Watch()
`;
// 給 powershell.exe 的參數：先準備好把視窗拉到最前面，再執行 ps
const dialogArgs = (ps) => [
  '-NoProfile',
  '-STA',
  '-EncodedCommand',
  Buffer.from("$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'\n" + FRONT + ps, 'utf16le').toString('base64'),
];

module.exports = { dialogArgs };
