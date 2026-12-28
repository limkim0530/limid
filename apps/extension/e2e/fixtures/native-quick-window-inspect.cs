using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

public static class NativeWindowInspection {
    public delegate bool EnumProc(IntPtr handle, IntPtr parameter);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr parameter);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr handle, StringBuilder title, int size);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr handle);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();

    public static int Main(string[] args) {
        try {
            if (args.Length != 3) throw new Exception("Expected owned profile, Page title and browser PID");
            string profile = Path.GetFullPath(args[0]), title = args[1];
            string workspace = Path.GetFullPath(Environment.CurrentDirectory) + Path.DirectorySeparatorChar;
            if (!profile.StartsWith(workspace, StringComparison.OrdinalIgnoreCase) || !profile.Contains("native-activity")) throw new Exception("Profile must be this task owned workspace profile");
            if (!title.StartsWith("Limid-native-", StringComparison.Ordinal)) throw new Exception("Unregistered native window title");
            uint browserPid;
            if (!uint.TryParse(args[2], NumberStyles.None, CultureInfo.InvariantCulture, out browserPid) || browserPid == 0) throw new Exception("Invalid owned browser PID");
            using (var process = new ManagementObject("Win32_Process.Handle='" + browserPid.ToString(CultureInfo.InvariantCulture) + "'")) {
                process.Get();
                string commandLine = process["CommandLine"] as string, name = process["Name"] as string;
                if (!string.Equals(name, "chrome.exe", StringComparison.OrdinalIgnoreCase) || commandLine == null || !commandLine.Contains(profile) || commandLine.Contains("--type=")) throw new Exception("Native browser PID did not match the owned profile");
            }
            var windows = new List<IntPtr>();
            EnumProc callback = delegate(IntPtr handle, IntPtr parameter) {
                uint pid;
                GetWindowThreadProcessId(handle, out pid);
                if (pid == browserPid) {
                    var name = new StringBuilder(1024);
                    GetWindowText(handle, name, name.Capacity);
                    if (name.ToString().Contains(title)) windows.Add(handle);
                }
                return true;
            };
            EnumWindows(callback, IntPtr.Zero);
            if (windows.Count != 1) throw new Exception("Expected exactly one owned Chrome window with the known Page title");
            IntPtr target = windows[0];
            var windowTitle = new StringBuilder(1024);
            GetWindowText(target, windowTitle, windowTitle.Capacity);
            IntPtr foreground = GetForegroundWindow();
            uint foregroundPid;
            GetWindowThreadProcessId(foreground, out foregroundPid);
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.WriteLine(new JavaScriptSerializer().Serialize(new {
                action = "Inspect", pid = browserPid, hwnd = target.ToInt64(), title = windowTitle.ToString(),
                visible = IsWindowVisible(target), iconic = IsIconic(target), foreground = foreground == target, foregroundPid, profileVerified = true
            }));
            return 0;
        } catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }
}
