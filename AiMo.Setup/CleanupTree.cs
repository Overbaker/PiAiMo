// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;
using AiMo.Common.Installation;

namespace AiMo.Setup
{
    // Locks names against rename/delete and file bytes against concurrent writers.
    // Delete disposition is applied to that same handle, never to a re-resolved path.
    internal sealed class CleanupTree : IDisposable
    {
        private readonly List<SafeFileHandle> parents = new List<SafeFileHandle>();
        private readonly Dictionary<string, Entry> opened = new Dictionary<string, Entry>(StringComparer.Ordinal);
        private readonly bool deletable;
        internal readonly string Root;
        // The installed tree includes the Connector's Node dependencies (~19k entries with Pi 1.4); one handle each.
        internal const int MaxEntries = 200000;

        internal CleanupTree(string root, bool deletable)
        {
            Root = Files.CheckPath(root); this.deletable = deletable;
            try
            {
                var ancestors = new Stack<string>();
                for (string? p = Path.GetDirectoryName(Root); p != null; p = Path.GetDirectoryName(p)) ancestors.Push(p);
                foreach (string p in ancestors)
                {
                    // Pin ancestors without requesting mutation access or changing ACLs.
                    var handle = Open(p, 0x80, 1); parents.Add(handle);
                    Info(handle, true);
                }
                opened.Add("", new Entry(Root, true, deletable));
                var queue = new Queue<string>(); queue.Enqueue("");
                while (queue.Count != 0)
                {
                    string relative = queue.Dequeue();
                    foreach (string path in Directory.GetFileSystemEntries(Path.Combine(Root, relative.Replace('/', '\\'))))
                    {
                        string name = path.Substring(Root.Length + 1).Replace('\\', '/');
                        if (opened.Count > MaxEntries || !SetupPolicy.SafeRelativeName(name)) throw new IOException("Cleanup tree is oversized or has an unsafe name.");
                        Files.CheckPath(path);
                        bool directory = (File.GetAttributes(path) & FileAttributes.Directory) != 0;
                        var entry = new Entry(path, directory, deletable); opened.Add(name, entry);
                        if (directory) queue.Enqueue(name);
                    }
                }
                CheckNames();
            }
            catch { Dispose(); throw; }
        }

        internal Dictionary<string, string?> Snapshot() => opened.Where(p => p.Key.Length != 0)
            .ToDictionary(p => p.Key, p => p.Value.Directory ? null : p.Value.Hash(), StringComparer.Ordinal);

        internal string Digest()
        {
            string body = string.Join("\n", Snapshot().Where(p => p.Value != null).Select(p => p.Key + "\0" + p.Value).OrderBy(p => p, StringComparer.Ordinal));
            using (var hash = SHA256.Create()) return Hex(hash.ComputeHash(Encoding.UTF8.GetBytes(body)));
        }

        internal void CheckNames()
        {
            var names = new HashSet<string>(StringComparer.Ordinal) { "" };
            var queue = new Queue<string>(); queue.Enqueue(Root);
            while (queue.Count != 0)
                foreach (string path in Directory.GetFileSystemEntries(queue.Dequeue()))
                {
                    Files.CheckPath(path);
                    string name = path.Substring(Root.Length + 1).Replace('\\', '/');
                    bool dir = (File.GetAttributes(path) & FileAttributes.Directory) != 0;
                    if (!opened.TryGetValue(name, out var entry) || dir != entry.Directory || !names.Add(name))
                        throw new IOException("Cleanup tree membership changed.");
                    if (dir) queue.Enqueue(path);
                }
            if (names.Count != opened.Count) throw new IOException("Cleanup tree membership disappeared.");
        }

        internal void Delete(string relative, string? expectedHash)
        {
            if (!deletable || !opened.TryGetValue(relative, out var entry)) throw new IOException("No owned cleanup handle.");
            entry.CheckAccess();
            if (entry.Directory)
            {
                if (expectedHash != null || Directory.GetFileSystemEntries(entry.Path).Length != 0) throw new IOException("Cleanup directory is not empty.");
            }
            else if (expectedHash == null || entry.Hash() != expectedHash) throw new IOException("Cleanup file changed.");
            if (!SetFileInformationByHandle(entry.Handle, 4, new byte[] { 1 }, 1)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot mark owned cleanup entry for deletion.");
            entry.Dispose(); opened.Remove(relative);
            if (File.Exists(entry.Path) || Directory.Exists(entry.Path)) throw new IOException("Cleanup deletion has not completed.");
            SetupProgress.Tick();
        }

        public void Dispose()
        {
            foreach (var entry in opened.Values) entry.Dispose(); opened.Clear();
            for (int i = parents.Count - 1; i >= 0; i--) parents[i].Dispose(); parents.Clear();
        }

        private sealed class Entry : IDisposable
        {
            internal readonly string Path;
            internal readonly bool Directory;
            internal readonly SafeFileHandle Handle;
            private readonly FileStream? stream;
            internal Entry(string path, bool directory, bool deletable)
            {
                Path = path; Directory = directory;
                Handle = Open(path, 0x80000000U | (deletable ? 0x10000U : 0), 1);
                try
                {
                    var info = Info(Handle, directory);
                    if (!directory && info.Links != 1) throw new IOException("Hard-linked cleanup files are not supported.");
                    CheckAccess();
                    if (!directory) stream = new FileStream(Handle, FileAccess.Read);
                }
                catch { Handle.Dispose(); throw; }
            }
            internal string Hash()
            {
                stream!.Position = 0;
                using (var hash = SHA256.Create()) return Hex(hash.ComputeHash(stream));
            }
            internal void CheckAccess()
            {
                FileSystemSecurity acl = Directory ? (FileSystemSecurity)System.IO.Directory.GetAccessControl(Path) : File.GetAccessControl(Path);
                string owner = acl.GetOwner(typeof(SecurityIdentifier)).Value;
                if (owner != "S-1-5-32-544" && owner != "S-1-5-18") throw new IOException("Cleanup entry has an untrusted owner.");
                const FileSystemRights writes = FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
                foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
                    if (rule.AccessControlType == AccessControlType.Allow && (rule.FileSystemRights & writes) != 0 &&
                        rule.IdentityReference.Value != "S-1-5-32-544" && rule.IdentityReference.Value != "S-1-5-18")
                        throw new IOException("Cleanup entry is writable by an untrusted principal.");
            }
            public void Dispose() { stream?.Dispose(); Handle.Dispose(); }
        }

        private static string Hex(byte[] bytes) => BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
        private static SafeFileHandle Open(string path, uint access, uint sharing)
        {
            var handle = CreateFileW(path, access, sharing, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
            if (handle.IsInvalid) { int error = Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error, "Cannot lock cleanup path: " + path); }
            return handle;
        }
        private static ByHandleInfo Info(SafeFileHandle handle, bool directory)
        {
            if (!GetFileInformationByHandle(handle, out var info)) throw new Win32Exception(Marshal.GetLastWin32Error());
            if ((info.Attributes & 0x400) != 0 || ((info.Attributes & 0x10) != 0) != directory) throw new IOException("Cleanup link or object-type conflict.");
            return info;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct ByHandleInfo
        {
            internal uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh,
                Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFileW(string path, uint access, uint sharing, IntPtr security, uint creation, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out ByHandleInfo info);
        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetFileInformationByHandle(SafeFileHandle handle, int informationClass, byte[] info, uint size);
    }
}
