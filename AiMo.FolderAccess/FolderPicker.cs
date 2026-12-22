// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace AiMo.FolderAccess
{
    // The standard Windows Explorer folder dialog (address bar for typed paths, navigation pane).
    // Title and the OK button name the project and permission, so choosing is the consent.
    internal static class FolderPicker
    {
        [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")] class FileOpenDialog { }
        [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileDialog
        {
            [PreserveSig] int Show(IntPtr owner);
            void SetFileTypes(uint count, IntPtr specs); void SetFileTypeIndex(uint index); void GetFileTypeIndex(out uint index);
            void Advise(IntPtr events, out uint cookie); void Unadvise(uint cookie);
            void SetOptions(uint options); void GetOptions(out uint options);
            void SetDefaultFolder(IShellItem item); void SetFolder(IShellItem item); void GetFolder(out IShellItem item);
            void GetCurrentSelection(out IShellItem item);
            void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name); void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
            void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
            void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
            void GetResult(out IShellItem item);
        }
        [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem
        {
            void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
            void GetParent(out IShellItem parent);
            void GetDisplayName(uint form, out IntPtr name);
        }
        [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
        static extern void SHCreateItemFromParsingName(string path, IntPtr context, [In] ref Guid iid, out IShellItem item);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
        [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
        delegate bool WindowVisitor(IntPtr window, IntPtr data);
        [DllImport("user32.dll")] static extern bool EnumThreadWindows(uint thread, WindowVisitor visitor, IntPtr data);
        [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint relation);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);

        const uint PickFolders = 0x20, ForceFileSystem = 0x40, NoChangeDir = 0x8, PathMustExist = 0x800;
        const uint FileSystemPath = 0x80058000; // SIGDN_FILESYSPATH
        const int Cancelled = unchecked((int)0x800704C7);

        /// <returns>The chosen file-system folder, or null when the user cancelled.</returns>
        public static string? Pick(string project, bool readOnly, string? hint)
        {
            // The Connector launches this helper hidden, and Windows applies that SW_HIDE to the
            // process's first ShowWindow. A transparent top-most owner absorbs it, so the dialog
            // it owns is always visible above other windows instead of waiting unseen.
            using (var owner = new Form { FormBorderStyle = FormBorderStyle.None, ShowInTaskbar = true, TopMost = true, Opacity = 0,
                StartPosition = FormStartPosition.CenterScreen, Size = new System.Drawing.Size(1, 1), Text = "AiMo" })
            {
                owner.Show(); ShowWindow(owner.Handle, 5); SetForegroundWindow(owner.Handle);
                // The dialog opens at its owner's corner; center it once it exists (the modal loop pumps this timer).
                using (var center = new Timer { Interval = 30 })
                {
                    center.Tick += (_, __) => { if (CenterOwnedDialog(owner.Handle)) center.Stop(); };
                    center.Start();
                    var dialog = (IFileDialog)new FileOpenDialog();
                    try
                    {
                        dialog.SetOptions(PickFolders | ForceFileSystem | PathMustExist | NoChangeDir);
                        string mode = readOnly ? "只读 / read-only" : "可修改 / read and write";
                        dialog.SetTitle("AiMo · 为项目「" + project + "」选择文件夹（" + mode + "）");
                        dialog.SetOkButtonLabel("授权此文件夹 / Allow");
                        dialog.SetFileNameLabel("文件夹 / Folder:");
                        // Start at This PC unless a hint is given: Enter on a virtual folder cannot grant anything.
                        var start = Item(hint != null && System.IO.Directory.Exists(hint) ? hint : "shell:MyComputerFolder");
                        if (start != null) dialog.SetFolder(start);
                        int result = dialog.Show(owner.Handle);
                        if (result == Cancelled) return null;
                        Marshal.ThrowExceptionForHR(result);
                        dialog.GetResult(out var item);
                        item.GetDisplayName(FileSystemPath, out var pointer);
                        try { return Marshal.PtrToStringUni(pointer); } finally { Marshal.FreeCoTaskMem(pointer); }
                    }
                    finally { Marshal.FinalReleaseComObject(dialog); }
                }
            }
        }

        static bool CenterOwnedDialog(IntPtr owner)
        {
            IntPtr found = IntPtr.Zero;
            EnumThreadWindows(GetCurrentThreadId(), (window, _) =>
            {
                if (window != owner && IsWindowVisible(window) && GetWindow(window, 4) == owner) { found = window; return false; } // GW_OWNER
                return true;
            }, IntPtr.Zero);
            if (found == IntPtr.Zero || !GetWindowRect(found, out var rect)) return false;
            var area = Screen.FromHandle(found).WorkingArea;
            int width = rect.Right - rect.Left, height = rect.Bottom - rect.Top;
            SetWindowPos(found, IntPtr.Zero, area.Left + Math.Max(0, (area.Width - width) / 2), area.Top + Math.Max(0, (area.Height - height) / 2), 0, 0, 0x0001 | 0x0004 | 0x0010); // NOSIZE|NOZORDER|NOACTIVATE
            return true;
        }

        static IShellItem? Item(string path)
        {
            try { var iid = typeof(IShellItem).GUID; SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out var item); return item; }
            catch { return null; }
        }
    }
}
