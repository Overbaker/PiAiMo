// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Reflection;
using AiMo.Common.Execution;

namespace AiMo.Common.Errors
{
    /// <summary>
    /// 把边界异常统一映射为稳定 <see cref="SkillErrorCodes"/>(只看异常类型,与本地化消息/异常链无关)。
    /// ErrorDetail 可携带诊断文本,但不得改写 ErrorCode。
    /// </summary>
    public static class ExceptionToErrorCodeMapper
    {
        public static string Map(Exception exception)
        {
            switch (Unwrap(exception))
            {
                case OperationCanceledException _:
                    return SkillErrorCodes.ExecutionCancelled;
                case TimeoutException _:
                    return SkillErrorCodes.ExecutionTimedOut;
                case Newtonsoft.Json.JsonException _:
                case InvalidDataException _:            // 更具体的 IOException 子类,须先于 IOException
                case ArgumentException _:
                    return SkillErrorCodes.InvalidRequest;
                case UnauthorizedAccessException _:
                case IOException _:
                    return SkillErrorCodes.ResponseWriteFailed;
                default:
                    return SkillErrorCodes.RuntimeFailed;
            }
        }

        static Exception Unwrap(Exception exception)
        {
            // 剥离 Aggregate/TargetInvocation 包装取根因,使映射对异常链稳定。
            Exception current = exception;
            while (true)
            {
                if (current is AggregateException aggregate && aggregate.InnerException != null)
                {
                    current = aggregate.InnerException;
                    continue;
                }
                if (current is TargetInvocationException invocation && invocation.InnerException != null)
                {
                    current = invocation.InnerException;
                    continue;
                }
                return current;
            }
        }
    }
}
