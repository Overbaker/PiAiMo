// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
#if !NETFRAMEWORK
using System.Runtime.Versioning;
#endif

namespace AiMo.Common.Transport
{
    /// <summary>
    /// Creates every execution and control pipe with the same current-user-only ACL.
    /// A missing SID fails creation; it must never select the operating system's default ACL.
    /// </summary>
#if !NETFRAMEWORK
    [SupportedOSPlatform("windows")]
#endif
    public static class CurrentUserPipeSecurity
    {
        public static PipeSecurity ForCurrentUser()
        {
            using (WindowsIdentity identity = WindowsIdentity.GetCurrent())
            {
                SecurityIdentifier user = identity.User
                    ?? throw new InvalidOperationException(
                        "Cannot resolve the current user SID; refusing to create a pipe with a default ACL.");

                var security = new PipeSecurity();
                security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
                security.SetOwner(user);
                security.AddAccessRule(new PipeAccessRule(
                    user, PipeAccessRights.FullControl, AccessControlType.Allow));
                return security;
            }
        }

        /// <summary>
        /// Preserves the synchronous, single-instance defaults of NamedPipeServerStream.
        /// Only this factory contains the runtime-specific ACL creation APIs.
        /// </summary>
        public static NamedPipeServerStream Create(
            string pipeName,
            PipeDirection direction = PipeDirection.InOut,
            int maxNumberOfServerInstances = 1,
            PipeTransmissionMode transmissionMode = PipeTransmissionMode.Byte,
            PipeOptions options = PipeOptions.None,
            int inBufferSize = 0,
            int outBufferSize = 0)
        {
            PipeSecurity pipeSecurity = ForCurrentUser();
#if NETFRAMEWORK
            // This secure constructor exists in .NET Framework, but not in CoreCLR.
            return new NamedPipeServerStream(
                pipeName, direction, maxNumberOfServerInstances, transmissionMode,
                options, inBufferSize, outBufferSize, pipeSecurity, HandleInheritability.None);
#else
            // The ACL factory is available in net8; the package's net461 asset lacks this type.
            return NamedPipeServerStreamAcl.Create(
                pipeName, direction, maxNumberOfServerInstances, transmissionMode,
                options, inBufferSize, outBufferSize, pipeSecurity, HandleInheritability.None);
#endif
        }
    }
}
