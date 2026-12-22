// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using CsCheck;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 会话目标层级(task 7.4)。scope 决定一个会话**需要什么**才建得起来,
    /// 所以它必须在建会话的那一帧里就说清楚 —— 到执行时才发现层级不对,目标已经被占住了。
    /// </summary>
    public class SessionScopeTests
    {
        [Fact]
        public void CreateSession_CarriesTheScope_AndRoundtrips() =>
            Gen.OneOfConst(Enum.GetValues<TargetScope>()).Sample(scope =>
            {
                string raw = ControlPipeProtocol.BuildCreateSessionRequest(
                    Guid.NewGuid(), Guid.NewGuid(), "doc", Guid.NewGuid(), "agent", "conversation", scope);

                return ControlPipeProtocol.TryParseRequest(raw, out ControlRequestFrame frame)
                    && frame.Scope == scope;
            }, iter: 200);

        /// <summary>
        /// 不带 scope 的帧默认落 <c>RhinoDocument</c>。这条要钉住:默认值一旦漂到别的层级,
        /// 旧客户端的会话会被按另一种层级建起来,而它自己完全不知道。
        /// </summary>
        [Fact]
        public void AFrameWithoutAScope_DefaultsToRhinoDocument()
        {
            Assert.True(ControlPipeProtocol.TryParseRequest(
                "{\"v\":3,\"verb\":\"CreateSession\"}", out ControlRequestFrame frame));

            Assert.Equal(TargetScope.RhinoDocument, frame.Scope);
        }

        /// <summary>枚举只接受字符串名 —— 整数值会让 scope 变成一个可以越界的数字。</summary>
        [Theory]
        [InlineData("{\"v\":3,\"verb\":\"CreateSession\",\"scope\":2}")]
        [InlineData("{\"v\":3,\"verb\":\"CreateSession\",\"scope\":\"NoSuchScope\"}")]
        [InlineData("{\"v\":3,\"verb\":\"CreateSession\",\"scope\":99}")]
        public void AnOutOfRangeScope_IsRejected(string raw)
        {
            Assert.False(ControlPipeProtocol.TryParseRequest(raw, out _));
        }

        /// <summary>
        /// 四个层级都必须有名字且互不相同 —— 它们直接出现在线上,
        /// 重名或空名会让两种层级在传输中变成同一个东西。
        /// </summary>
        [Fact]
        public void EveryScope_HasADistinctWireName()
        {
            string[] names = Enum.GetValues<TargetScope>().Select(x => x.ToString()).ToArray();

            Assert.Equal(names.Length, names.Distinct(StringComparer.Ordinal).Count());
            Assert.DoesNotContain(names, string.IsNullOrWhiteSpace);
            Assert.Equal(
                new[] { "GhComponent", "GhDocument", "Host", "RhinoDocument" },
                names.OrderBy(x => x, StringComparer.Ordinal).ToArray());
        }
    }
}
