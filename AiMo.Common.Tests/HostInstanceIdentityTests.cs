// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.Loader;
using CsCheck;
using Xunit;
using AiMo.Common;
using AiMo.Common.Transport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 实例身份与实例作用域端点名(PBT **P3 身份不复用**的契约侧部分)。
    ///
    /// 真正的 P3 —— "PID 复用不导致 handle 互认" —— 要两次进程存在才验得了,在真机验收里。
    /// 这里能钉死的是它的前提:身份**不由 PID 派生**,因此两次进程存在必然不同。
    /// </summary>
    public class HostInstanceIdentityTests
    {
        [Fact]
        public void CurrentIsStableWithinTheProcess()
        {
            Assert.Equal(HostInstanceIdentity.Current, HostInstanceIdentity.Current);
            Assert.Equal(HostInstanceIdentity.CurrentShort, ShortId.Of(HostInstanceIdentity.Current));
        }

        /// <summary>
        /// 同一 PID 下**重复铸造**必须互不相同 —— 这才挡得住"由 PID 派生"(哈希 PID、以 PID 造 name-based Guid……):
        /// 任何 PID 的确定性函数在同一进程里铸两次都会得到同一个值。
        ///
        /// 铸造是 <see cref="HostInstanceIdentity"/> 的静态初始化,每个加载上下文各跑一次。于是把
        /// AiMo.Common 再装进两个独立的 <see cref="AssemblyLoadContext"/>,就在**同一个进程、同一个 PID** 下
        /// 得到三次独立铸造,不需要给产品代码开注入口(deferred-defect-sweep 2.6a)。
        /// 旧版只断言"PID 的 8 位 hex ≠ 短形式",它是一道字面量哨兵,挡不住任何派生;下面保留它作为附带检查。
        /// </summary>
        [Fact]
        public void IdentityIsNotDerivedFromTheProcessId()
        {
            string commonPath = typeof(HostInstanceIdentity).Assembly.Location;
            var mints = new List<Guid> { HostInstanceIdentity.Current };
            var contexts = new List<AssemblyLoadContext>();
            try
            {
                for (int i = 0; i < 2; i++)
                {
                    var context = new AssemblyLoadContext($"identity-mint-{i}", isCollectible: true);
                    contexts.Add(context);
                    Assembly isolated = context.LoadFromAssemblyPath(commonPath);
                    Assert.NotSame(typeof(HostInstanceIdentity).Assembly, isolated);
                    Type identity = isolated.GetType(typeof(HostInstanceIdentity).FullName!, throwOnError: true)!;
                    mints.Add((Guid)identity.GetProperty(nameof(HostInstanceIdentity.Current))!.GetValue(null)!);
                }
            }
            finally
            {
                foreach (var context in contexts) context.Unload();
            }

            Assert.All(mints, id => Assert.NotEqual(Guid.Empty, id));
            Assert.Equal(mints.Count, mints.Distinct().Count());

            // 附带的字面量哨兵:PID 的 hex 文本不应恰好就是短形式。
            string pid = Environment.ProcessId.ToString("x8");
            Assert.DoesNotContain(pid, mints.Select(ShortId.Of));
        }

        [Fact]
        public void ShortIsEightLowercaseHex() =>
            Gen.Guid.Sample(id =>
            {
                string shortId = ShortId.Of(id);
                Assert.Equal(ShortId.Length, shortId.Length);
                Assert.Equal(shortId.ToLowerInvariant(), shortId);
                Assert.True(ShortId.IsValid(shortId));
            }, iter: 300);

        [Fact]
        public void InstanceNames_AreDistinctPerInstanceAndTarget()
        {
            var a = Guid.NewGuid();
            var b = Guid.NewGuid();

            string rhinoA = ControlPipeNames.ForInstance(ControlTarget.Rhino, "alice", a);
            string rhinoB = ControlPipeNames.ForInstance(ControlTarget.Rhino, "alice", b);
            string ghA = ControlPipeNames.ForInstance(ControlTarget.Grasshopper, "alice", a);

            Assert.NotEqual(rhinoA, rhinoB);
            Assert.NotEqual(rhinoA, ghA);
            Assert.StartsWith(ControlPipeNames.InstancePrefix(ControlTarget.Rhino, "alice"), rhinoA);
        }

        [Fact]
        public void InstanceNames_CarryTheShortIdentity() =>
            Gen.Guid.Sample(id =>
            {
                string name = ControlPipeNames.ForInstance(ControlTarget.Rhino, "alice", id);
                Assert.True(ControlPipeNames.TryParseInstance(ControlTarget.Rhino, "alice", name, out string parsed));
                Assert.Equal(ShortId.Of(id), parsed);
            }, iter: 300);

        [Fact]
        public void AHandleShortIdentityBuildsTheSameEndpointNameAsTheFullIdentity()
        {
            var id = new Guid("8f3c1a2b-1111-2222-3333-444444444444");

            Assert.Equal(
                ControlPipeNames.ForInstance(ControlTarget.Rhino, "alice", id),
                ControlPipeNames.ForInstanceShort(ControlTarget.Rhino, "alice", "8f3c1a2b"));
        }

        /// <summary>
        /// 后缀必须真的被校验。**这里的坑**:如果用例里硬编码一个假 scope,`TryParseInstance` 会在
        /// 前缀检查处就短路返回,后缀那几行一行都跑不到 —— 测试全绿,却什么都没测。
        /// 所以前缀一律由真实 scope 拼出来,只让后缀不合法。
        /// </summary>
        [Theory]
        [InlineData("")]           // 空后缀
        [InlineData("XYZ")]        // 非 hex
        [InlineData("8F3C1A2B")]   // 大写
        [InlineData("8f3c1a2")]    // 7 位
        [InlineData("8f3c1a2bb")]  // 9 位
        [InlineData("8f3c1g2b")]   // 含非 hex 字符
        public void MalformedSuffixes_AreNotTreatedAsInstances(string suffix)
        {
            string name = ControlPipeNames.InstancePrefix(ControlTarget.Rhino, "alice") + suffix;
            Assert.False(ControlPipeNames.TryParseInstance(ControlTarget.Rhino, "alice", name, out _));
        }

        [Fact]
        public void ForeignPipeNames_AreNotTreatedAsInstances()
        {
            var id = Guid.NewGuid();

            // 旧的无后缀名:实例发现绝不能把它当成一个实例,否则随机落点会从后门回来。
            // (它已经没有构造方法了,这里手拼出来正是为了证明"就算它出现在管道目录里也不算数"。)
            string legacy = "AimoPipe_Control_" + ControlPipeNames.ComputeUserScope("alice");
            Assert.False(ControlPipeNames.TryParseInstance(ControlTarget.Rhino, "alice", legacy, out _));

            // 另一个 target 的实例名。
            Assert.False(ControlPipeNames.TryParseInstance(
                ControlTarget.Rhino, "alice",
                ControlPipeNames.ForInstance(ControlTarget.Grasshopper, "alice", id), out _));

            // 另一个用户的实例名。
            Assert.False(ControlPipeNames.TryParseInstance(
                ControlTarget.Rhino, "alice",
                ControlPipeNames.ForInstance(ControlTarget.Rhino, "bob", id), out _));

            // 管道目录里的无关名字。
            Assert.False(ControlPipeNames.TryParseInstance(ControlTarget.Rhino, "alice", "SomeOtherApp_Pipe", out _));
            Assert.False(ControlPipeNames.TryParseInstance(ControlTarget.Rhino, "alice", null, out _));
        }
    }
}
