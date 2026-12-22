// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using CsCheck;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Common.Transport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// C2 的三个 DTO(task 5.7)。它们要跨两跳走 JSON,所以往返保真是最低要求 ——
    /// 一个在传输中丢掉的答案，看起来与"调用方没回答"完全一样。
    /// </summary>
    public class InputRequestTests
    {
        static readonly Gen<InputRequest> Requests =
            from id in Gen.Guid
            from expires in Gen.DateTimeOffset
            from generation in Gen.Long[0, 1_000_000]
            from count in Gen.Int[0, 4]
            select new InputRequest
            {
                InputRequestId = id,
                ExpiresUtc = expires,
                TargetGeneration = generation,
                Questions = Questions(count),
            };

        static InputQuestion[] Questions(int count)
        {
            var questions = new InputQuestion[count];
            for (int i = 0; i < count; i++)
            {
                questions[i] = new InputQuestion { Key = "k" + i, Prompt = "p" + i };
            }
            return questions;
        }

        [Fact]
        public void InputRequest_Roundtrips() =>
            Requests.Sample(request =>
            {
                string json = ControlJson.Serialize(request);
                InputRequest back = ControlJson.Deserialize<InputRequest>(json);

                Assert.Equal(request.InputRequestId, back.InputRequestId);
                Assert.Equal(request.ExpiresUtc, back.ExpiresUtc);
                Assert.Equal(request.TargetGeneration, back.TargetGeneration);
                Assert.Equal(request.Questions!.Length, back.Questions!.Length);
                for (int i = 0; i < request.Questions.Length; i++)
                {
                    Assert.Equal(request.Questions[i].Key, back.Questions[i].Key);
                    Assert.Equal(request.Questions[i].Prompt, back.Questions[i].Prompt);
                }
                Assert.Equal(json, ControlJson.Serialize(back));
            }, iter: 300);

        [Fact]
        public void InputResponses_Roundtrips()
        {
            var responses = new InputResponses
            {
                InputRequestId = Guid.NewGuid(),
                Answers = { ["layer"] = "Default", ["count"] = "3", ["空"] = "值" },
            };

            InputResponses back = ControlJson.Deserialize<InputResponses>(ControlJson.Serialize(responses));

            Assert.Equal(responses.InputRequestId, back.InputRequestId);
            Assert.Equal(responses.Answers, back.Answers);
        }

        /// <summary>
        /// 答案的键在 C# 侧就必须与传输层同一套相等语义(<c>OrdinalIgnoreCase</c>)。
        ///
        /// 这条是回归测试而不是偏好:<see cref="ControlJson"/> 把仅大小写不同的两个键判成重复键并整帧拒绝。
        /// 字典若用 <c>Ordinal</c>,`layer` 与 `Layer` 能在内存里共存 ——
        /// 然后那个对象**序列化之后再也读不回来**,一个只在过管道时才炸的形状。
        /// </summary>
        [Fact]
        public void AnswerKeys_ShareTheTransportsCaseSemantics()
        {
            var responses = new InputResponses
            {
                InputRequestId = Guid.NewGuid(),
                Answers = { ["layer"] = "a", ["Layer"] = "b" },
            };

            // 后写的胜出,内存里只有一条 —— 与传输层"不可能有两条"一致。
            Assert.Single(responses.Answers);
            Assert.Equal("b", responses.Answers["layer"]);

            InputResponses back = ControlJson.Deserialize<InputResponses>(ControlJson.Serialize(responses));
            Assert.Single(back.Answers);
            Assert.Equal("b", back.Answers["LAYER"]);
        }

        /// <summary>
        /// 线上重复的答案键**整帧拒绝**,与 `Parameters` 同一条规则 ——
        /// Newtonsoft 默认让后者覆盖前者,于是调用方以为自己答的是 first,实际生效的是 second。
        /// 仅大小写不同也算重复(传输层用 <c>OrdinalIgnoreCase</c> 判定)。
        /// </summary>
        [Fact]
        public void DuplicateAnswerKeys_AreRejected()
        {
            const string exact = """{"InputRequestId":"00000000-0000-0000-0000-000000000000","Answers":{"k":"first","k":"second"}}""";
            const string casing = """{"InputRequestId":"00000000-0000-0000-0000-000000000000","Answers":{"k":"first","K":"second"}}""";

            Assert.ThrowsAny<Newtonsoft.Json.JsonException>(() => ControlJson.Deserialize<InputResponses>(exact));
            Assert.ThrowsAny<Newtonsoft.Json.JsonException>(() => ControlJson.Deserialize<InputResponses>(casing));
        }

        /// <summary>
        /// 提问与状态**互为充要**。
        ///
        /// 一份没有提问的 `InputRequired` 是个死局:它是终态、资源已释放,而调用方拿不到任何
        /// 可以据以继续的东西 —— 从外面看它与"失败了但没说为什么"无法区分。
        /// 反过来,别的终态挂着提问会让调用方去回答一次早已结束的运行。
        /// </summary>
        [Fact]
        public void InputRequestAndStatus_ImplyEachOther()
        {
            var asked = new ExecutionReport
            {
                Status = ExecutionStatus.InputRequired,
                InputRequest = new InputRequest { InputRequestId = Guid.NewGuid() },
            };
            Assert.True(asked.IsValidTerminal(out _));

            var mute = new ExecutionReport { Status = ExecutionStatus.InputRequired };
            Assert.False(mute.IsValidTerminal(out string muteReason));
            Assert.Contains("InputRequest", muteReason, StringComparison.Ordinal);

            var stale = new ExecutionReport
            {
                Status = ExecutionStatus.Succeeded,
                InputRequest = new InputRequest { InputRequestId = Guid.NewGuid() },
            };
            Assert.False(stale.IsValidTerminal(out string staleReason));
            Assert.Contains("InputRequest", staleReason, StringComparison.Ordinal);

            var anonymous = new ExecutionReport
            {
                Status = ExecutionStatus.InputRequired,
                InputRequest = new InputRequest(),
            };
            Assert.False(anonymous.IsValidTerminal(out _));
        }

        /// <summary>未知字段整帧拒绝 —— 与契约里其它 DTO 同一条规则,一个拼错的字段名不该静默成默认值。</summary>
        [Fact]
        public void UnknownFields_AreRejected()
        {
            const string json = """{"InputRequestId":"00000000-0000-0000-0000-000000000000","Answerz":{}}""";

            Assert.ThrowsAny<Newtonsoft.Json.JsonException>(
                () => ControlJson.Deserialize<InputResponses>(json));
        }
    }
}
