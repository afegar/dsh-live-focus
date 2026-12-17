# A small popup that shows code being written, character by character.
# Used by dsh-live-focus so an edit is visible instead of happening silently.
#   powershell.exe -STA -NoProfile -WindowStyle Hidden -File show-code.ps1 -B64 <base64> -Title "..." -Cps 20
param(
  [Parameter(Mandatory = $true)][string]$B64,
  [string]$Title = 'dsh-live-focus - code',
  [double]$Cps = 20,
  [int]$Width = 820,
  [int]$Height = 560
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WinShow {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
'@
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$script:text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($B64))
$script:index = 0
if ($Cps -le 0) { $Cps = 20 }

$form = New-Object System.Windows.Forms.Form
$form.Text = $Title
$form.Width = $Width
$form.Height = $Height
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$form.BackColor = [System.Drawing.Color]::FromArgb(28, 28, 30)

$bar = New-Object System.Windows.Forms.Label
$bar.Dock = 'Top'
$bar.Height = 26
$bar.BackColor = [System.Drawing.Color]::FromArgb(40, 40, 44)
$bar.ForeColor = [System.Drawing.Color]::FromArgb(180, 180, 186)
$bar.Font = New-Object System.Drawing.Font('Segoe UI', 9)
$bar.Text = "  dsh-live-focus  |  editing at $Cps chars/s"
$form.Controls.Add($bar)

$box = New-Object System.Windows.Forms.RichTextBox
$box.Dock = 'Fill'
$box.ReadOnly = $true
$box.BorderStyle = 'None'
$box.BackColor = [System.Drawing.Color]::FromArgb(28, 28, 30)
$box.ForeColor = [System.Drawing.Color]::FromArgb(224, 224, 224)
$box.Font = New-Object System.Drawing.Font('Consolas', 11)
$box.HideSelection = $false
$box.DetectUrls = $false
$box.WordWrap = $false
$form.Controls.Add($box)
$box.BringToFront()

$timer = New-Object System.Windows.Forms.Timer
$interval = [Math]::Max(5, [int](1000 / $Cps))
$timer.Interval = $interval
$timer.Add_Tick({
  if ($script:index -ge $script:text.Length) { $timer.Stop(); return }
  $box.AppendText($script:text.Substring($script:index, 1))
  $box.SelectionStart = $box.TextLength
  $box.ScrollToCaret()
  $script:index += 1
})

$form.Add_Shown({
  try {
    [void][WinShow]::ShowWindow($form.Handle, 5)
    [void][WinShow]::SetForegroundWindow($form.Handle)
  } catch { }
  $box.Focus()
  $timer.Start()
})

[void]$form.ShowDialog()
