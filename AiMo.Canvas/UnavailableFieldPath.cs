// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Canvas
{
    /// <summary>
    /// 不可得字段必须来自封闭词汇表；任意自由文本都会让两个采集源对同一个缺失事实写出无法比较的名称。
    /// </summary>
    public static class UnavailableFieldPath
    {
        public const string WireGraphObjectCategory = "wireGraph.objects[].category";

        public const string WireGraphObjectSubCategory = "wireGraph.objects[].subCategory";

        /// <summary>
        /// 归档里 <c>param_input</c> / <c>param_output</c> 的 item 全集是
        /// <c>Access, Description, Hidden, InstanceGuid, InternalExpression, Mapping, Name, NickName, Optional, Source, SourceCount</c>
        /// —— 没有类型名。它是活对象的运行时属性，归档不持久化，离线来源下只能标为不可得。
        /// ⛔ 不得用空串冒充"这个端口没有类型"。
        /// </summary>
        public const string WireGraphInputTypeName = "wireGraph.objects[].inputs[].typeName";

        public const string WireGraphOutputTypeName = "wireGraph.objects[].outputs[].typeName";

        public const string PurposeText = "purpose.text";

        public const string Libraries = "libraries";

        public const string UnitLibraryIds = "units[].libraryIds";

        public static bool IsKnown(string path)
        {
            return string.Equals(path, WireGraphObjectCategory, StringComparison.Ordinal)
                || string.Equals(path, WireGraphObjectSubCategory, StringComparison.Ordinal)
                || string.Equals(path, WireGraphInputTypeName, StringComparison.Ordinal)
                || string.Equals(path, WireGraphOutputTypeName, StringComparison.Ordinal)
                || string.Equals(path, PurposeText, StringComparison.Ordinal)
                || string.Equals(path, Libraries, StringComparison.Ordinal)
                || string.Equals(path, UnitLibraryIds, StringComparison.Ordinal);
        }

        /// <summary>在结果越过契约边界前拒绝拼写错误，避免把永久未知的“新路径”悄悄写进协议。</summary>
        public static void Validate(string[] paths)
        {
            if (paths == null) throw new ArgumentNullException(nameof(paths));

            foreach (string path in paths)
            {
                if (!IsKnown(path))
                {
                    throw new ArgumentException($"Unknown unavailable-field path: '{path ?? "<null>"}'.", nameof(paths));
                }
            }
        }
    }
}
