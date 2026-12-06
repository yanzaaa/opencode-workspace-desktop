$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class OrbitDesktop {
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public InputUnion data; }
    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mouse; [FieldOffset(0)] public KEYBDINPUT key; }
    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx, dy; public uint mouseData, flags, time; public IntPtr extraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extraInfo; }
    [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SendMessageTimeout(
        IntPtr window, uint message, UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint first, uint second, bool attach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr hdc, uint flags);
    [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint size; public uint time; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
    public static uint IdleMilliseconds() {
        var info = new LASTINPUTINFO { size = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
        if (!GetLastInputInfo(ref info)) return UInt32.MaxValue;
        return unchecked((uint)Environment.TickCount - info.time);
    }
    public static int[] CaptureSize(IntPtr window, uint processId) {
        RECT rect;
        if (!IsTopLevelVisible(window, processId) || IsIconic(window) || !GetWindowRect(window, out rect)) return null;
        int width = rect.right - rect.left, height = rect.bottom - rect.top;
        if (width <= 0 || height <= 0 || width > 16384 || height > 16384) return null;
        return new int[] { width, height };
    }
    public static bool PrintTo(IntPtr window, IntPtr hdc) { return PrintWindow(window, hdc, 2); }
    delegate bool EnumCallback(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumCallback callback, IntPtr data);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    public static void SetDpiAware() {
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; }
        catch (EntryPointNotFoundException) { }
        SetProcessDPIAware();
    }
    public static string WindowTitle(IntPtr window) {
        var title = new StringBuilder(160);
        GetWindowText(window, title, title.Capacity);
        return title.ToString();
    }
    public static uint WindowProcess(IntPtr window) {
        uint processId;
        GetWindowThreadProcessId(window, out processId);
        return processId;
    }
    public static IntPtr PointWindow(int x, int y) { return WindowFromPoint(new POINT { x = x, y = y }); }
    public static IntPtr RootWindow(IntPtr window) { return GetAncestor(window, 2); }
    public static string PointTitle(IntPtr window) { return WindowTitle(RootWindow(window)); }
    public static bool IsTopLevelVisible(IntPtr window, uint processId) {
        return window != IntPtr.Zero && processId != 0 && RootWindow(window) == window &&
            WindowProcess(window) == processId && IsWindowVisible(window);
    }
    public class WindowInfo {
        public long window;
        public uint processId;
        public string title;
        public int x, y, width, height;
        public bool minimized;
    }
    public static WindowInfo[] Windows() {
        var windows = new List<WindowInfo>();
        EnumWindows((window, data) => {
            if (windows.Count >= 100) return false;
            string title = WindowTitle(window);
            RECT rect;
            if (!IsWindowVisible(window) || String.IsNullOrWhiteSpace(title) || !GetWindowRect(window, out rect)) return true;
            windows.Add(new WindowInfo { window = window.ToInt64(), processId = WindowProcess(window), title = title,
                x = rect.left, y = rect.top, width = rect.right - rect.left, height = rect.bottom - rect.top,
                minimized = IsIconic(window) });
            return true;
        }, IntPtr.Zero);
        return windows.ToArray();
    }
    public static bool FocusVisible(IntPtr window, uint processId) {
        if (!IsTopLevelVisible(window, processId)) return false;
        if (IsIconic(window)) ShowWindow(window, 9);
        return Focus(window, processId);
    }
    public static bool SamePoint(int x, int y, IntPtr window, uint processId) {
        return window != IntPtr.Zero && processId != 0 && PointWindow(x, y) == window && WindowProcess(window) == processId;
    }
    public static bool RestorePoint(int x, int y, IntPtr window, uint processId, IntPtr root, uint rootProcessId) {
        if (SamePoint(x, y, window, processId)) return true;
        return Focus(root, rootProcessId) && SamePoint(x, y, window, processId);
    }
    static bool ConfirmForeground(IntPtr window, uint processId) {
        UIntPtr result;
        if (SendMessageTimeout(window, 0, UIntPtr.Zero, IntPtr.Zero, 2, 1000, out result) == IntPtr.Zero)
            return false;
        return GetForegroundWindow() == window && WindowProcess(window) == processId;
    }
    public static bool Focus(IntPtr window, uint processId) {
        if (window == IntPtr.Zero || processId == 0 || WindowProcess(window) != processId) return false;
        if (GetForegroundWindow() == window) return true;
        if (SetForegroundWindow(window)) return ConfirmForeground(window, processId);
        uint ignored;
        uint foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), out ignored);
        uint currentThread = GetCurrentThreadId();
        if (foregroundThread == 0 || foregroundThread == currentThread ||
            !AttachThreadInput(currentThread, foregroundThread, true)) return false;
        bool requested;
        try { requested = SetForegroundWindow(window); }
        finally { AttachThreadInput(currentThread, foregroundThread, false); }
        return requested && ConfirmForeground(window, processId);
    }
    static void Send(INPUT input) {
        if (SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT))) != 1)
            throw new InvalidOperationException("Windows refused input; the target may be elevated or unavailable.");
    }
    static void Key(ushort key, ushort scan, uint flags) {
        Send(new INPUT { type = 1, data = new InputUnion { key = new KEYBDINPUT { vk = key, scan = scan, flags = flags } } });
    }
    static void Mouse(uint flags, uint data = 0) {
        Send(new INPUT { type = 0, data = new InputUnion { mouse = new MOUSEINPUT { flags = flags, mouseData = data } } });
    }
    public static POINT CursorWaypoint(int startX, int startY, int endX, int endY, int step, int steps) {
        if (steps <= 0 || step < 0 || step > steps) throw new ArgumentOutOfRangeException("step");
        double t = (double)step / steps;
        double progress = t * t * (3 - 2 * t);
        return new POINT { x = (int)Math.Round(startX + ((double)endX - startX) * progress),
            y = (int)Math.Round(startY + ((double)endY - startY) * progress) };
    }
    static POINT CursorPosition() {
        POINT point;
        if (!GetCursorPos(out point)) throw new InvalidOperationException("Could not read the cursor position.");
        return point;
    }
    static void CheckCursor(POINT expected) {
        POINT current = CursorPosition();
        if (current.x != expected.x || current.y != expected.y)
            throw new InvalidOperationException("The cursor moved during the action. Inspect the screen and try again.");
    }
    public static void MoveTo(int x, int y, bool animate) {
        if (!animate) { Move(x, y); return; }
        POINT start = CursorPosition();
        POINT last = start;
        if (start.x == x && start.y == y) return;
        for (int step = 1; step <= 12; step++) {
            CheckCursor(last);
            POINT next = CursorWaypoint(start.x, start.y, x, y, step, 12);
            Move(next.x, next.y);
            CheckCursor(next);
            last = next;
            if (step < 12) Thread.Sleep(12);
        }
        if (last.x != x || last.y != y)
            throw new InvalidOperationException("Could not move the cursor to the requested point.");
    }
    static void RequirePoint(int x, int y, IntPtr window, uint processId) {
        CheckCursor(new POINT { x = x, y = y });
        if (!SamePoint(x, y, window, processId))
            throw new InvalidOperationException("The target at these coordinates changed or is covered. Inspect the screen and try again.");
    }
    public static void Click(int x, int y, bool right, int count, IntPtr window, uint processId, bool animate) {
        MoveTo(x, y, animate);
        for (int i = 0; i < count; i++) {
            RequirePoint(x, y, window, processId);
            Mouse(right ? 0x8u : 0x2u);
            Mouse(right ? 0x10u : 0x4u);
            if (i + 1 < count) Thread.Sleep(100);
        }
    }
    public static void Move(int x, int y) {
        if (!SetCursorPos(x, y)) throw new InvalidOperationException("Could not move the cursor.");
    }
    public static void Drag(int x, int y, int endX, int endY, IntPtr window, uint processId, bool animate) {
        MoveTo(x, y, animate);
        RequirePoint(x, y, window, processId);
        Mouse(0x2);
        try {
            POINT last = new POINT { x = x, y = y };
            for (int i = 1; i <= 20; i++) {
                CheckCursor(last);
                POINT next = new POINT { x = x + (endX - x) * i / 20, y = y + (endY - y) * i / 20 };
                Move(next.x, next.y);
                CheckCursor(next);
                last = next;
                Thread.Sleep(10);
            }
        } finally { Mouse(0x4); }
    }
    public static void Scroll(int x, int y, int amount, IntPtr window, uint processId, bool animate) {
        MoveTo(x, y, animate);
        RequirePoint(x, y, window, processId);
        Mouse(0x0800, unchecked((uint)amount));
    }
    static void RequireForeground(IntPtr window, uint processId) {
        if (GetForegroundWindow() != window || WindowProcess(window) != processId)
            throw new InvalidOperationException("The target window lost focus. Input was stopped; check the target before retrying.");
    }
    public static void TypeText(string text, IntPtr window, uint processId, bool animate) {
        for (int i = 0; i < text.Length; i++) {
            char c = text[i];
            RequireForeground(window, processId);
            if (c == '\n') { Key(0x0d, 0, 0); Key(0x0d, 0, 2); }
            else if (c == '\t') { Key(0x09, 0, 0); Key(0x09, 0, 2); }
            else { Key(0, c, 4); Key(0, c, 6); }
            if (animate && i + 1 < text.Length && !(Char.IsHighSurrogate(c) && Char.IsLowSurrogate(text[i + 1])))
                Thread.Sleep(16);
        }
    }
    public static void Shortcut(ushort key, ushort[] modifiers, IntPtr window, uint processId) {
        int pressed = 0;
        try {
            foreach (ushort modifier in modifiers) {
                RequireForeground(window, processId);
                Key(modifier, 0, 0); pressed++;
            }
            RequireForeground(window, processId);
            uint extended = (key >= 0x21 && key <= 0x28) || key == 0x2d || key == 0x2e ? 1u : 0u;
            Key(key, 0, extended);
            Key(key, 0, extended | 2);
        } finally {
            for (int i = pressed - 1; i >= 0; i--) Key(modifiers[i], 0, 2);
        }
    }
}
'@
[OrbitDesktop]::SetDpiAware()

function Assert-OnScreen($x, $y) {
    foreach ($screen in [System.Windows.Forms.Screen]::AllScreens) {
        if ($screen.Bounds.Contains([int]$x, [int]$y)) { return }
    }
    throw 'The requested coordinates are not on an active display.'
}

function Get-AccessibleTarget($request) {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $window = [IntPtr]$request.window
    if (-not [OrbitDesktop]::IsTopLevelVisible($window, [uint32]$request.processId)) {
        throw 'The target window is no longer available.'
    }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($window)
    if (-not $root) { throw 'The target window is unavailable.' }
    $elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $wanted = [string]::Join(',', [int[]]$request.runtimeId)
    $target = $null
    foreach ($element in $elements) {
        try {
            if ([string]::Join(',', [int[]]$element.GetRuntimeId()) -eq $wanted) {
                $target = $element
                break
            }
        } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
    }
    if (-not $target) { throw 'The target field is no longer available. Inspect the window and try again.' }
    $current = $target.Current
    if ($current.IsPassword -or $current.IsOffscreen -or -not $current.IsEnabled -or
        [string]::IsNullOrWhiteSpace($current.Name)) {
        throw 'The target is not a visible, enabled, named, non-password element.'
    }
    if (-not [OrbitDesktop]::IsTopLevelVisible($window, [uint32]$request.processId)) {
        throw 'The target window is no longer available.'
    }
    return @{ name = $current.Name; type = $current.ControlType; element = $target }
}

function Get-EditableField($request) {
    $target = Get-AccessibleTarget $request
    if ($target.type -ne [System.Windows.Automation.ControlType]::Edit) {
        throw 'The target is not an editable text field.'
    }
    $pattern = $target.element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    if ($pattern.Current.IsReadOnly) { throw 'The target text field is read-only.' }
    $hasher = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes([string]$pattern.Current.Value)
        $hash = [BitConverter]::ToString($hasher.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()
    } finally { $hasher.Dispose() }
    return @{ name = $target.name; pattern = $pattern; valueHash = $hash }
}

function Get-InvokableElement($request) {
    $target = Get-AccessibleTarget $request
    if ($target.type -notin @([System.Windows.Automation.ControlType]::Button,
        [System.Windows.Automation.ControlType]::Hyperlink, [System.Windows.Automation.ControlType]::MenuItem)) {
        throw 'The target is not an invokable button, link or menu item.'
    }
    $pattern = $target.element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    return @{ name = $target.name; pattern = $pattern }
}

function Test-UserIdle {
    # Physical input shares one cursor and keyboard with the person at the computer, so wait briefly for a pause.
    $deadline = [DateTime]::UtcNow.AddSeconds(8)
    while ([OrbitDesktop]::IdleMilliseconds() -lt 1500) {
        if ([DateTime]::UtcNow -gt $deadline) { return $false }
        Start-Sleep -Milliseconds 100
    }
    return $true
}
$busyMessage = 'Someone is actively using the mouse or keyboard, so physical input was not sent. Use inspect_window with invoke_element or set_text_field, scroll_window, capture_window, or the Playwright browser, which work without the cursor, or try again shortly.'

try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $userBusy = $request.action -in @('click', 'move', 'drag', 'scroll', 'type', 'key') -and -not (Test-UserIdle)
    if ($userBusy -and $request.action -ne 'click') { throw $busyMessage }
    switch ($request.action) {
        'foreground' {
            $window = [OrbitDesktop]::GetForegroundWindow()
            @{ window = $window.ToInt64(); processId = [OrbitDesktop]::WindowProcess($window);
               title = [OrbitDesktop]::WindowTitle($window) } | ConvertTo-Json -Compress
        }
        'window_target' {
            $window = [IntPtr]$request.window
            if (-not [OrbitDesktop]::IsTopLevelVisible($window, [uint32]$request.processId)) {
                throw 'The target window is no longer available.'
            }
            @{ window = $window.ToInt64(); processId = [OrbitDesktop]::WindowProcess($window);
               title = [OrbitDesktop]::WindowTitle($window) } | ConvertTo-Json -Compress
        }
        'windows' {
            $windows = @([OrbitDesktop]::Windows())
            @{ windows = $windows; truncated = ($windows.Count -ge 100) } | ConvertTo-Json -Compress -Depth 4
        }
        'focus' {
            if (-not [OrbitDesktop]::FocusVisible([IntPtr]$request.window, [uint32]$request.processId)) {
                throw 'Could not focus the target window. Click it manually and try again.'
            }
            '{}'
        }
        'point_target' {
            Assert-OnScreen $request.x $request.y
            $window = [OrbitDesktop]::PointWindow($request.x, $request.y)
            $root = [OrbitDesktop]::RootWindow($window)
            @{ window = $window.ToInt64(); processId = [OrbitDesktop]::WindowProcess($window);
               rootWindow = $root.ToInt64(); rootProcessId = [OrbitDesktop]::WindowProcess($root);
               title = [OrbitDesktop]::PointTitle($window) } | ConvertTo-Json -Compress
        }
        'point_element_target' {
            Assert-OnScreen $request.x $request.y
            if (-not [OrbitDesktop]::SamePoint($request.x, $request.y, [IntPtr]$request.window, [uint32]$request.processId) -or
                [OrbitDesktop]::RootWindow([IntPtr]$request.window) -ne [IntPtr]$request.rootWindow -or
                -not [OrbitDesktop]::IsTopLevelVisible([IntPtr]$request.rootWindow, [uint32]$request.rootProcessId)) {
                throw 'The target at these coordinates changed. Inspect the screen and try again.'
            }
            Add-Type -AssemblyName UIAutomationClient
            Add-Type -AssemblyName UIAutomationTypes
            Add-Type -AssemblyName WindowsBase
            $point = New-Object System.Windows.Point([double]$request.x, [double]$request.y)
            $element = [System.Windows.Automation.AutomationElement]::FromPoint($point)
            $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$request.rootWindow)
            if (-not $root) { throw 'The target window is unavailable.' }
            $rootId = [string]::Join(',', [int[]]$root.GetRuntimeId())
            $runtime = $null
            for ($depth = 0; $element -and $depth -lt 32; $depth++) {
                if ([string]::Join(',', [int[]]$element.GetRuntimeId()) -eq $rootId) { break }
                $current = $element.Current
                if ($current.ControlType -in @([System.Windows.Automation.ControlType]::Button,
                    [System.Windows.Automation.ControlType]::Hyperlink, [System.Windows.Automation.ControlType]::MenuItem)) {
                    if ($current.BoundingRectangle.IsEmpty -or -not $current.BoundingRectangle.Contains($point)) {
                        throw 'The accessible element does not contain the requested point.'
                    }
                    if ($request.optional) {
                        $pattern = $null
                        if ($current.IsPassword -or $current.IsOffscreen -or -not $current.IsEnabled -or
                            [string]::IsNullOrWhiteSpace($current.Name) -or $current.Name.Length -gt 300 -or
                            -not $element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
                            break
                        }
                    }
                    $runtime = @($element.GetRuntimeId())
                    break
                }
                $element = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($element)
            }
            if (-not $runtime) {
                if (-not $request.optional) { throw 'No supported accessible button, link or menu item exists at these coordinates.' }
                @{ supported = $false } | ConvertTo-Json -Compress
            } else {
                $candidate = Get-InvokableElement @{ window = $request.rootWindow; processId = $request.rootProcessId; runtimeId = $runtime }
                if (-not [OrbitDesktop]::SamePoint($request.x, $request.y, [IntPtr]$request.window, [uint32]$request.processId)) {
                    throw 'The target at these coordinates changed. Inspect the screen and try again.'
                }
                @{ supported = $true; name = $candidate.name; runtimeId = $runtime } | ConvertTo-Json -Compress -Depth 4
            }
        }
        'capture_window' {
            $size = [OrbitDesktop]::CaptureSize([IntPtr]$request.window, [uint32]$request.processId)
            if ($null -eq $size) { throw 'The window is unavailable, minimized, or cannot be captured.' }
            $bitmap = New-Object System.Drawing.Bitmap($size[0], $size[1])
            $stream = New-Object System.IO.MemoryStream
            try {
                $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
                $hdc = $graphics.GetHdc()
                try { $printed = [OrbitDesktop]::PrintTo([IntPtr]$request.window, $hdc) }
                finally { $graphics.ReleaseHdc($hdc); $graphics.Dispose() }
                if (-not $printed) { throw 'The window could not be captured.' }
                $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
                @{ width = $bitmap.Width; height = $bitmap.Height;
                   image = [Convert]::ToBase64String($stream.ToArray()) } | ConvertTo-Json -Compress
            } finally { $stream.Dispose(); $bitmap.Dispose() }
        }
        'capture' {
            $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
            $bitmap = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
            $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
            $stream = New-Object System.IO.MemoryStream
            try {
                $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bounds.Size)
                $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
                @{ x = $bounds.Left; y = $bounds.Top; width = $bounds.Width; height = $bounds.Height;
                   image = [Convert]::ToBase64String($stream.ToArray()) } | ConvertTo-Json -Compress
            } finally { $stream.Dispose(); $graphics.Dispose(); $bitmap.Dispose() }
        }
        'click' {
            Assert-OnScreen $request.x $request.y
            if ($userBusy -or -not [OrbitDesktop]::RestorePoint($request.x, $request.y, [IntPtr]$request.window, [uint32]$request.processId, [IntPtr]$request.rootWindow, [uint32]$request.rootProcessId)) {
                if ($request.fallbackRuntimeId) {
                    $element = Get-InvokableElement @{ window = $request.rootWindow; processId = $request.rootProcessId; runtimeId = $request.fallbackRuntimeId }
                    if ($element.name -cne $request.fallbackName) {
                        throw 'The target element changed. Inspect the window and try again.'
                    }
                    $element.pattern.Invoke()
                    '{"method":"accessibility"}'
                    break
                }
                if ($userBusy) { throw $busyMessage }
                throw 'The target at these coordinates changed or is covered. Bring it to the front, inspect the screen, and try again. For accessible buttons or links, use inspect_window and invoke_element instead.'
            }
            [OrbitDesktop]::Click($request.x, $request.y, ($request.button -eq 'right'), $request.count,
                [IntPtr]$request.window, [uint32]$request.processId, [bool]$request.animate)
            '{"method":"mouse"}'
        }
        'move' { Assert-OnScreen $request.x $request.y; [OrbitDesktop]::MoveTo($request.x, $request.y, [bool]$request.animate); '{}' }
        'drag' {
            Assert-OnScreen $request.x $request.y
            Assert-OnScreen $request.endX $request.endY
            if (-not [OrbitDesktop]::RestorePoint($request.x, $request.y, [IntPtr]$request.window, [uint32]$request.processId, [IntPtr]$request.rootWindow, [uint32]$request.rootProcessId)) {
                throw 'The target at these coordinates changed or is covered. Bring it to the front, inspect the screen, and try again.'
            }
            [OrbitDesktop]::Drag($request.x, $request.y, $request.endX, $request.endY,
                [IntPtr]$request.window, [uint32]$request.processId, [bool]$request.animate)
            '{}'
        }
        'scroll' {
            Assert-OnScreen $request.x $request.y
            if (-not [OrbitDesktop]::RestorePoint($request.x, $request.y, [IntPtr]$request.window, [uint32]$request.processId, [IntPtr]$request.rootWindow, [uint32]$request.rootProcessId)) {
                throw 'The target at these coordinates changed or is covered. Bring it to the front, inspect the screen, and try again.'
            }
            [OrbitDesktop]::Scroll($request.x, $request.y, $request.amount,
                [IntPtr]$request.window, [uint32]$request.processId, [bool]$request.animate)
            '{}'
        }
        'inspect' {
            Add-Type -AssemblyName UIAutomationClient
            Add-Type -AssemblyName UIAutomationTypes
            if ($request.processId -eq 0 -or [OrbitDesktop]::WindowProcess([IntPtr]$request.window) -ne $request.processId) {
                throw 'The target window is no longer available.'
            }
            $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$request.window)
            if (-not $root) { throw 'The target window is unavailable.' }
            $elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
            $results = New-Object System.Collections.Generic.List[object]
            $truncated = $false
            foreach ($element in $elements) {
                try {
                    $current = $element.Current
                    if ($current.IsPassword -or $current.IsOffscreen -or [string]::IsNullOrWhiteSpace($current.Name)) { continue }
                    if ($request.nameContains -and $current.Name.IndexOf([string]$request.nameContains, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
                    $rect = $current.BoundingRectangle
                    if ($rect.IsEmpty) { continue }
                    if ($results.Count -ge 300) { $truncated = $true; break }
                    $results.Add(@{ name = $current.Name.Substring(0, [Math]::Min(300, $current.Name.Length));
                        type = $current.ControlType.ProgrammaticName; x = [int]$rect.X; y = [int]$rect.Y;
                        width = [int]$rect.Width; height = [int]$rect.Height;
                        runtimeId = @($element.GetRuntimeId()) })
                } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
            }
            @{ elements = @($results.ToArray()); truncated = $truncated } | ConvertTo-Json -Compress -Depth 4
        }
        'scroll_window' {
            Add-Type -AssemblyName UIAutomationClient
            Add-Type -AssemblyName UIAutomationTypes
            if (-not [OrbitDesktop]::IsTopLevelVisible([IntPtr]$request.window, [uint32]$request.processId)) {
                throw 'The target window is no longer available.'
            }
            $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$request.window)
            $condition = New-Object System.Windows.Automation.PropertyCondition(
                [System.Windows.Automation.AutomationElement]::IsScrollPatternAvailableProperty, $true)
            $horizontal = [bool]$request.horizontal
            $best = $null; $bestArea = -1
            foreach ($element in $root.FindAll([System.Windows.Automation.TreeScope]::Subtree, $condition)) {
                try {
                    $current = $element.Current
                    if ($current.IsOffscreen) { continue }
                    $pattern = $element.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern)
                    $scrollable = if ($horizontal) { $pattern.Current.HorizontallyScrollable } else { $pattern.Current.VerticallyScrollable }
                    if (-not $scrollable) { continue }
                    if ($request.nameContains -and ([string]$current.Name).IndexOf([string]$request.nameContains, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
                    $area = $current.BoundingRectangle.Width * $current.BoundingRectangle.Height
                    if ($area -gt $bestArea) { $best = @{ element = $element; pattern = $pattern; name = [string]$current.Name }; $bestArea = $area }
                } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
            }
            if (-not $best) { throw 'No scrollable area was found in this window. Use the scroll tool when no one is using the mouse.' }
            $backward = [int]$request.amount -gt 0
            $step = if ($backward) { [System.Windows.Automation.ScrollAmount]::LargeDecrement } else { [System.Windows.Automation.ScrollAmount]::LargeIncrement }
            $percentProperty = if ($horizontal) { 'HorizontalScrollPercent' } else { 'VerticalScrollPercent' }
            $percent = $best.pattern.Current.$percentProperty
            for ($i = 0; $i -lt [Math]::Abs([int]$request.amount); $i++) {
                if (($backward -and $percent -le 0) -or (-not $backward -and $percent -ge 100)) { break }
                $previous = $percent
                if ($horizontal) { $best.pattern.Scroll($step, [System.Windows.Automation.ScrollAmount]::NoAmount) }
                else { $best.pattern.Scroll([System.Windows.Automation.ScrollAmount]::NoAmount, $step) }
                # Chromium can report the old position until its renderer applies the scroll.
                $wait = [System.Diagnostics.Stopwatch]::StartNew()
                do {
                    $percent = $best.pattern.Current.$percentProperty
                    if ($percent -ne $previous) { break }
                    Start-Sleep -Milliseconds 40
                } while ($wait.ElapsedMilliseconds -lt 1000)
                if ($percent -eq $previous) { throw 'The scroll area did not report movement. Inspect the window before retrying.' }
            }
            @{ name = $best.name.Substring(0, [Math]::Min(300, $best.name.Length)); percent = [Math]::Round([double]$percent, 1) } | ConvertTo-Json -Compress
        }
        'field_target' {
            $field = Get-EditableField $request
            @{ name = $field.name; valueHash = $field.valueHash } | ConvertTo-Json -Compress
        }
        'set_value' {
            $field = Get-EditableField $request
            if ($field.name -cne $request.elementName -or $field.valueHash -cne $request.valueHash) {
                throw 'The target field changed. Inspect the window and try again.'
            }
            $text = [string]$request.text
            $field.pattern.SetValue($text)
            # Chromium applies UI Automation value changes asynchronously.
            $deadline = [DateTime]::UtcNow.AddSeconds(3)
            while ([string]$field.pattern.Current.Value -cne $text) {
                if ([DateTime]::UtcNow -gt $deadline) { throw 'The target field did not accept the new value.' }
                Start-Sleep -Milliseconds 50
            }
            '{}'
        }
        'element_target' {
            $element = Get-InvokableElement $request
            @{ name = $element.name } | ConvertTo-Json -Compress
        }
        'invoke' {
            $element = Get-InvokableElement $request
            if ($element.name -cne $request.elementName) {
                throw 'The target element changed. Inspect the window and try again.'
            }
            $element.pattern.Invoke()
            '{}'
        }
        'type' {
            if (-not [OrbitDesktop]::FocusVisible([IntPtr]$request.window, [uint32]$request.processId)) {
                throw 'Could not restore the target window. Click the target and try again.'
            }
            [OrbitDesktop]::TypeText($request.text, [IntPtr]$request.window, [uint32]$request.processId, [bool]$request.animate)
            '{}'
        }
        'key' {
            if (-not [OrbitDesktop]::FocusVisible([IntPtr]$request.window, [uint32]$request.processId)) {
                throw 'Could not restore the target window. Click the target and try again.'
            }
            [OrbitDesktop]::Shortcut([uint16]$request.keyCode, [uint16[]]$request.modifierCodes, [IntPtr]$request.window, [uint32]$request.processId)
            '{}'
        }
        default { throw 'Unsupported desktop action.' }
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
