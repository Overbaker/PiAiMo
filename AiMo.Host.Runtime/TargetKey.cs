// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Targeting;
using System;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 目标身份值。运行租约只使用 ForRun 产出的文档级或宿主级规范键。
    /// </summary>
    public readonly struct TargetKey : IEquatable<TargetKey>
    {
        public Guid DocumentId { get; }
        public Guid InstanceId { get; }

        public TargetKey(Guid documentId, Guid instanceId)
        {
            DocumentId = documentId;
            InstanceId = instanceId;
        }

        /// <summary>
        /// 一次 run 该锁哪个键(task 7.3)。**文档级**,不带组件实例:
        /// 一次 typed operation 影响的是整块画布,按组件加锁会让两个操作同时改同一块画布,
        /// 而两者都以为自己独占。代码 lane 一并归一 —— 它解算的也是整篇文档。
        /// 宿主级(<see cref="TargetScope.Host"/>)没有画布,用全空键彼此互斥即可。
        /// </summary>
        public static TargetKey ForRun(TargetScope scope, Guid documentId) =>
            new TargetKey(scope == TargetScope.Host ? Guid.Empty : documentId, Guid.Empty);

        public bool Equals(TargetKey other)
        {
            return DocumentId == other.DocumentId && InstanceId == other.InstanceId;
        }

        public override bool Equals(object? obj)
        {
            return obj is TargetKey other && Equals(other);
        }

        public override int GetHashCode()
        {
            unchecked
            {
                return (DocumentId.GetHashCode() * 397) ^ InstanceId.GetHashCode();
            }
        }

        public override string ToString()
        {
            return DocumentId.ToString("N") + ":" + InstanceId.ToString("N");
        }
    }
}
