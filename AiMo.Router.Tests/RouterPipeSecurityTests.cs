// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO.Pipes;
using System.Linq;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using AiMo.Common.Transport;

namespace AiMo.Router.Tests;

/// <summary>
/// 共享管道 ACL 的 Windows 内核验证。
///
/// 守卫 <c>RouterPipe_HasExplicitAcl</c> 只能验到「用没用带 ACL 的构造路径」——
/// 它读的是源码,读不出那条 ACE 到底给了谁什么权限。而这条管道承载的是任意编译代码的执行请求,
/// 「显式设了 ACL」与「设对了 ACL」之间的差距正是整条安全边界本身。
///
/// Windows 专属:非 Windows 上 <see cref="PipeSecurity"/> 根本构造不出来,故报告跳过。
/// </summary>
public class RouterPipeSecurityTests
{
    readonly Xunit.Abstractions.ITestOutputHelper output;

    public RouterPipeSecurityTests(Xunit.Abstractions.ITestOutputHelper output) => this.output = output;

    [Support.WindowsFact]
    [SupportedOSPlatform("windows")]
    public void RouterPipeGrantsExactlyOneAceToTheCurrentUser()
    {
        var random = new Random(5042026);
        for (int sample = 0; sample < 32; sample++)
        {
            int instances = sample switch
            {
                0 => 1, // Session pipe.
                1 => AiMo.Router.NamedPipes.RouterPipeServer.MaxServerInstances,
                2 => NamedPipeServerStream.MaxAllowedServerInstances, // Control pipe.
                _ => random.Next(1, 255),
            };
            PipeOptions options = sample % 2 == 0 ? PipeOptions.None : PipeOptions.Asynchronous;
            Verify(instances, options);
        }
    }

    [SupportedOSPlatform("windows")]
    void Verify(int instances, PipeOptions options)
    {
        using WindowsIdentity identity = WindowsIdentity.GetCurrent();
        SecurityIdentifier user = identity.User!;

        // **建一条真管道,再把内核里的 DACL 读回来。**
        // 只检查 `ForCurrentUser()` 返回的那个游离描述符,证明的是"我们打算怎么设",
        // 不是"内核实际生效的是什么" —— 创建路径若换成默认 ACL,那条断言照样绿。
        using var pipe = CurrentUserPipeSecurity.Create(
            $"AimoPipe_CurrentUserAclProbe_{Guid.NewGuid():N}",
            PipeDirection.InOut, instances, PipeTransmissionMode.Byte, options,
            inBufferSize: 0, outBufferSize: 0);

        Assert.Equal((options & PipeOptions.Asynchronous) != 0, pipe.IsAsync);
        PipeSecurity security = pipe.GetAccessControl();
        Assert.True(security.AreAccessRulesProtected);
        AuthorizationRuleCollection rules = security.GetAccessRules(
            includeExplicit: true, includeInherited: true, targetType: typeof(SecurityIdentifier));

        // 唯一那条必须是**显式**的:一条继承来的 Allow 会满足下面每一条断言,
        // 却意味着这条管道的权限由别人(父对象)说了算。
        Assert.All(rules.Cast<PipeAccessRule>(), rule => Assert.False(rule.IsInherited));

        // **恰好一条**。多一条就意味着这条管道对某个我们没打算授权的主体也是开的,
        // 而默认构造器给的正是"当前用户 + LocalSystem + 管理员"那种宽松默认。
        PipeAccessRule rule = Assert.Single(rules.Cast<PipeAccessRule>());
        Assert.Equal(user, rule.IdentityReference);
        Assert.Equal(AccessControlType.Allow, rule.AccessControlType);
        Assert.Equal(PipeAccessRights.FullControl, rule.PipeAccessRights);

        Assert.Equal(user, security.GetOwner(typeof(SecurityIdentifier)));

        // 逐条点名那些**绝不该**出现的主体 —— 只数条数挡不住"一条 Everyone 全权"。
        foreach (WellKnownSidType forbidden in new[]
                 {
                     WellKnownSidType.WorldSid,                  // Everyone
                     WellKnownSidType.BuiltinUsersSid,
                     WellKnownSidType.BuiltinAdministratorsSid,
                     WellKnownSidType.AnonymousSid,
                     WellKnownSidType.LocalSystemSid,
                     WellKnownSidType.AuthenticatedUserSid,
                 })
        {
            var sid = new SecurityIdentifier(forbidden, null);
            Assert.NotEqual(sid, (SecurityIdentifier)rule.IdentityReference);
        }

        output.WriteLine($"shared pipe ACL: instances={instances}, options={options}, "
            + $"1 ACE, {user.Value} = FullControl (Allow), owner = {user.Value}");
    }
}
