# Human-like Windows input helper for dsh-live-focus.
# Reads one JSON request per line on stdin and writes one JSON reply per line.
#   {"id":1,"cmd":"ping"}
#   {"id":2,"cmd":"move","x":800,"y":400,"ms":420}
#   {"id":3,"cmd":"click","x":800,"y":400,"button":"left","ms":500}
#   {"id":4,"cmd":"type","text":"hello","cps":7}
#   {"id":5,"cmd":"key","vk":13}
#   {"id":6,"cmd":"pos"}
#   {"id":7,"cmd":"windows"}
#   {"id":8,"cmd":"minimize","hwnd":123456}
#   {"id":9,"cmd":"close","hwnd":123456}
#   {"id":10,"cmd":"foreground"}
# Text travels as plain JSON strings; nothing is pasted through the clipboard.

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;

public static class HumanInput
{
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr extra);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int command);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool GetCursorInfo(ref CURSORINFO info);
    [DllImport("user32.dll")] public static extern IntPtr LoadCursor(IntPtr instance, IntPtr name);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool altTab);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();

    [StructLayout(LayoutKind.Sequential)] public struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT ptScreenPos; }

    public static string CursorKind()
    {
        CURSORINFO info = new CURSORINFO();
        info.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
        if (!GetCursorInfo(ref info)) return "unknown";
        IntPtr ibeam = LoadCursor(IntPtr.Zero, (IntPtr)32513);
        IntPtr arrow = LoadCursor(IntPtr.Zero, (IntPtr)32512);
        IntPtr hand = LoadCursor(IntPtr.Zero, (IntPtr)32649);
        IntPtr cross = LoadCursor(IntPtr.Zero, (IntPtr)32515);
        IntPtr wait = LoadCursor(IntPtr.Zero, (IntPtr)32514);
        if (info.hCursor == ibeam) return "ibeam";
        if (info.hCursor == arrow) return "arrow";
        if (info.hCursor == hand) return "hand";
        if (info.hCursor == cross) return "cross";
        if (info.hCursor == wait) return "wait";
        return "other";
    }

    public static long CursorHandle()
    {
        CURSORINFO info = new CURSORINFO();
        info.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
        if (!GetCursorInfo(ref info)) return 0;
        return info.hCursor.ToInt64();
    }

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr extra);

    public class WindowInfo
    {
        public long hwnd;
        public uint pid;
        public string title;
        public string cls;
        public bool visible;
        public bool minimized;
    }

    public static List<WindowInfo> ListWindows()
    {
        List<WindowInfo> list = new List<WindowInfo>();
        EnumWindows(delegate (IntPtr hWnd, IntPtr extra)
        {
            StringBuilder title = new StringBuilder(512);
            GetWindowText(hWnd, title, 512);
            StringBuilder cls = new StringBuilder(256);
            GetClassName(hWnd, cls, 256);
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            WindowInfo info = new WindowInfo();
            info.hwnd = hWnd.ToInt64();
            info.pid = pid;
            info.title = title.ToString();
            info.cls = cls.ToString();
            info.visible = IsWindowVisible(hWnd);
            info.minimized = IsIconic(hWnd);
            list.Add(info);
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static WindowInfo Describe(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero) return null;
        StringBuilder title = new StringBuilder(512);
        GetWindowText(hWnd, title, 512);
        StringBuilder cls = new StringBuilder(256);
        GetClassName(hWnd, cls, 256);
        uint pid;
        GetWindowThreadProcessId(hWnd, out pid);
        WindowInfo info = new WindowInfo();
        info.hwnd = hWnd.ToInt64();
        info.pid = pid;
        info.title = title.ToString();
        info.cls = cls.ToString();
        info.visible = IsWindowVisible(hWnd);
        info.minimized = IsIconic(hWnd);
        return info;
    }

    public static bool Minimize(long hwnd) { return ShowWindow(new IntPtr(hwnd), 6); }
    public static bool Close(long hwnd) { return PostMessage(new IntPtr(hwnd), 0x0010, IntPtr.Zero, IntPtr.Zero); }
    public static bool Activate(long hwnd)
    {
        IntPtr handle = new IntPtr(hwnd);
        ShowWindow(handle, 9);
        BringWindowToTop(handle);
        // Windows only lets the foreground thread change focus; attach to it for the switch
        uint pid;
        uint foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
        uint self = GetCurrentThreadId();
        AttachThreadInput(self, foregroundThread, true);
        SetForegroundWindow(handle);
        AttachThreadInput(self, foregroundThread, false);
        if (GetForegroundWindow() != handle) SwitchToThisWindow(handle, true);
        return GetForegroundWindow() == handle;
    }
    public static WindowInfo Foreground() { return Describe(GetForegroundWindow()); }

    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
    [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
    [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }

    public static void UnicodeChar(char c)
    {
        INPUT[] down = new INPUT[1];
        down[0].type = 1;
        down[0].U.ki = new KEYBDINPUT { wVk = 0, wScan = (ushort)c, dwFlags = KEYEVENTF_UNICODE, time = 0, dwExtraInfo = IntPtr.Zero };
        INPUT[] up = new INPUT[1];
        up[0].type = 1;
        up[0].U.ki = new KEYBDINPUT { wVk = 0, wScan = (ushort)c, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time = 0, dwExtraInfo = IntPtr.Zero };
        SendInput(1, down, Marshal.SizeOf(typeof(INPUT)));
        SendInput(1, up, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void VirtualKey(ushort vk, bool up)
    {
        INPUT[] one = new INPUT[1];
        one[0].type = 1;
        one[0].U.ki = new KEYBDINPUT { wVk = vk, wScan = 0, dwFlags = up ? KEYEVENTF_KEYUP : 0, time = 0, dwExtraInfo = IntPtr.Zero };
        SendInput(1, one, Marshal.SizeOf(typeof(INPUT)));
    }
}
'@

try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName WindowsBase
} catch {
  # UIA is optional: the focus wait then falls back to the cursor shape
}

function Test-FocusIsInput {
  try {
    if (-not ([System.Management.Automation.PSTypeName]'System.Windows.Automation.AutomationElement').Type) { return $false }
    $element = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $element) { return $false }
    $type = $element.Current.ControlType.ProgrammaticName
    if ($type -eq 'ControlType.Edit' -or $type -eq 'ControlType.Document') { return $true }
    $pattern = $null
    if ($element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) { return $true }
    return $false
  } catch {
    return $false
  }
}

function Get-Cursor {
  $p = New-Object HumanInput+POINT
  [void][HumanInput]::GetCursorPos([ref]$p)
  return @{ x = $p.X; y = $p.Y }
}

function Ease([double]$t) {
  # ease-in-out that matches a hand accelerating then settling
  return $t * $t * (3.0 - 2.0 * $t)
}

function Invoke-HumanMove([int]$x, [int]$y, [int]$ms = 80) {
  $start = Get-Cursor
  $dx = $x - $start.x
  $dy = $y - $start.y
  $dist = [Math]::Sqrt($dx * $dx + $dy * $dy)
  if ($dist -lt 2) { [void][HumanInput]::SetCursorPos($x, $y); return }
  if ($ms -lt 20) { $ms = 20 }

  $rnd = New-Object System.Random
  # perpendicular bow, the way a hand arcs toward a target
  $bow = [Math]::Min(90, [Math]::Max(6, $dist * 0.14)) * (0.5 + $rnd.NextDouble())
  $nx = -$dy / $dist
  $ny = $dx / $dist
  $cx1 = $start.x + $dx * 0.3 + $nx * $bow
  $cy1 = $start.y + $dy * 0.3 + $ny * $bow
  $cx2 = $start.x + $dx * 0.7 + $nx * $bow * 0.35
  $cy2 = $start.y + $dy * 0.7 + $ny * $bow * 0.35

  # Few steps plus a busy-wait clock: Start-Sleep has a ~15 ms tick and made
  # the pointer crawl. A short hop now takes ~80 ms, a long one ~160 ms.
  $steps = [Math]::Min(18, [Math]::Max(3, [int]($dist / 45) + 3))
  $px = $start.x
  $py = $start.y
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  for ($i = 1; $i -le $steps; $i++) {
    $t = Ease([double]$i / $steps)
    $mt = 1.0 - $t
    $bx = $mt * $mt * $mt * $start.x + 3 * $mt * $mt * $t * $cx1 + 3 * $mt * $t * $t * $cx2 + $t * $t * $t * $x
    $by = $mt * $mt * $mt * $start.y + 3 * $mt * $mt * $t * $cy1 + 3 * $mt * $t * $t * $cy2 + $t * $t * $t * $y
    # a little tremor so the path is never machine-straight
    $jx = $rnd.Next(-1, 2)
    $jy = $rnd.Next(-1, 2)
    $ix = [int][Math]::Round($bx) + $jx
    $iy = [int][Math]::Round($by) + $jy
    $due = $ms * $i / $steps
    while ($clock.Elapsed.TotalMilliseconds -lt $due) { }
    if ($ix -ne $px -or $iy -ne $py) {
      [void][HumanInput]::SetCursorPos($ix, $iy)
      $px = $ix
      $py = $iy
    }
  }
  [void][HumanInput]::SetCursorPos($x, $y)
}

function Invoke-HumanClick([int]$x, [int]$y, [string]$button = 'left', [int]$ms = 80, [int]$count = 1) {
  Invoke-HumanMove $x $y $ms
  $rnd = New-Object System.Random
  $settle = [System.Diagnostics.Stopwatch]::StartNew()
  $wait = 6 + $rnd.Next(0, 10)
  while ($settle.Elapsed.TotalMilliseconds -lt $wait) { }
  $down = switch ($button) { 'right' { [HumanInput]::MOUSEEVENTF_RIGHTDOWN } 'middle' { [HumanInput]::MOUSEEVENTF_MIDDLEDOWN } default { [HumanInput]::MOUSEEVENTF_LEFTDOWN } }
  $up = switch ($button) { 'right' { [HumanInput]::MOUSEEVENTF_RIGHTUP } 'middle' { [HumanInput]::MOUSEEVENTF_MIDDLEUP } default { [HumanInput]::MOUSEEVENTF_LEFTUP } }
  for ($c = 0; $c -lt [Math]::Max(1, $count); $c++) {
    [HumanInput]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
    $hold = [System.Diagnostics.Stopwatch]::StartNew()
    $holdMs = 18 + $rnd.Next(0, 14)
    while ($hold.Elapsed.TotalMilliseconds -lt $holdMs) { }
    [HumanInput]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
    if ($c + 1 -lt $count) { Start-Sleep -Milliseconds 60 }
  }
}

function Invoke-HumanType([string]$text, [double]$cps = 7.5, [int]$minMs = 0, [int]$durationMs = 0) {
  if ($cps -le 0) { $cps = 7.5 }
  $length = [Math]::Max(1, $text.Length)
  $uniform = $durationMs -gt 0
  if ($uniform) {
    # an even cadence: the caller asked for this exact total duration
    $base = [double]$durationMs / $length
  } else {
    $base = 1000.0 / $cps
    # a short string must still take a human moment, never a single instant
    if ($minMs -gt 0) {
      $floor = [double]$minMs / $length
      if ($floor -gt $base) { $base = $floor }
    }
  }
  $rnd = New-Object System.Random
  # , . ; : ! ? and the full-width , . ; : ! ? - ASCII codes keep this file encoding-safe
  $punctuation = @(0x2C, 0x2E, 0x3B, 0x3A, 0x21, 0x3F, 0xFF0C, 0xFF0E, 0xFF1B, 0xFF1A, 0xFF01, 0xFF1F)
  foreach ($ch in $text.ToCharArray()) {
    if ($ch -eq "`r") { continue }
    if ($ch -eq "`n") {
      [HumanInput]::VirtualKey(13, $false); Start-Sleep -Milliseconds 20; [HumanInput]::VirtualKey(13, $true)
      Start-Sleep -Milliseconds (120 + $rnd.Next(0, 90))
      continue
    }
    [HumanInput]::UnicodeChar($ch)
    if ($uniform) {
      Start-Sleep -Milliseconds ([int][Math]::Round($base))
      continue
    }
    $delay = $base * (0.55 + $rnd.NextDouble() * 0.95)
    $extra = 0
    $code = [int]$ch
    # people pause a beat at punctuation and after a word
    if ($punctuation -contains $code) { $extra = 120 + $rnd.Next(0, 210) }
    elseif ($ch -eq ' ') { $extra = 25 + $rnd.Next(0, 70) }
    Start-Sleep -Milliseconds ([int]($delay + $extra))
  }
}

function Invoke-HumanFocusType([int]$x, [int]$y, [string]$text, [double]$cps = 7.5, [int]$minMs = 0, [int]$waitMs = 1500, [int]$durationMs = 0, [int]$moveMs = 80) {
  # the pointer travels to the field in plain sight, then clicks
  Invoke-HumanClick $x $y 'left' $moveMs 1
  # a person waits for the caret to appear before the first key: the text field
  # must be under the pointer (UIA) or the pointer must show the I-beam
  $deadline = [DateTime]::UtcNow.AddMilliseconds($waitMs)
  $ready = Test-FocusIsInput
  while (-not $ready -and [HumanInput]::CursorKind() -ne 'ibeam' -and [DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 60
    $ready = Test-FocusIsInput
  }
  Start-Sleep -Milliseconds (120 + (New-Object System.Random).Next(0, 120))
  Invoke-HumanType $text $cps $minMs $durationMs
  if ($ready) { return 'input' }
  return 'unconfirmed'
}

function Write-Line($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 4
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

function Convert-Window($w) {
  if ($null -eq $w) { return $null }
  return @{
    hwnd      = [long]$w.hwnd
    pid       = [int]$w.pid
    title     = [string]$w.title
    cls       = [string]$w.cls
    visible   = [bool]$w.visible
    minimized = [bool]$w.minimized
  }
}

function Get-WindowList([string]$filter = '') {
  $items = @()
  foreach ($w in [HumanInput]::ListWindows()) {
    # 'visible' keeps only what a turn cleanup could act on: restored, visible, titled
    if ($filter -eq 'visible') {
      if (-not $w.visible -or $w.minimized) { continue }
      if ([string]::IsNullOrWhiteSpace($w.title)) { continue }
    }
    $items += (Convert-Window $w)
  }
  return $items
}

function Get-Num($value, $fallback) {
  if ($null -eq $value) { return $fallback }
  return [double]$value
}

function Get-Str($value, $fallback) {
  if ($null -eq $value) { return $fallback }
  return [string]$value
}

Write-Line @{ ok = $true; ready = $true; pid = $PID }

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim().Length -eq 0) { continue }
  $id = 0
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    switch ($req.cmd) {
      'ping' { Write-Line @{ id = $id; ok = $true } }
      'pos' { $p = Get-Cursor; Write-Line @{ id = $id; ok = $true; x = $p.x; y = $p.y } }
      'move' { Invoke-HumanMove ([int]$req.x) ([int]$req.y) ([int](Get-Num $req.ms 80)); Write-Line @{ id = $id; ok = $true } }
      'click' { Invoke-HumanClick ([int]$req.x) ([int]$req.y) (Get-Str $req.button 'left') ([int](Get-Num $req.ms 80)) ([int](Get-Num $req.count 1)); Write-Line @{ id = $id; ok = $true } }
      'type' { Invoke-HumanType (Get-Str $req.text '') (Get-Num $req.cps 7.5); Write-Line @{ id = $id; ok = $true } }
      'key' { $vk = [int]$req.vk; [HumanInput]::VirtualKey([uint16]$vk, $false); Start-Sleep -Milliseconds 25; [HumanInput]::VirtualKey([uint16]$vk, $true); Write-Line @{ id = $id; ok = $true } }
      'chord' {
        $vk = [uint16][int]$req.vk
        $mods = @()
        if ($req.mods) { foreach ($m in $req.mods) { $mods += [uint16][int]$m } }
        foreach ($m in $mods) { [HumanInput]::VirtualKey($m, $false); Start-Sleep -Milliseconds 20 }
        [HumanInput]::VirtualKey($vk, $false); Start-Sleep -Milliseconds 30; [HumanInput]::VirtualKey($vk, $true)
        foreach ($m in $mods) { [HumanInput]::VirtualKey($m, $true); Start-Sleep -Milliseconds 15 }
        Write-Line @{ id = $id; ok = $true }
      }
      'windows' { Write-Line @{ id = $id; ok = $true; windows = (Get-WindowList (Get-Str $req.filter '')) } }
      'foreground' { Write-Line @{ id = $id; ok = $true; window = (Convert-Window ([HumanInput]::Foreground())) } }
      'cursor' { Write-Line @{ id = $id; ok = $true; kind = [HumanInput]::CursorKind(); hcursor = [HumanInput]::CursorHandle() } }
      'focustype' { $kind = Invoke-HumanFocusType ([int]$req.x) ([int]$req.y) (Get-Str $req.text '') (Get-Num $req.cps 7.5) ([int](Get-Num $req.minMs 0)) ([int](Get-Num $req.waitMs 1500)) ([int](Get-Num $req.durationMs 0)) ([int](Get-Num $req.moveMs 80)); Write-Line @{ id = $id; ok = $true; cursor = $kind } }
      'activate' { $done = [HumanInput]::Activate([long]$req.hwnd); Write-Line @{ id = $id; ok = $true; done = [bool]$done } }
      'minimize' { $done = [HumanInput]::Minimize([long]$req.hwnd); Write-Line @{ id = $id; ok = $true; done = [bool]$done } }
      'close' { $done = [HumanInput]::Close([long]$req.hwnd); Write-Line @{ id = $id; ok = $true; done = [bool]$done } }
      default { Write-Line @{ id = $id; ok = $false; error = "unknown cmd: $($req.cmd)" } }
    }
  } catch {
    Write-Line @{ id = $id; ok = $false; error = $_.Exception.Message }
  }
}
