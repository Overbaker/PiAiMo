// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Rhino;
using Rhino.DocObjects;
using Rhino.Geometry;
using Rhino.Geometry.Intersect;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>曲线与曲面生成(8 条)。全部遵循 design §15:世界坐标、目标文档单位与容差。</summary>
    sealed class CurveGeometryOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;

        // —— 参数 / 结果 ——

        public sealed class IdsResult
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
            public int Count { get; set; }
        }

        // 1.1.0 (host-integration 9.1 / 9.2): KeepInputs moved to the request envelope (context.KeepInputs, default
        // keep); semantically optional value fields are Nullable with the default stated on each.

        public sealed class LoftParameters
        {
            /// <summary>断面曲线,按放样顺序给出。</summary>
            public Guid[] CurveIds { get; set; } = Array.Empty<Guid>();

            /// <summary>Omitted = open loft (false).</summary>
            public bool? Closed { get; set; }
        }

        public sealed class ExtrudeParameters
        {
            public Guid CurveId { get; set; }
            public Point3 Direction { get; set; } = new Point3 { Z = 1 };

            /// <summary>
            /// 沿方向的长度。&gt;0 时把 <see cref="Direction"/> 单位化后乘以它。Omitted (or ≤ 0) = extrude by
            /// <see cref="Direction"/> exactly as given.
            /// </summary>
            public double? Distance { get; set; }

            /// <summary>Cap a closed planar profile. Omitted = false.</summary>
            public bool? Cap { get; set; }
        }

        public sealed class SweepParameters
        {
            public Guid RailId { get; set; }
            public Guid[] ShapeIds { get; set; } = Array.Empty<Guid>();

            /// <summary>Omitted = open sweep (false).</summary>
            public bool? Closed { get; set; }
            public ToleranceOverride? Tolerance { get; set; }
        }

        public sealed class OffsetCurveParameters
        {
            public Guid CurveId { get; set; }
            public double Distance { get; set; }

            /// <summary>偏移所在平面的法向。默认世界 Z。</summary>
            public Point3 PlaneNormal { get; set; } = new Point3 { Z = 1 };
            public ToleranceOverride? Tolerance { get; set; }
        }

        public sealed class PipeParameters
        {
            public Guid RailId { get; set; }
            public double Radius { get; set; }

            /// <summary>Round caps. Omitted = true.</summary>
            public bool? Cap { get; set; }
            public ToleranceOverride? Tolerance { get; set; }
        }

        public sealed class ProjectCurveParameters
        {
            public Guid[] CurveIds { get; set; } = Array.Empty<Guid>();
            public Guid[] TargetIds { get; set; } = Array.Empty<Guid>();
            public Point3 Direction { get; set; } = new Point3 { Z = -1 };
            public ToleranceOverride? Tolerance { get; set; }
        }

        public sealed class IntersectCurvesParameters
        {
            public Guid CurveA { get; set; }
            public Guid CurveB { get; set; }

            /// <summary>把交点加进文档。false = 只回报坐标。Omitted = false.</summary>
            public bool? Bake { get; set; }
            public ToleranceOverride? Tolerance { get; set; }
        }

        public sealed class IntersectCurvesResult
        {
            public Point3[] Points { get; set; } = Array.Empty<Point3>();
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
            public int Count { get; set; }
        }

        public sealed class SplitCurveParameters
        {
            public Guid CurveId { get; set; }

            /// <summary>归一化参数(0–1),按曲线定义域换算。</summary>
            public double[] Parameters { get; set; } = Array.Empty<double>();

            /// <summary>改用这些点在曲线上的最近参数来切。</summary>
            public Point3[] Points { get; set; } = Array.Empty<Point3>();
        }

        // —— 注册 ——

        protected override void Register()
        {
            Add<LoftParameters, IdsResult>("loft", "1.1.0", OperationMutability.Mutating, Loft);
            Add<ExtrudeParameters, IdsResult>("extrude_curve", "1.1.0", OperationMutability.Mutating, Extrude);
            Add<SweepParameters, IdsResult>("sweep1", "1.1.0", OperationMutability.Mutating, Sweep);
            Add<OffsetCurveParameters, IdsResult>("offset_curve", "1.1.0", OperationMutability.Mutating, Offset);
            Add<PipeParameters, IdsResult>("pipe", "1.1.0", OperationMutability.Mutating, Pipe);
            Add<ProjectCurveParameters, IdsResult>("project_curve", "1.1.0", OperationMutability.Mutating, Project);
            Add<IntersectCurvesParameters, IntersectCurvesResult>(
                "intersect_curves", "1.1.0", OperationMutability.Mutating, Intersect);
            Add<SplitCurveParameters, IdsResult>("split_curve", "1.1.0", OperationMutability.Mutating, Split);
        }

        // —— 实现 ——

        static IdsResult Loft(RhinoOperationContext context, LoftParameters parameters)
        {
            if (parameters.CurveIds.Length < 2)
            {
                throw new ArgumentException("A loft needs at least two section curves.");
            }
            Curve[] sections = parameters.CurveIds.Select(context.RequireCurve).ToArray();
            context.ThrowIfCancelled();

            Brep[] produced = Brep.CreateFromLoft(
                sections, Point3d.Unset, Point3d.Unset, LoftType.Normal, parameters.Closed == true);
            return Emit(context, produced, context.KeepInputs, parameters.CurveIds, "loft");
        }

        static IdsResult Extrude(RhinoOperationContext context, ExtrudeParameters parameters)
        {
            Curve curve = context.RequireCurve(parameters.CurveId);
            Vector3d direction = parameters.Direction.ToVector();
            if (direction.IsZero)
            {
                throw new ArgumentException("'direction' must not be a zero vector.");
            }
            double distance = parameters.Distance ?? 0;
            if (distance > 0)
            {
                direction.Unitize();
                direction *= distance;
            }

            Surface surface = Surface.CreateExtrusion(curve, direction)
                ?? throw new InvalidOperationException("The extrusion produced no surface.");
            Brep brep = surface.ToBrep();
            if (parameters.Cap == true && curve.IsClosed)
            {
                brep = brep.CapPlanarHoles(context.Document.ModelAbsoluteTolerance) ?? brep;
            }
            return Emit(context, new[] { brep }, context.KeepInputs, new[] { parameters.CurveId }, "extrusion");
        }

        static IdsResult Sweep(RhinoOperationContext context, SweepParameters parameters)
        {
            if (parameters.ShapeIds.Length == 0)
            {
                throw new ArgumentException("'shapeIds' must contain at least one profile curve.");
            }
            Curve rail = context.RequireCurve(parameters.RailId);
            Curve[] shapes = parameters.ShapeIds.Select(context.RequireCurve).ToArray();
            context.ThrowIfCancelled();

            Brep[] produced = Brep.CreateFromSweep(
                rail, shapes, parameters.Closed == true, context.ToleranceOr(parameters.Tolerance?.Absolute ?? 0));
            return Emit(context, produced, context.KeepInputs,
                parameters.ShapeIds.Concat(new[] { parameters.RailId }), "sweep");
        }

        static IdsResult Offset(RhinoOperationContext context, OffsetCurveParameters parameters)
        {
            if (Math.Abs(parameters.Distance) <= RhinoMath.ZeroTolerance)
            {
                throw new ArgumentException("'distance' must not be zero.");
            }
            Curve curve = context.RequireCurve(parameters.CurveId);
            Vector3d normal = parameters.PlaneNormal.ToVector();
            if (normal.IsZero)
            {
                throw new ArgumentException("'planeNormal' must not be a zero vector.");
            }

            Curve[] produced = curve.Offset(
                new Plane(curve.PointAtStart, normal),
                parameters.Distance,
                context.ToleranceOr(parameters.Tolerance?.Absolute ?? 0),
                CurveOffsetCornerStyle.Sharp);
            return Emit(context, produced, context.KeepInputs, new[] { parameters.CurveId }, "offset");
        }

        static IdsResult Pipe(RhinoOperationContext context, PipeParameters parameters)
        {
            RhinoOperationSupport.RequirePositive(parameters.Radius, "radius");
            Curve rail = context.RequireCurve(parameters.RailId);

            Brep[] produced = Brep.CreatePipe(
                rail,
                parameters.Radius,
                localBlending: false,
                cap: (parameters.Cap ?? true) ? PipeCapMode.Round : PipeCapMode.None,
                fitRail: false,
                absoluteTolerance: context.ToleranceOr(parameters.Tolerance?.Absolute ?? 0),
                angleToleranceRadians: context.AngleToleranceOr(parameters.Tolerance?.Angle ?? 0));
            return Emit(context, produced, context.KeepInputs, new[] { parameters.RailId }, "pipe");
        }

        static IdsResult Project(RhinoOperationContext context, ProjectCurveParameters parameters)
        {
            if (parameters.CurveIds.Length == 0 || parameters.TargetIds.Length == 0)
            {
                throw new ArgumentException("'curveIds' and 'targetIds' must both be non-empty.");
            }
            Curve[] curves = parameters.CurveIds.Select(context.RequireCurve).ToArray();
            Brep[] targets = parameters.TargetIds.Select(context.RequireBrep).ToArray();
            Vector3d direction = parameters.Direction.ToVector();
            if (direction.IsZero)
            {
                throw new ArgumentException("'direction' must not be a zero vector.");
            }
            context.ThrowIfCancelled();

            Curve[] produced = Curve.ProjectToBrep(
                curves, targets, direction, context.ToleranceOr(parameters.Tolerance?.Absolute ?? 0));
            return Emit(context, produced, context.KeepInputs, parameters.CurveIds, "projection");
        }

        static IntersectCurvesResult Intersect(
            RhinoOperationContext context, IntersectCurvesParameters parameters)
        {
            Curve a = context.RequireCurve(parameters.CurveA);
            Curve b = context.RequireCurve(parameters.CurveB);
            double tolerance = context.ToleranceOr(parameters.Tolerance?.Absolute ?? 0);

            CurveIntersections hits = Intersection.CurveCurve(a, b, tolerance, tolerance);
            var points = new List<Point3d>();
            if (hits != null)
            {
                foreach (IntersectionEvent hit in hits)
                {
                    points.Add(hit.PointA);
                }
                hits.Dispose();
            }

            var result = new IntersectCurvesResult
            {
                Count = points.Count,
                Points = points.Select(RhinoOperationSupport.FromPoint).ToArray(),
            };
            if (parameters.Bake == true && points.Count > 0)
            {
                result.Ids = context.AddAll(points.Select(p => (GeometryBase)new Point(p)), new ObjectAttributes());
            }
            return result;
        }

        static IdsResult Split(RhinoOperationContext context, SplitCurveParameters parameters)
        {
            Curve curve = context.RequireCurve(parameters.CurveId);

            double[] cuts = parameters.Points.Length > 0
                ? parameters.Points.Select(point =>
                    curve.ClosestPoint(point.ToPoint(), out double t)
                        ? t
                        : throw new ArgumentException("A split point has no projection onto the curve.")).ToArray()
                : parameters.Parameters.Select(normalized =>
                    normalized <= 0 || normalized >= 1
                        ? throw new ArgumentException("Split parameters must lie strictly between 0 and 1.")
                        : curve.Domain.ParameterAt(normalized)).ToArray();

            if (cuts.Length == 0)
            {
                throw new ArgumentException("Provide either 'parameters' or 'points' to split at.");
            }

            Curve[] produced = curve.Split(cuts);
            return Emit(context, produced, context.KeepInputs, new[] { parameters.CurveId }, "split");
        }

        /// <summary>
        /// 生成类操作的共同收尾:结果落文档、按需删输入。
        /// 空结果一律抛 —— 静默产出零个对象会被读成「做过了」,而实际什么都没发生。
        /// </summary>
        static IdsResult Emit<T>(
            RhinoOperationContext context, T[]? produced, bool keepInputs,
            IEnumerable<Guid> inputs, string what) where T : GeometryBase
        {
            if (produced == null || produced.Length == 0)
            {
                throw new InvalidOperationException($"The {what} produced no geometry.");
            }
            Guid[] ids = context.AddAll(produced, new ObjectAttributes());
            if (!keepInputs)
            {
                context.DeleteAll(inputs);
            }
            return new IdsResult { Ids = ids, Count = ids.Length };
        }
    }
}
