// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.ComponentModel;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using AiMo.Common.Capture;
using AiMoCore;
using Rhino;
using Rhino.ApplicationSettings;

namespace AiMo.Rhino.Main
{
    /// <summary>A hidden top-level window owned, registered and destroyed on Rhino's UI thread.</summary>
    internal sealed class CaptureHotkey : NativeWindow, IDisposable
    {
        const uint MOD_NOREPEAT = 0x4000;
        const int HotkeyId = 0x414D, WM_HOTKEY = 0x0312;
        const string Setting = "CaptureHotkeyEnabled", CombinationSetting = "CaptureHotkeyCombination";
        static CaptureHotkey window;
        bool registered, disposed;
        int pending;
        CaptureHotkeyChoice active;
        string reason = "";
        NotifyIcon notification;
        Icon icon;

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint key);
        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        static bool Chinese => (AppearanceSettings.LanguageIdentifier & 0x3ff) == 0x04;
        internal static bool Enabled => AiMoPlugin.Instance.Settings.GetBool(Setting, true);
        internal static string PreferredCombination => AiMoPlugin.Instance.Settings.GetString(CombinationSetting, CaptureHotkeyChoice.DefaultCombination);
        internal static string Status => window?.registered == true
            ? HostCaptureText.Format("hotkey_registered", Chinese, window.active.Combination + (window.reason.Length == 0 ? "" : "; " + window.reason))
            : !Enabled ? HostCaptureText.Get("hotkey_off", Chinese)
            : HostCaptureText.Format("hotkey_unavailable", Chinese, window?.reason ?? HostCaptureText.Get("hotkey_not_started", Chinese));

        static void OnUi(Action action)
        {
            if (RhinoApp.InvokeRequired) RhinoApp.InvokeOnUiThread(action);
            else action();
        }

        static CaptureHotkey EnsureWindow()
        {
            if (window == null)
            {
                window = new CaptureHotkey();
                RhinoApp.Closing += OnClosing;
            }
            return window;
        }

        internal static void Start() => OnUi(() => {
            if (window != null) return;
            var current = EnsureWindow();
            if (Enabled) current.Register();
            else
            {
                CaptureDiagnostics.Write(CaptureLogEvent.ActiveHotkey, "off");
                RhinoApp.WriteLine(Status);
            }
        });

        internal static void Configure(CaptureHotkeyChoice choice) => OnUi(() => {
            var current = EnsureWindow();
            // Always release the old chord before registering the new one with the same id.
            // A failed registration has no sticky "attempted" flag: On always retries.
            if (current.disposed || !current.Unregister()) return;
            if (choice.Action == CaptureHotkeyAction.Bind)
                AiMoPlugin.Instance.Settings.SetString(CombinationSetting, choice.Combination);
            bool enabled = choice.Action != CaptureHotkeyAction.Off;
            AiMoPlugin.Instance.Settings.SetBool(Setting, enabled);
            current.reason = "";
            RhinoApp.WriteLine(HostCaptureText.Get("hotkey_saved", Chinese));
            if (enabled) current.Register();
            else
            {
                CaptureDiagnostics.Write(CaptureLogEvent.ActiveHotkey, "off");
                Feedback(Status, false);
            }
        });

        void Register()
        {
            if (disposed || registered) return;
            reason = "";
            try
            {
                if (Handle == IntPtr.Zero)
                {
                    // No WS_VISIBLE; no HWND_MESSAGE. This HWND and its registration share Rhino's UI thread.
                    CreateHandle(new CreateParams { Caption = "AiMo capture", Parent = IntPtr.Zero, Style = 0, ExStyle = 0x80 });
                    CaptureDiagnostics.Write(CaptureLogEvent.HandleCreated, handle: Handle.ToInt64());
                }
                if (!CaptureHotkeyChoice.TryParse(PreferredCombination, out var preferred, out var error) ||
                    preferred.Action != CaptureHotkeyAction.Bind)
                {
                    reason = HostCaptureText.Get(error.Length == 0 ? "hotkey_invalid" : error, Chinese);
                    CaptureDiagnostics.Write(CaptureLogEvent.Register, "hotkey_invalid");
                }
                else
                {
                    int firstError = TryRegister(preferred);
                    foreach (string next in preferred.FallbacksAfter(firstError))
                    {
                        if (registered) break;
                        CaptureHotkeyChoice.TryParse(next, out var fallback, out _);
                        if (TryRegister(fallback) != 1409) break;
                    }
                }
            }
            catch (Exception error)
            {
                reason = error.GetType().Name + ": " + HostCaptureText.ShortReason(error.Message);
                CaptureDiagnostics.Write(CaptureLogEvent.Register, "hotkey_unavailable");
            }
            Feedback(Status, !registered);
        }

        int TryRegister(CaptureHotkeyChoice choice)
        {
            registered = RegisterHotKey(Handle, HotkeyId, choice.Modifiers | MOD_NOREPEAT, choice.Key);
            int error = registered ? 0 : Marshal.GetLastWin32Error();
            CaptureDiagnostics.Write(CaptureLogEvent.Register, registered ? "ok" : "hotkey_unavailable",
                error, Handle.ToInt64(), choice.Modifiers, choice.Key);
            if (registered)
            {
                active = choice;
                CaptureDiagnostics.Write(CaptureLogEvent.ActiveHotkey, "ok", handle: Handle.ToInt64(),
                    modifiers: choice.Modifiers, key: choice.Key);
            }
            else
            {
                if (reason.Length != 0) reason += "; ";
                reason += choice.Combination + ": " + Win32Reason(error);
            }
            return error;
        }

        static string Win32Reason(int error) => "Win32 " + error + " " + (error == 1409
            ? HostCaptureText.Get("hotkey_taken", Chinese)
            : HostCaptureText.ShortReason(new Win32Exception(error).Message));

        bool Unregister()
        {
            if (!registered) return true;
            bool ok = UnregisterHotKey(Handle, HotkeyId);
            int error = ok ? 0 : Marshal.GetLastWin32Error();
            CaptureDiagnostics.Write(CaptureLogEvent.Unregister, ok ? "ok" : "hotkey_unregister_failed",
                error, Handle.ToInt64(), active.Modifiers, active.Key);
            if (!ok)
            {
                Feedback(HostCaptureText.Format("hotkey_unregister_failed", Chinese, active.Combination + ": " + Win32Reason(error)), true);
                return false;
            }
            registered = false;
            active = null;
            return true;
        }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == WM_HOTKEY && message.WParam.ToInt32() == HotkeyId)
            {
                CaptureDiagnostics.Write(CaptureLogEvent.HotkeyReceived, "hotkey", handle: Handle.ToInt64());
                if (disposed || !registered) return;
                if (Interlocked.CompareExchange(ref pending, 1, 0) != 0)
                {
                    CaptureDiagnostics.Write(CaptureLogEvent.CaptureResult, "hotkey_busy");
                    Feedback(HostCaptureText.Get("hotkey_busy", Chinese), true);
                    return;
                }
                // Never capture or wait inside WM_HOTKEY. Queue back onto Rhino's STA after this callback returns.
                _ = Task.Run(() => {
                    try { RhinoApp.InvokeOnUiThread((Action)(() => {
                        try
                        {
                            if (disposed || !registered) return;
                            var doc = RhinoDoc.ActiveDoc;
                            if (doc == null)
                            {
                                CaptureDiagnostics.Write(CaptureLogEvent.CaptureResult, "view_capture_no_viewport");
                                Feedback(HostCaptureText.Get("view_capture_no_viewport", Chinese), true);
                            }
                            else AiMoSendCommand.Send(doc, true, false, true, "hotkey");
                        }
                        catch (Exception error)
                        {
                            CaptureDiagnostics.Write(CaptureLogEvent.CaptureResult, "unexpected");
                            Feedback(HostCaptureText.FromException(error, Chinese), true);
                        }
                        finally { Interlocked.Exchange(ref pending, 0); }
                    })); }
                    catch (Exception error)
                    {
                        Interlocked.Exchange(ref pending, 0);
                        CaptureDiagnostics.Write(CaptureLogEvent.CaptureResult, "unexpected");
                        Feedback(HostCaptureText.FromException(error, Chinese), true);
                    }
                });
                return;
            }
            base.WndProc(ref message);
        }

        internal static void Feedback(string message, bool failed) => OnUi(() => {
            RhinoApp.WriteLine(message);
            if (window == null || window.disposed) return;
            try
            {
                if (window.notification == null)
                {
                    using (var resource = typeof(CaptureHotkey).Assembly.GetManifestResourceStream("AiMo.Rhino.Resources.Aimo.ico"))
                    using (var original = new Icon(resource))
                        window.icon = (Icon)original.Clone();
                    window.notification = new NotifyIcon { Icon = window.icon, Text = "AiMo · Rhino", Visible = true };
                }
                window.notification.ShowBalloonTip(5000, "AiMo · Rhino", message, failed ? ToolTipIcon.Warning : ToolTipIcon.Info);
                CaptureDiagnostics.Write(CaptureLogEvent.Notification);
            }
            catch { CaptureDiagnostics.Write(CaptureLogEvent.Notification, "unexpected"); }
        });

        static void OnClosing(object sender, EventArgs args) => window?.Dispose();
        public void Dispose() => OnUi(() => {
            if (disposed) return;
            disposed = true;
            Unregister();
            RhinoApp.Closing -= OnClosing;
            notification?.Dispose();
            icon?.Dispose();
            if (Handle != IntPtr.Zero) DestroyHandle();
        });
    }
}
