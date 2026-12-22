// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using CsCheck;
using Xunit;
using AiMo.Common.Execution;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 执行种类准入的不变量(task 1.3b/8.3):阶段0 只跑代码 lane,Operation 一律以稳定码挡在编译与取目标之前。
    /// </summary>
    public class ExecutionKindPolicyTests
    {
        [Fact]
        public void CodeLanes_AreEnabled()
        {
            Assert.True(ExecutionKindPolicy.IsEnabled(ExecutionKind.CSharpCode, out string csharpError));
            Assert.Equal("", csharpError);

            Assert.True(ExecutionKindPolicy.IsEnabled(ExecutionKind.GhCode, out string ghError));
            Assert.Equal("", ghError);
        }

        [Fact]
        public void Operation_IsEnabled()
        {
            Assert.True(ExecutionKindPolicy.IsEnabled(ExecutionKind.Operation, out string errorCode));
            Assert.Equal("", errorCode);
        }

        [Fact]
        public void RequestsThatOmitTheKind_AreTreatedAsCodeByTheCurrentWire()
        {
            // 别把「枚举默认 = Operation」错当成「漏填 kind 的请求会被挡下」:两个请求类型的属性初始值
            // 都是 CSharpCode,所以 wire 上不带 kind 的请求走的是代码 lane。这是当前 ps1 wire 的既定行为,
            // 在此固化以免有人照着枚举默认值推错结论;8.6 换 v2 wire 后再决定是否改成必填。
            Assert.Equal(ExecutionKind.CSharpCode, new ExecutionRequest().Kind);
            Assert.Equal(ExecutionKind.CSharpCode, new SkillRunRequest().Kind);
            Assert.True(ExecutionKindPolicy.IsEnabled(new ExecutionRequest().Kind, out _));
        }

        [Fact]
        public void EveryUnrecognisedKind_IsRejectedRatherThanExecuted()
        {
            // wire 上来的整数可以是任何值。未定义种类必须 fail-closed —— 放行等于拿未知语义去动用户文档。
            Gen.Int[-8, 8].Sample(raw =>
            {
                var kind = (ExecutionKind)raw;
                bool enabled = ExecutionKindPolicy.IsEnabled(kind, out string errorCode);
                bool isDefined = kind == ExecutionKind.CSharpCode
                    || kind == ExecutionKind.GhCode
                    || kind == ExecutionKind.Operation;

                return enabled == isDefined
                    && (enabled ? errorCode.Length == 0 : errorCode == SkillErrorCodes.InvalidRequest);
            }, iter: 200);
        }
    }
}
