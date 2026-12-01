$ErrorActionPreference = 'Stop'

Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class JarvisHoldControlHook
{
    private const int WhKeyboardLl = 13;
    private const int WmKeyDown = 0x0100;
    private const int WmKeyUp = 0x0101;
    private const int WmSysKeyDown = 0x0104;
    private const int WmSysKeyUp = 0x0105;
    private const int HoldDelayMs = 350;

    private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);
    private static readonly object Sync = new object();
    private static IntPtr hookId = IntPtr.Zero;
    private static LowLevelKeyboardProc hookProc;
    private static System.Threading.Timer holdTimer;
    private static bool controlDown;
    private static bool chordDetected;
    private static bool recording;
    private static int activeControl;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc callback, IntPtr module, uint threadId);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")]
    private static extern IntPtr CallNextHookEx(IntPtr hook, int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetModuleHandle(string moduleName);

    public static void Run()
    {
        try
        {
            holdTimer = new System.Threading.Timer(OnHoldElapsed, null, Timeout.Infinite, Timeout.Infinite);
            hookProc = HookCallback;
            using (Process process = Process.GetCurrentProcess())
            using (ProcessModule module = process.MainModule)
            {
                hookId = SetWindowsHookEx(WhKeyboardLl, hookProc, GetModuleHandle(module.ModuleName), 0);
            }
            if (hookId == IntPtr.Zero)
            {
                Emit("error", "SetWindowsHookEx failed with error " + Marshal.GetLastWin32Error());
                return;
            }

            Emit("ready", "");
            Application.Run();
        }
        catch (Exception error)
        {
            Emit("error", error.Message);
        }
        finally
        {
            if (hookId != IntPtr.Zero) UnhookWindowsHookEx(hookId);
            if (holdTimer != null) holdTimer.Dispose();
        }
    }

    private static void OnHoldElapsed(object state)
    {
        lock (Sync)
        {
            if (controlDown && !chordDetected && !recording)
            {
                recording = true;
                Emit("start", "");
            }
        }
    }

    private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            int message = wParam.ToInt32();
            int key = Marshal.ReadInt32(lParam);
            bool keyDown = message == WmKeyDown || message == WmSysKeyDown;
            bool keyUp = message == WmKeyUp || message == WmSysKeyUp;
            bool isControl = key == 0x11 || key == 0xA2 || key == 0xA3;

            lock (Sync)
            {
                if (isControl && keyDown)
                {
                    if (!controlDown)
                    {
                        controlDown = true;
                        activeControl = key;
                        chordDetected = false;
                        holdTimer.Change(HoldDelayMs, Timeout.Infinite);
                    }
                }
                else if (isControl && keyUp && controlDown && key == activeControl)
                {
                    controlDown = false;
                    holdTimer.Change(Timeout.Infinite, Timeout.Infinite);
                    if (recording)
                    {
                        recording = false;
                        Emit("finish", "");
                    }
                    chordDetected = false;
                }
                else if (!isControl && keyDown && controlDown && !chordDetected)
                {
                    chordDetected = true;
                    holdTimer.Change(Timeout.Infinite, Timeout.Infinite);
                    if (recording)
                    {
                        recording = false;
                        Emit("cancel", "");
                    }
                }
            }
        }
        return CallNextHookEx(hookId, nCode, wParam, lParam);
    }

    private static void Emit(string eventName, string message)
    {
        string escaped = (message ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
        Console.WriteLine("{\"event\":\"" + eventName + "\",\"message\":\"" + escaped + "\"}");
        Console.Out.Flush();
    }
}
'@

[JarvisHoldControlHook]::Run()
