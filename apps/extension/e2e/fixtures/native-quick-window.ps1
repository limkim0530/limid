param([Parameter(Mandatory=$true)][string]$ProfilePath,[Parameter(Mandatory=$true)][string]$Title,[ValidateSet('Inspect','Minimize','Restore')][string]$Action)
$ErrorActionPreference = 'Stop'
$nativeWorkspace = [IO.Path]::GetFullPath((Get-Location).Path)
$nativeProfile = [IO.Path]::GetFullPath($ProfilePath)
if (-not $nativeProfile.StartsWith($nativeWorkspace + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -or -not $nativeProfile.Contains('native-activity')) { throw 'Profile must be this task owned workspace profile' }
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class NativeWindow {
 public delegate bool EnumProc(IntPtr h, IntPtr p);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr p);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder title, int size);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int command);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
$nativeBrowsers = @(Get-CimInstance Win32_Process -Filter "name = 'chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($nativeProfile) -and -not $_.CommandLine.Contains('--type=') })
if ($nativeBrowsers.Count -ne 1) { throw 'Expected exactly one owned Chrome browser process' }
$nativeBrowserId = [uint32]$nativeBrowsers[0].ProcessId
$nativeWindows = [System.Collections.Generic.List[object]]::new()
$nativeCallback = [NativeWindow+EnumProc]{ param($nativeHandle,$nativeUnused)
    $nativeWindowPid = [uint32]0
    [void][NativeWindow]::GetWindowThreadProcessId($nativeHandle,[ref]$nativeWindowPid)
    if ($nativeWindowPid -eq $nativeBrowserId) {
        $nativeName = [Text.StringBuilder]::new(1024)
        [void][NativeWindow]::GetWindowText($nativeHandle,$nativeName,$nativeName.Capacity)
        if ($nativeName.ToString().Contains($Title)) { $nativeWindows.Add([PSCustomObject]@{ Handle=$nativeHandle; Title=$nativeName.ToString() }) }
    }
    return $true
}
[void][NativeWindow]::EnumWindows($nativeCallback,[IntPtr]::Zero)
if ($nativeWindows.Count -ne 1) { throw 'Expected exactly one owned Chrome window with the known Page title' }
$nativeTarget = $nativeWindows[0]
if ($Action -eq 'Minimize') { [void][NativeWindow]::ShowWindow($nativeTarget.Handle,6) }
elseif ($Action -eq 'Restore') { [void][NativeWindow]::ShowWindow($nativeTarget.Handle,9) }
$nativeForeground = [NativeWindow]::GetForegroundWindow()
$nativeForegroundPid = [uint32]0
[void][NativeWindow]::GetWindowThreadProcessId($nativeForeground,[ref]$nativeForegroundPid)
[PSCustomObject]@{ action=$Action; pid=$nativeBrowserId; hwnd=$nativeTarget.Handle.ToInt64(); title=$nativeTarget.Title; visible=[NativeWindow]::IsWindowVisible($nativeTarget.Handle); iconic=[NativeWindow]::IsIconic($nativeTarget.Handle); foreground=($nativeForeground -eq $nativeTarget.Handle); foregroundPid=$nativeForegroundPid; profileVerified=$true } | ConvertTo-Json -Compress
