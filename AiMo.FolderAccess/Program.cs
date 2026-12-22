// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace AiMo.FolderAccess
{
    // No network, credentials, grant writes, shell commands or path arguments. Only inherited
    // anonymous pipe handles communicate with the spawning, same-owner Connector process.
    internal static class Program
    {
        [StructLayout(LayoutKind.Sequential)] struct BasicInfo
        { public IntPtr Reserved1, Peb, Reserved2, Reserved3, Pid, ParentPid; }
        [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int type, ref BasicInfo info, int size, out int returned);
        [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
        [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16384, RecursionLimit = 8 };

        [STAThread]
        static int Main(string[] args)
        {
            string nonce = "", requestId = "";
            using (var deadline = new System.Threading.Timer(_ => Environment.Exit(4), null, 300000, Timeout.Infinite))
            {
                try
                {
                    if (args.Length != 0 || !Console.IsInputRedirected || !Console.IsOutputRedirected) return 2;
                    Console.InputEncoding = new UTF8Encoding(false);
                    Console.OutputEncoding = new UTF8Encoding(false);
                    var line = new StringBuilder();
                    for (int i = 0; i <= 16384; i++)
                    {
                        int next = Console.In.Read();
                        if (next < 0 || next == '\n') break;
                        if (i == 16384) return 2;
                        line.Append((char)next);
                    }
                    var request = Json.Deserialize<Dictionary<string, object>>(line.ToString());
                    nonce = Text(request, "nonce", 64); requestId = Text(request, "requestId", 200);
                    if (!System.Text.RegularExpressions.Regex.IsMatch(nonce, "^[a-f0-9]{64}$")) return 2;
                    string project = Text(request, "projectName", 200), projectId = Text(request, "projectId", 200);
                    string device = Text(request, "deviceName", 200), deviceId = Text(request, "deviceId", 200);
                    Text(request, "principalId", 200);
                    string permission = Text(request, "permission", 8);
                    if (permission != "read" && permission != "write") return 2;
                    long expires = Convert.ToInt64(request["expiresAt"]);
                    long remaining = expires - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    if (remaining <= 0 || remaining > 300000) return 2;
                    deadline.Change((int)remaining, Timeout.Infinite);
                    if (!OwnerSession(Convert.ToInt32(request["parentPid"])))
                    { Reply(nonce, requestId, "unavailable", null, "interactive_session_unavailable"); return 3; }
                    string? pathHint = request.ContainsKey("pathHint") ? Text(request, "pathHint", 4096) : null;
                    Application.EnableVisualStyles();
                    string? chosen = FolderPicker.Pick(project, permission == "read", pathHint);
                    bool confirmed = chosen != null && DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() < expires;
                    Reply(nonce, requestId, confirmed ? "confirmed" : "cancelled", confirmed ? chosen : null);
                    return 0;
                }
                catch { if (nonce.Length == 64) Reply(nonce, requestId, "unavailable", null, "native_picker_failed"); return 2; }
            }
        }
        static string Text(Dictionary<string, object> request, string key, int maximum)
        {
            if (!request.TryGetValue(key, out var value) || !(value is string text) || text.Length == 0 || text.Length > maximum) throw new InvalidDataException();
            foreach (char ch in text) if (char.IsControl(ch) || ch == '\u202e' || ch == '\u202d') throw new InvalidDataException();
            return text;
        }
        static bool OwnerSession(int parentPid)
        {
            using (var self = Process.GetCurrentProcess())
            {
                var info = new BasicInfo();
                if (NtQueryInformationProcess(self.Handle, 0, ref info, Marshal.SizeOf(info), out _) != 0 || info.ParentPid.ToInt64() != parentPid) return false;
                using (var parent = Process.GetProcessById(parentPid))
                {
                    if (self.SessionId == 0 || parent.SessionId != self.SessionId || !Environment.UserInteractive) return false;
                    if (!OpenProcessToken(parent.Handle, 8, out var token)) return false;
                    try { using (var owner = new WindowsIdentity(token)) using (var current = WindowsIdentity.GetCurrent())
                        if (owner.User == null || current.User == null || !owner.User.Equals(current.User)) return false; }
                    finally { CloseHandle(token); }
                }
            }
            IntPtr desktop = OpenInputDesktop(0, false, 1);
            if (desktop == IntPtr.Zero) return false;
            CloseDesktop(desktop); return true;
        }
        static void Reply(string nonce, string requestId, string status, string? path = null, string? reason = null)
        { Console.WriteLine(Json.Serialize(new { nonce, requestId, status, canonicalRoot = path, reason })); Console.Out.Flush(); }
    }
}
