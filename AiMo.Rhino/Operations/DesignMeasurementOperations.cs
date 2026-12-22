// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using Rhino;
using Rhino.Geometry;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>Measures explicitly selected planar footprints; does not infer regulatory GFA.</summary>
    public sealed class DesignMeasurementOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;
        public sealed class Parameters
        {
            public string ResourceId { get; set; }
            public Guid[] FloorObjectIds { get; set; }
            public Guid[] SiteObjectIds { get; set; }
            public long DocumentGeneration { get; set; }
        }
        public sealed class Measurement
        {
            public string metric { get; set; }
            public string unit { get; set; } = "m2";
            public double value { get; set; }
            public string resourceId { get; set; }
            public string version { get; set; }
        }
        public sealed class Result
        {
            public Guid DocumentId { get; set; }
            public long CurrentGeneration { get; set; }
            public Guid[] FloorObjectIds { get; set; }
            public Guid[] SiteObjectIds { get; set; }
            public string Method { get; set; } = "explicit-planar-object-area";
            public Measurement[] designMeasurements { get; set; }
        }
        protected override void Register() => Add<Parameters, Result>("measure_design_areas", "1.0.0", OperationMutability.ReadOnly, Measure);
        static Result Measure(RhinoOperationContext context, Parameters p)
        {
            DesignAreaMeasurement.ValidateIds(p.FloorObjectIds, p.SiteObjectIds);
            if (string.IsNullOrWhiteSpace(p.ResourceId) || p.ResourceId.Length > 256) throw new ArgumentException("ResourceId is required.");
            var doc = context.Document ?? throw new InvalidOperationException("A resolved document is required.");
            long generation = RhinoTargetGenerations.Current(doc.RuntimeSerialNumber);
            if (p.DocumentGeneration <= 0 || p.DocumentGeneration != generation) throw new InvalidOperationException("TargetGenerationMismatch");
            if (doc.ModelUnitSystem == UnitSystem.None || doc.ModelUnitSystem == UnitSystem.CustomUnits) throw new InvalidOperationException("Unsupported document units.");
            double scale = RhinoMath.UnitScale(doc.ModelUnitSystem, UnitSystem.Meters);
            Func<Guid[], double> sum = ids => DesignAreaMeasurement.SquareMeters(Areas(context, ids), scale);
            double floor = sum(p.FloorObjectIds), site = sum(p.SiteObjectIds);
            context.ThrowIfCancelled();
            if (RhinoTargetGenerations.Current(doc.RuntimeSerialNumber) != generation) throw new InvalidOperationException("TargetGenerationMismatch");
            return new Result {
                DocumentId = RhinoDocumentIdentityMap.Shared.IdFor(doc.RuntimeSerialNumber), CurrentGeneration = generation,
                FloorObjectIds = p.FloorObjectIds.ToArray(), SiteObjectIds = p.SiteObjectIds.ToArray(),
                designMeasurements = new[] {
                    new Measurement { metric = "grossFloorArea", value = floor, resourceId = p.ResourceId, version = "generation:" + generation },
                    new Measurement { metric = "siteArea", value = site, resourceId = p.ResourceId, version = "generation:" + generation }
                }
            };
        }
        static IEnumerable<double> Areas(RhinoOperationContext context, Guid[] ids)
        {
            foreach (var id in ids)
            {
                context.ThrowIfCancelled();
                var obj = context.Document.Objects.FindId(id);
                if (obj == null || obj.IsDeleted) throw new ArgumentException("Selected object is missing from the resolved document: " + id);
                AreaMassProperties area = null;
                if (obj.Geometry is Curve curve && curve.IsClosed && curve.IsPlanar(context.Document.ModelAbsoluteTolerance))
                    area = AreaMassProperties.Compute(curve);
                else if (obj.Geometry is Brep brep && brep.Faces.Count == 1 && brep.Faces[0].IsPlanar(context.Document.ModelAbsoluteTolerance))
                    area = AreaMassProperties.Compute(brep);
                if (area == null) throw new ArgumentException("Selected object must be a closed planar curve or single planar Brep face: " + id);
                using (area) { yield return area.Area; }
            }
        }
    }
}
