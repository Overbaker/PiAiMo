// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Security.AccessControl;
using System.Security.Principal;

namespace AiMo.Common.Capture
{
    public static class CaptureSpool
    {
        public const int FrameLimit = 12 * 1024 * 1024;
        public const int MaxEntries = 20;
        public const long MaxBytes = (long)FrameLimit * MaxEntries;
        public static string DefaultDirectory => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AiMo", "capture-spool");
        public static void Write(string directory, Guid captureId, string frame)
        {
            byte[] bytes = new UTF8Encoding(false).GetBytes(frame);
            if (bytes.Length > FrameLimit) throw new InvalidOperationException("frame_too_large");
            Directory.CreateDirectory(directory);
            Protect(directory);
            // One producer lock across Rhino processes. Connector only deletes complete files.
            using (var gate = OpenGate(Path.Combine(directory, ".writer.lock")))
            {
                string destination = Path.Combine(directory, captureId.ToString() + ".json");
                if (File.Exists(destination)) return;
                var files = new DirectoryInfo(directory).GetFiles("*.json");
                if (files.Length >= MaxEntries || files.Sum(f => f.Length) + bytes.Length > MaxBytes) throw new InvalidOperationException("capture_spool_full");
                string temporary = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    { output.Write(bytes, 0, bytes.Length); output.Flush(true); }
                    File.Move(temporary, destination);
                }
                finally { if (File.Exists(temporary)) File.Delete(temporary); }
            }
        }
        static FileStream OpenGate(string path)
        {
            for (int attempt = 0; ; attempt++)
            {
                try { return new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
                catch (IOException) { if (attempt >= 20) throw; Thread.Sleep(25); }
            }
        }
        static void Protect(string directory)
        {
            if ((File.GetAttributes(directory) & FileAttributes.ReparsePoint) != 0) throw new IOException("capture_spool_unsafe");
#if !NETFRAMEWORK
            if (!OperatingSystem.IsWindows()) { File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute); return; }
#endif
            using (var identity = WindowsIdentity.GetCurrent())
            {
                var sid = identity.User ?? throw new InvalidOperationException("capture_owner_unavailable");
                var acl = new DirectorySecurity();
                acl.SetAccessRuleProtection(true, false); acl.SetOwner(sid);
                acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
#if NETFRAMEWORK
                Directory.SetAccessControl(directory, acl);
#else
                new DirectoryInfo(directory).SetAccessControl(acl);
#endif
            }
        }
    }
}
