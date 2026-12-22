// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using AiMo.Router.Core;
using AiMo.Router.Dispatch;
using AiMo.Router.NamedPipes;
using AiMo.Router.Tests.Support;

namespace AiMo.Router.Tests
{
    public class RouterListenerWindowsTests
    {
        [WindowsFact]
        public async Task ProductionAclFactoryBecomesReadyAndCanBeStoppedTwice()
        {
            using var router = new RouterExecutionService(new FakeHostTransport(), new FakeScriptCompiler());
            string name = "aimo-lifecycle-windows-" + Guid.NewGuid().ToString("N");
            await using var server = new RouterPipeServer(new RouterRequestDispatcher(router, new FakeHostDiscovery()), name);
            server.Start();
            await server.Ready.WaitAsync(TimeSpan.FromSeconds(5));
            using (var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous))
            {
                await client.ConnectAsync(5000);
                Assert.True(client.IsConnected);
                // CurrentUserOnly compares WindowsIdentity.Owner (possibly Administrators when elevated).
                // The product contract instead grants exactly WindowsIdentity.User and explicitly owns it.
                using WindowsIdentity identity = WindowsIdentity.GetCurrent();
                PipeSecurity security = client.GetAccessControl();
                Assert.Equal(identity.User, security.GetOwner(typeof(SecurityIdentifier)));
                Assert.True(security.AreAccessRulesProtected);
                PipeAccessRule rule = Assert.Single(security.GetAccessRules(true, true, typeof(SecurityIdentifier)).Cast<PipeAccessRule>());
                Assert.Equal(identity.User, rule.IdentityReference);
                Assert.Equal(PipeAccessRights.FullControl, rule.PipeAccessRights);
                Assert.Equal(AccessControlType.Allow, rule.AccessControlType);
                Assert.False(rule.IsInherited);
            }
            await server.DisposeAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(5));
            await server.DisposeAsync();
        }
    }
}
