// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Security.Cryptography;
using System.Text;
using CsCheck;
using Xunit;
using AiMo.Common.Transport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 控制管道基名与 UserScope 算法逐字节复现历史实现(块D 三方字节一致的契约侧地基)。
    /// </summary>
    public class PipeNamesTests
    {
        static string LegacyUserScope(string userName)
        {
            string name = userName ?? "default";
            using MD5 md5 = MD5.Create();
            byte[] hash = md5.ComputeHash(Encoding.UTF8.GetBytes(name));
            return BitConverter.ToString(hash, 0, 4).Replace("-", "").ToLowerInvariant();
        }

        [Fact]
        public void UserScope_MatchesLegacyMd5Algorithm() =>
            Generators.Text.Sample(name =>
                Assert.Equal(LegacyUserScope(name), ControlPipeNames.ComputeUserScope(name)), iter: 300);

        /// <summary>
        /// 基名与作用域算法不变;变的是**宿主端点必须带实例后缀**。
        /// 旧的 <c>AimoPipe_Control_{scope}</c> 已经没有构造方法了 —— 留着一个能拼出它的函数,
        /// 等于给随机落点留一条后门。
        /// </summary>
        [Fact]
        public void HostPipeNames_AreScopedToAnInstance()
        {
            string scope = ControlPipeNames.ComputeUserScope("alice");
            Assert.Equal(8, scope.Length);
            Assert.Equal("AimoPipe_Control_" + scope + "_", ControlPipeNames.InstancePrefix(ControlTarget.Rhino, "alice"));
            Assert.Equal("AimoPipe_GH_Control_" + scope + "_", ControlPipeNames.InstancePrefix(ControlTarget.Grasshopper, "alice"));
            Assert.Equal("AimoPipe_Router_" + scope, ControlPipeNames.Router("alice"));
        }

        [Fact]
        public void RouterEndpointIsNotInstanceScoped()
        {
            // 每用户恰好一个 router(命名互斥体保证),故它不需要也不该有实例后缀。
            Assert.DoesNotContain("_" + ControlPipeNames.ComputeUserScope("alice") + "_", ControlPipeNames.Router("alice"));
        }

        [Fact]
        public void NullUserName_FallsBackToDefault()
        {
            Assert.Equal(ControlPipeNames.ComputeUserScope("default"), ControlPipeNames.ComputeUserScope(null));
        }
    }
}
