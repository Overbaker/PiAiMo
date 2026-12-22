// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using CsCheck;
using Xunit;
using AiMo.Common.Transport;

namespace AiMo.Common.Tests
{
    /// <summary>控制管道 v2 帧:合法帧往返,旧格式/畸形帧一律拒绝。</summary>
    public class ProtocolFramingTests
    {
        [Fact]
        public void ValidCreateSessionRequests_Roundtrip()
        {
            Gen<string> frames =
                from instance in Gen.Guid
                from doc in Gen.Guid
                from name in Generators.Text
                from runId in Gen.Guid
                select ControlPipeProtocol.BuildCreateSessionRequest(instance, doc, name, runId);

            frames.Sample(raw =>
            {
                Assert.True(ControlPipeProtocol.TryParseRequest(raw, out ControlRequestFrame frame));
                Assert.Equal(ControlPipeProtocol.CreateSessionVerb, frame.Verb);
                Assert.Equal(ControlPipeProtocol.Version, frame.V);
            }, iter: 300);
        }

        [Fact]
        public void ParsedRequest_PreservesTargetKeys()
        {
            Gen<(Guid, Guid, Guid)> triples =
                from instance in Gen.Guid
                from doc in Gen.Guid
                from runId in Gen.Guid
                select (instance, doc, runId);

            triples.Sample(t =>
            {
                string raw = ControlPipeProtocol.BuildCreateSessionRequest(t.Item1, t.Item2, "", t.Item3);
                Assert.True(ControlPipeProtocol.TryParseRequest(raw, out ControlRequestFrame frame));
                Assert.Equal(t.Item1, frame.TargetInstanceId);
                Assert.Equal(t.Item2, frame.TargetDocumentId);
                Assert.Equal(t.Item3, frame.RunId);
            }, iter: 300);
        }

        [Theory]
        [InlineData("CreateSession")]                                                                          // 旧无参帧
        [InlineData("CreateSessionEx:11111111-1111-1111-1111-111111111111:22222222-2222-2222-2222-222222222222")] // 旧 Ex 冒号帧
        [InlineData("CreateSessionEx2:a:b:Qk9C")]                                                               // 旧 Ex2 base64 帧
        [InlineData("Status:instance")]                                                                         // 旧 legacy 帧
        [InlineData("CreateComponentEx:x:y")]                                                                   // 旧动词
        [InlineData("")]
        [InlineData("   ")]
        [InlineData("not json at all")]
        [InlineData("{ this is not valid json")]                                                                // 截断
        [InlineData("[]")]                                                                                      // 非对象
        [InlineData("\"just a string\"")]
        [InlineData("{\"v\":1,\"verb\":\"CreateSession\"}")]                                                    // 版本≠2
        [InlineData("{\"v\":3,\"verb\":\"Bogus\"}")]                                                            // 未知动词
        [InlineData("{\"v\":3}")]                                                                               // 缺动词
        [InlineData("{\"verb\":\"CreateSession\"}")]                                                            // 缺版本(默认0)
        [InlineData("{\"V\":1,\"v\":3,\"verb\":\"CreateSession\"}")]                                            // 大小写重复键
        [InlineData("{\"v\":3,\"verb\":\"CreateSession\",\"bogus\":\"x\"}")]                                    // 未知字段
        [InlineData("{\"v\":3,\"verb\":\"CreateSession\",\"verb\":\"Status\"}")]                                // 重复键
        [InlineData("{/*c*/\"v\":3,\"verb\":\"CreateSession\"}")]                                              // 注释
        public void OldFormatAndMalformedFrames_AreRejected(string raw)
        {
            Assert.False(ControlPipeProtocol.TryParseRequest(raw, out _));
        }

        [Fact]
        public void Responses_RoundtripAndDiscriminateKind()
        {
            Gen<(string, string)> pairs =
                from code in Generators.Text
                from detail in Generators.Text
                select (code, detail);

            pairs.Sample(p =>
            {
                string err = ControlPipeProtocol.BuildErrorResponse(p.Item1, p.Item2);
                Assert.True(ControlPipeProtocol.TryParseErrorResponse(err, out string code, out string detail));
                Assert.Equal(p.Item1, code);
                Assert.Equal(p.Item2, detail);
                Assert.False(ControlPipeProtocol.TryParseStatusResponse(err, out _, out _));
            }, iter: 300);

            string ready = ControlPipeProtocol.BuildStatusResponse(ControlPipeProtocol.StatusReady);
            Assert.True(ControlPipeProtocol.TryParseStatusResponse(ready, out string readyCode, out _));
            Assert.Equal(ControlPipeProtocol.StatusReady, readyCode);
            Assert.False(ControlPipeProtocol.TryParseErrorResponse(ready, out _, out _));
        }
    }
}
