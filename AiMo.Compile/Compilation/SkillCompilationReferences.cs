// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using Microsoft.CodeAnalysis;

namespace AiMo.Compile.Compilation
{
    /// <summary>编译引用集助手。给出当前运行时核心 BCL 引用,调用方在其上追加 RhinoCommon/Grasshopper。</summary>
    public static class SkillCompilationReferences
    {
        /// <summary>
        /// 当前运行时核心 BCL 的**引用程序集路径**。
        ///
        /// 必须走 <c>TRUSTED_PLATFORM_ASSEMBLIES</c> 而不是 <c>typeof(object).Assembly.Location</c>:
        /// .NET 8 上后者是实现程序集 <c>System.Private.CoreLib</c>,而 RhinoCommon 8 的签名引用的是
        /// <c>System.Runtime</c> **门面**程序集 —— 只给实现程序集会让每个用到 Object/ValueType/Guid 的
        /// 表达式都报 CS0012(2026-07-26 e2e 实测)。TPA 列表两者都含。
        ///
        /// 这是**全仓唯一**的核心引用来源:脚本最终要加载进 Rhino 8 的 .NET 8 进程,
        /// 编译期与运行期的核心程序集必须同源。曾经按注册表找 net48 的 mscorlib —— 那是 Rhino 7 时代的假设,
        /// 与 net8 的 RhinoCommon 混编即 CS0012。
        /// </summary>
        public static IReadOnlyList<string> RuntimeCorePaths()
        {
            var paths = new List<string>();
            if (AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") is string trustedPlatformAssemblies)
            {
                foreach (string path in trustedPlatformAssemblies.Split(Path.PathSeparator))
                {
                    if (path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase) && File.Exists(path))
                    {
                        paths.Add(path);
                    }
                }
            }
            if (paths.Count == 0)
            {
                // 兜底:TPA 缺失(单文件发布等)时至少给出实现程序集,让编译报"缺引用"而不是整个崩掉。
                // 但单文件发布下 Assembly.Location 本身就是空串 —— 直接塞进去会让 CreateFromFile 抛,
                // 反而比"缺引用"更难诊断,所以空就不塞。
                string implementation = typeof(object).Assembly.Location;
                if (!string.IsNullOrEmpty(implementation))
                {
                    paths.Add(implementation);
                }
            }
            return paths;
        }

        /// <summary>
        /// <see cref="RuntimeCorePaths"/> 的 <see cref="MetadataReference"/> 形式(不带 XML 文档)。
        /// 需要签名帮助的编辑器路径请自行用带 <see cref="DocumentationProvider"/> 的方式包装这些路径。
        /// </summary>
        public static IReadOnlyList<MetadataReference> RuntimeCore()
        {
            var references = new List<MetadataReference>();
            foreach (string path in RuntimeCorePaths())
            {
                references.Add(MetadataReference.CreateFromFile(path));
            }
            return references;
        }
    }
}
