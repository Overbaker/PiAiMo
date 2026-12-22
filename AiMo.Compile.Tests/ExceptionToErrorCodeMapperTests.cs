// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Reflection;
using CsCheck;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Common.Errors;

namespace AiMo.Compile.Tests
{
    public class ExceptionToErrorCodeMapperTests
    {
        [Fact]
        public void MapsKnownBoundaryExceptions()
        {
            Assert.Equal(SkillErrorCodes.ExecutionCancelled, ExceptionToErrorCodeMapper.Map(new OperationCanceledException()));
            Assert.Equal(SkillErrorCodes.ExecutionTimedOut, ExceptionToErrorCodeMapper.Map(new TimeoutException()));
            Assert.Equal(SkillErrorCodes.InvalidRequest, ExceptionToErrorCodeMapper.Map(new InvalidDataException()));
            Assert.Equal(SkillErrorCodes.InvalidRequest, ExceptionToErrorCodeMapper.Map(new ArgumentException()));
            Assert.Equal(SkillErrorCodes.ResponseWriteFailed, ExceptionToErrorCodeMapper.Map(new UnauthorizedAccessException()));
            Assert.Equal(SkillErrorCodes.ResponseWriteFailed, ExceptionToErrorCodeMapper.Map(new IOException()));
            Assert.Equal(SkillErrorCodes.RuntimeFailed, ExceptionToErrorCodeMapper.Map(new InvalidOperationException()));
        }

        [Fact]
        public void StableAcrossLocalizedMessagesAndWrappingChains()
        {
            Gen<(string msg, int depth)> cases =
                from msg in Gen.OneOfConst("boom", "错误发生", "une erreur", "", "  spaced  ", "line1\nline2")
                from depth in Gen.Int[0, 4]
                select (msg, depth);

            cases.Sample(c =>
            {
                Assert.Equal(
                    SkillErrorCodes.ExecutionTimedOut,
                    ExceptionToErrorCodeMapper.Map(Wrap(new TimeoutException(c.msg), c.depth)));
                Assert.Equal(
                    SkillErrorCodes.ResponseWriteFailed,
                    ExceptionToErrorCodeMapper.Map(Wrap(new IOException(c.msg), c.depth)));
                Assert.Equal(
                    SkillErrorCodes.RuntimeFailed,
                    ExceptionToErrorCodeMapper.Map(Wrap(new InvalidOperationException(c.msg), c.depth)));
            }, iter: 200);
        }

        static Exception Wrap(Exception inner, int depth)
        {
            Exception current = inner;
            for (int i = 0; i < depth; i++)
            {
                current = (i % 2 == 0)
                    ? new AggregateException(current)
                    : new TargetInvocationException(current);
            }
            return current;
        }
    }
}
