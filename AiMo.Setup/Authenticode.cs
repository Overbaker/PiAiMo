// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text.RegularExpressions;

namespace AiMo.Setup
{
    internal static class Authenticode
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct TrustFile
        {
            internal uint Size;
            [MarshalAs(UnmanagedType.LPWStr)] internal string Path;
            internal IntPtr File, Subject;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct TrustData
        {
            internal uint Size;
            internal IntPtr Policy, Sip;
            internal uint Ui, Revocation, Union;
            internal IntPtr File;
            internal uint StateAction;
            internal IntPtr State, Url;
            internal uint Flags, Context;
            internal IntPtr Signature;
        }
        [DllImport("wintrust.dll", ExactSpelling = true)]
        private static extern int WinVerifyTrust(IntPtr window, ref Guid action, ref TrustData data);

        internal static void VerifyMicrosoft(string path, FileStream locked)
        {
            var file = new TrustFile { Size = (uint)Marshal.SizeOf(typeof(TrustFile)), Path = path, File = locked.SafeFileHandle.DangerousGetHandle() };
            IntPtr pointer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(TrustFile)));
            Marshal.StructureToPtr(file, pointer, false);
            var data = new TrustData
            {
                Size = (uint)Marshal.SizeOf(typeof(TrustData)), Ui = 2, Revocation = 1, Union = 1,
                File = pointer, StateAction = 1, Flags = 0x80 | 0x2000, Context = 1,
            };
            var action = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
            try
            {
                int status = WinVerifyTrust(new IntPtr(-1), ref action, ref data);
                if (status != 0) throw new SetupFailure(9, "Authenticode rejected the prerequisite: 0x" + status.ToString("X8"));
                using (var signer = new X509Certificate2(X509Certificate.CreateFromSignedFile(path)))
                    if (!Regex.IsMatch(signer.Subject, @"(?:^|,\s*)O=Microsoft Corporation(?:,|$)"))
                        throw new SetupFailure(9, "Unexpected prerequisite signer.");
            }
            finally
            {
                data.StateAction = 2;
                WinVerifyTrust(new IntPtr(-1), ref action, ref data);
                Marshal.DestroyStructure(pointer, typeof(TrustFile)); Marshal.FreeHGlobal(pointer);
            }
        }
    }
}
