$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class TestDpi {
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(System.IntPtr value);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(System.IntPtr value);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr window, out RECT rect);
    [DllImport("user32.dll")] public static extern bool MoveWindow(System.IntPtr window, int x, int y, int width, int height, bool repaint);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr window);
    [DllImport("user32.dll")] public static extern System.IntPtr WindowFromPoint(POINT point);
    public static void Focus(System.IntPtr window) {
        SetForegroundWindow(window);
    }
}
'@
[void][TestDpi]::SetProcessDpiAwarenessContext([IntPtr](-4))
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Orbit isolated control test'
$form.Size = New-Object System.Drawing.Size(440, 180)
$form.StartPosition = 'Manual'
$form.TopMost = $true
$textbox = New-Object System.Windows.Forms.TextBox
$textbox.Location = New-Object System.Drawing.Point(20, 20)
$textbox.Width = 380
$button = New-Object System.Windows.Forms.Button
$button.Text = 'Finish'
$button.Location = New-Object System.Drawing.Point(20, 60)
$form.Controls.Add($textbox)
$form.Controls.Add($button)
$form.AcceptButton = $button
$button.Add_Click({
    @{ event = 'completed'; text = $textbox.Text } | ConvertTo-Json -Compress | ForEach-Object { [Console]::WriteLine($_) }
    $form.Close()
})
$form.Add_Shown({
    $form.WindowState = [System.Windows.Forms.FormWindowState]::Normal
    $work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $form.SetBounds($work.Left + [int](($work.Width - 440) / 2),
        $work.Top + [int](($work.Height - 180) / 2), 440, 180)
    $form.Activate()
    [TestDpi]::Focus($form.Handle)
    $textbox.Focus() | Out-Null
    $timer = New-Object System.Windows.Forms.Timer
    $timer.Interval = 750
    $timer.Add_Tick({
        $timer.Stop()
        $work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        $positions = @(
            @(($work.Left + 20), ($work.Top + 20)),
            @(($work.Right - $form.Width - 20), ($work.Top + 20)),
            @(($work.Left + 20), ($work.Bottom - $form.Height - 20)),
            @(($work.Right - $form.Width - 20), ($work.Bottom - $form.Height - 20))
        )
        foreach ($candidate in $positions) {
            $form.SetBounds([int]$candidate[0], [int]$candidate[1], 440, 180)
            [void][TestDpi]::MoveWindow($form.Handle, [int]$candidate[0], [int]$candidate[1], 440, 180, $true)
            $point = $textbox.PointToScreen((New-Object System.Drawing.Point(20, 10)))
            $position = New-Object TestDpi+POINT
            $position.x = $point.X
            $position.y = $point.Y
            if ([TestDpi]::WindowFromPoint($position) -eq $textbox.Handle) { break }
        }
        $rect = New-Object TestDpi+RECT
        [void][TestDpi]::GetWindowRect($textbox.Handle, [ref]$rect)
        $formRect = New-Object TestDpi+RECT
        [void][TestDpi]::GetWindowRect($form.Handle, [ref]$formRect)
        @{ event = 'ready'; window = $form.Handle.ToInt64(); processId = $PID;
           x = $point.X; y = $point.Y; targetWindow = $textbox.Handle.ToInt64();
           left = $rect.left; top = $rect.top; right = $rect.right; bottom = $rect.bottom;
           formLeft = $formRect.left; formTop = $formRect.top; formRight = $formRect.right;
           formBottom = $formRect.bottom; visible = [TestDpi]::IsWindowVisible($form.Handle);
           pointWindow = [TestDpi]::WindowFromPoint($position).ToInt64() } | ConvertTo-Json -Compress | ForEach-Object { [Console]::WriteLine($_) }
        $timer.Dispose()
    }.GetNewClosure())
    $timer.Start()
})
[void]$form.ShowDialog()
