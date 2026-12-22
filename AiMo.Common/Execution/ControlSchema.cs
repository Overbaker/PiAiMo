// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Common.Execution
{
    /// <summary>v2 契约的 schema 版本标识。不提供旧格式双读。</summary>
    public static class ControlSchema
    {
        public const string SkillRunV2 = "aimo.skill-run/v2";
        public const string ExecutionV2 = "aimo.execution/v2";
    }

    /// <summary>撤销策略(预留字符串枚举位;块C 实现 per-run undo)。</summary>
    public static class UndoPolicies
    {
        public const string None = "none";
        public const string PerRun = "per-run";
    }
}
