// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Rhino.DocObjects;
using Rhino.Geometry;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>布尔运算(3 条)。语义统一为「用结果取代输入」—— 与 Rhino 的 _Boolean* 命令一致。</summary>
    sealed class BooleanOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;

        /// <summary>
        /// 1.1.0 (host-integration 9.2): KeepInputs moved to the request envelope; omitted = keep the inputs.
        /// Before, it was a required field here whose default (false, as in the Rhino command) differed from the
        /// curve operations' (true); the envelope has one documented default for all ten operations.
        /// </summary>
        public sealed class BooleanParameters
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();

            /// <summary>差集/交集的第二组。并集忽略此字段。</summary>
            public Guid[] SubtractIds { get; set; } = Array.Empty<Guid>();

            public ToleranceOverride? Tolerance { get; set; }
        }

        public sealed class BooleanResult
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
            public int Count { get; set; }
        }

        protected override void Register()
        {
            Add<BooleanParameters, BooleanResult>(
                "boolean_union", "1.1.0", OperationMutability.Mutating,
                (context, p) => Run(context, p, (a, b, tol) => Brep.CreateBooleanUnion(a.Concat(b), tol), needsSecond: false));

            Add<BooleanParameters, BooleanResult>(
                "boolean_difference", "1.1.0", OperationMutability.Mutating,
                (context, p) => Run(context, p, Brep.CreateBooleanDifference, needsSecond: true));

            Add<BooleanParameters, BooleanResult>(
                "boolean_intersection", "1.1.0", OperationMutability.Mutating,
                (context, p) => Run(context, p, Brep.CreateBooleanIntersection, needsSecond: true));
        }

        static BooleanResult Run(
            RhinoOperationContext context, BooleanParameters parameters,
            Func<IEnumerable<Brep>, IEnumerable<Brep>, double, Brep[]> combine, bool needsSecond)
        {
            if (parameters.Ids.Length == 0)
            {
                throw new ArgumentException("'ids' must contain at least one solid.");
            }
            if (needsSecond && parameters.SubtractIds.Length == 0)
            {
                throw new ArgumentException("'subtractIds' must contain at least one solid for this operation.");
            }
            if (!needsSecond && parameters.Ids.Length + parameters.SubtractIds.Length < 2)
            {
                throw new ArgumentException("A union needs at least two solids.");
            }

            // 先整批解析再动手:一条 id 打错就不该留下半批删除。
            Brep[] first = parameters.Ids.Select(context.RequireBrep).ToArray();
            Brep[] second = parameters.SubtractIds.Select(context.RequireBrep).ToArray();
            context.ThrowIfCancelled();

            Brep[] produced = combine(first, second, context.ToleranceOr(parameters.Tolerance?.Absolute ?? 0));
            if (produced == null || produced.Length == 0)
            {
                // 布尔失败在 Rhino 里非常常见(自交、缝隙、容差)。报失败而不是静默产出空集,
                // 否则调用方会以为「做了,只是没结果」。
                throw new InvalidOperationException(
                    "The boolean operation produced no result; check that the inputs are closed solids and intersect.");
            }

            Guid[] ids = context.AddAll(produced, new ObjectAttributes());
            if (!context.KeepInputs)
            {
                context.DeleteAll(parameters.Ids.Concat(parameters.SubtractIds));
            }
            return new BooleanResult { Ids = ids, Count = ids.Length };
        }
    }
}
