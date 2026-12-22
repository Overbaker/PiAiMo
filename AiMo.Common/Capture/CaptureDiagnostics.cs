// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading;

namespace AiMo.Common.Capture
{
    public enum CaptureLogEvent
    {
        PluginOnLoad, HandleCreated, Register, ActiveHotkey, HotkeyReceived,
        CaptureStart, CaptureResult, ClipboardResult, PushResult, Unregister, Notification
    }

    /// <summary>Event-only diagnostics. Never accepts exception messages, record contents or image data.</summary>
    public static class CaptureDiagnostics
    {
        public const int MaximumBytes = 256 * 1024;
        static readonly object Gate = new object();
        static readonly Encoding Utf8 = new UTF8Encoding(false);
        static readonly HashSet<string> Codes = new HashSet<string>(StringComparer.Ordinal)
        {
            "ok", "off", "hotkey", "command", "clipboard_hook", "queued", "sent", "unexpected",
            "hotkey_unavailable", "hotkey_busy", "hotkey_invalid", "hotkey_reserved", "hotkey_unregister_failed",
            "clipboard_write_failed", "clipboard_record_large", "clipboard_unavailable", "clipboard_offline",
            "connector_not_running", "connector_unpaired", "capture_spool_full", "capture_spool_failed",
            "frame_too_large", "record_invalid", "view_capture_no_viewport", "view_capture_page_viewport",
            "view_capture_camera_invalid", "view_capture_projection_invalid"
        };

        public static string ResultCode(string? code) => code != null && Codes.Contains(code) ? code : "unexpected";

        public static string Format(DateTime utc, int process, int thread, CaptureLogEvent kind, string code,
            int win32Error = 0, long handle = 0, uint modifiers = 0, uint key = 0)
        {
            // All free text is allowlisted. Even a malicious pipe reply cannot inject model data or log lines.
            string eventName = Enum.IsDefined(typeof(CaptureLogEvent), kind) ? kind.ToString() : "Unknown";
            return string.Format(CultureInfo.InvariantCulture,
                "{0:O} pid={1} thread={2} event={3} code={4} win32={5} hwnd=0x{6:X} modifiers=0x{7:X} key=0x{8:X} hotkey={9}{10}\n",
                utc.ToUniversalTime(), process, thread, eventName, ResultCode(code), win32Error, handle, modifiers, key,
                Binding(modifiers, key),
                win32Error == 1409 ? " ERROR_HOTKEY_ALREADY_REGISTERED 被其他程序占用" : "");
        }

        static string Binding(uint modifiers, uint key)
        {
            if ((modifiers & ~15u) != 0) return "-";
            string name = key >= 0x70 && key <= 0x87 ? "F" + (key - 0x70 + 1).ToString(CultureInfo.InvariantCulture)
                : ((key >= 'A' && key <= 'Z') || (key >= '0' && key <= '9')) ? ((char)key).ToString() : "";
            string input = ((modifiers & 2) != 0 ? "Ctrl+" : "") + ((modifiers & 1) != 0 ? "Alt+" : "") +
                ((modifiers & 4) != 0 ? "Shift+" : "") + ((modifiers & 8) != 0 ? "Win+" : "") + name;
            return CaptureHotkeyChoice.TryParse(input, out var choice, out _) ? choice!.Combination : "-";
        }

        public static bool ShouldRotate(long existingBytes, int appendBytes) =>
            existingBytes > MaximumBytes - appendBytes;

        public static void Write(CaptureLogEvent kind, string code = "ok", int win32Error = 0,
            long handle = 0, uint modifiers = 0, uint key = 0)
        {
            try
            {
                string path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "AiMo", "Logs", "rhino-capture.log");
                using (var process = Process.GetCurrentProcess())
                    Append(path, DateTime.UtcNow, process.Id, Thread.CurrentThread.ManagedThreadId, kind, code,
                        win32Error, handle, modifiers, key);
            }
            catch { /* Diagnostics must not prevent plugin load, capture, or shutdown. */ }
        }

        public static void Append(string path, DateTime utc, int process, int thread, CaptureLogEvent kind,
            string code, int win32Error = 0, long handle = 0, uint modifiers = 0, uint key = 0)
        {
            byte[] line = Utf8.GetBytes(Format(utc, process, thread, kind, code, win32Error, handle, modifiers, key));
            lock (Gate)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                if (File.Exists(path) && ShouldRotate(new FileInfo(path).Length, line.Length))
                {
                    if (File.Exists(path + ".1")) File.Delete(path + ".1");
                    File.Move(path, path + ".1");
                }
                using (var file = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.Read))
                    file.Write(line, 0, line.Length);
            }
        }
    }
}
