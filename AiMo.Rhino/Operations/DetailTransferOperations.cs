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
    public sealed class DetailTransferOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;
        public sealed class Mapping
        {
            public string CoverageKey { get; set; }
            public Guid SourceId { get; set; }
            public Guid TargetId { get; set; }
            public double[] RigidTransform { get; set; }
            public int? EndAxis { get; set; }
            public double? EndDepth { get; set; }
            public double[][] PreservedEndTransforms { get; set; }
        }
        public sealed class ProtectedObject
        {
            public Guid ObjectId { get; set; }
            public string Fingerprint { get; set; }
        }
        public sealed class Parameters
        {
            public Guid[] CaptureBaselineIds { get; set; }
            public string BaselineExecutionId { get; set; }
            public bool? CaptureWholeDocument { get; set; }
            public Guid[] AllowedVisibilityChanges { get; set; }
            public Mapping[] Mappings { get; set; }
            public string[] ExpectedCoverage { get; set; }
            public string[] SkippedCoverage { get; set; }
            public ProtectedObject[] ProtectedObjects { get; set; }
        }
        public sealed class Result
        {
            public string Version { get; set; } = "1.0.0";
            public string Kind { get; set; } = "detail_transfer_quality";
            public bool Passed { get; set; }
            public bool WholeDocumentBaseline { get; set; }
            public Guid[] AllowedVisibilityChanges { get; set; }
            public string[] Failures { get; set; }
            public ProtectedObject[] ProtectedObjects { get; set; }
            public Mapping[] Mappings { get; set; }
            public string[] CompletedCoverage { get; set; }
            public string[] ExpectedCoverage { get; set; }
            public string Units { get; set; }
            public double Tolerance { get; set; }
        }
        protected override void Register()
        {
            Add<Parameters, Result>("verify_detail_transfer", "1.0.0", OperationMutability.ReadOnly, Verify);
        }
        static string Fingerprint(RhinoObject obj, RhinoOperationContext context, bool allowVisibilityChange = false, int depth = 0)
        {
            if (obj == null || obj.IsDeleted) return "missing";
            if (depth > 32) throw new InvalidOperationException("Block definition nesting exceeds verification budget");
            var attributes = obj.Attributes.Duplicate();
            if (allowVisibilityChange && attributes.Mode == ObjectMode.Hidden) attributes.Mode = ObjectMode.Normal;
            string geometry;
            try { geometry = obj.Geometry?.ToJSON(new global::Rhino.FileIO.SerializationOptions()); }
            catch (Exception error)
            {
                throw new InvalidOperationException("detail_fingerprint_unavailable:" + obj.Id, error);
            }
            string value = attributes.ToJSON(new global::Rhino.FileIO.SerializationOptions());
            var layer = context.Document.Layers[obj.Attributes.LayerIndex];
            value += ":layer:" + layer.ToJSON(new global::Rhino.FileIO.SerializationOptions());
            foreach (int index in new[] { obj.Attributes.MaterialIndex, layer.RenderMaterialIndex })
                if (index >= 0 && index < context.Document.Materials.Count)
                    value += ":material:" + context.Document.Materials[index].ToJSON(new global::Rhino.FileIO.SerializationOptions());
            if (obj is InstanceObject instance)
                value += ":" + string.Join(",", instance.InstanceDefinition.GetObjects().OrderBy(x => x.Id).Select(x => x.Id + ":" + Fingerprint(x, context, false, depth + 1)));
            return DetailTransferQuality.CreateFingerprint(obj.Id, geometry, value);
        }
        static DetailTransferQuality.Topology Topology(GeometryBase geometry)
        {
            Brep owned = null;
            var brep = geometry as Brep;
            if (geometry is Extrusion extrusion) brep = owned = extrusion.ToBrep();
            try
            {
                if (brep != null) return new DetailTransferQuality.Topology {
                    Supported = true, Valid = brep.IsValid, Solid = brep.IsSolid, SolidOrientation = (int)brep.SolidOrientation,
                    NakedEdges = brep.Edges.Count(x => x.Valence == EdgeAdjacency.Naked),
                    NonManifoldEdges = brep.Edges.Count(x => x.Valence == EdgeAdjacency.NonManifold)
                };
                if (geometry is Mesh mesh) return new DetailTransferQuality.Topology {
                    Supported = true, Valid = mesh.IsValid, Solid = mesh.IsClosed, SolidOrientation = mesh.SolidOrientation(),
                    NakedEdges = mesh.GetNakedEdges()?.Length ?? 0,
                    NonManifoldEdges = mesh.IsManifold(true, out _, out _) ? 0 : 1
                };
                return new DetailTransferQuality.Topology { Valid = geometry?.IsValid == true };
            }
            finally { owned?.Dispose(); }
        }
        static bool ValidBlock(InstanceObject instance, int depth)
        {
            if (depth > 32 || !instance.Geometry.IsValid || instance.InstanceDefinition == null) return false;
            var objects = instance.InstanceDefinition.GetObjects();
            return objects.Length > 0 && objects.All(obj => obj.Geometry.IsValid && (!(obj is InstanceObject nested) || ValidBlock(nested, depth + 1)));
        }
        static double[] Matrix(Transform t) => new[] { t.M00,t.M01,t.M02,t.M03,t.M10,t.M11,t.M12,t.M13,t.M20,t.M21,t.M22,t.M23,t.M30,t.M31,t.M32,t.M33 };
        static Result Verify(RhinoOperationContext context, Parameters parameters)
        {
            var mappings = parameters.Mappings ?? Array.Empty<Mapping>();
            var protectedObjects = parameters.ProtectedObjects ?? Array.Empty<ProtectedObject>();
            DetailTransferQuality.RequireExpandedBaseline(parameters.BaselineExecutionId, protectedObjects.Length);
            var capture = parameters.CaptureWholeDocument == true
                ? context.Document.Objects.GetObjectList(new ObjectEnumeratorSettings {
                    NormalObjects = true, LockedObjects = true, HiddenObjects = true,
                    ActiveObjects = true, ReferenceObjects = true, IncludeLights = true,
                    VisibleFilter = false, DeletedObjects = false, IdefObjects = false
                }).Select(x => x.Id).ToArray()
                : parameters.CaptureBaselineIds ?? Array.Empty<Guid>();
            if (mappings.Length > 4096 || protectedObjects.Length > 16384 || capture.Length > 16384)
                throw new ArgumentException("detail transfer verification exceeds bounded object budget");
            var failures = new List<string>();
            var completed = new List<string>();
            var snapshots = new List<ProtectedObject>();
            var visibility = new HashSet<Guid>(parameters.AllowedVisibilityChanges ?? Array.Empty<Guid>());
            foreach (var id in capture)
            {
                context.ThrowIfCancelled();
                var obj = context.Document.Objects.FindId(id);
                snapshots.Add(new ProtectedObject { ObjectId = id, Fingerprint = Fingerprint(obj, context, visibility.Contains(id)) });
                if (obj == null) failures.Add("baseline_object_missing:" + id);
            }
            if (mappings.Length == 0) failures.Add("mappings_missing");
            if (protectedObjects.Length == 0) failures.Add("protected_baseline_missing");
            foreach (var item in protectedObjects)
            {
                context.ThrowIfCancelled();
                if (item == null || string.IsNullOrWhiteSpace(item.Fingerprint) || item.Fingerprint == "missing" || Fingerprint(context.Document.Objects.FindId(item.ObjectId), context, visibility.Contains(item.ObjectId)) != item.Fingerprint)
                    failures.Add("protected_object_changed:" + item?.ObjectId);
            }
            var targets = new HashSet<Guid>();
            foreach (var map in mappings)
            {
                context.ThrowIfCancelled();
                if (map == null) { failures.Add("mapping_null"); continue; }
                int before = failures.Count;
                string prefix = map.CoverageKey + ":" + map.TargetId + ":";
                var source = context.Document.Objects.FindId(map.SourceId);
                var target = context.Document.Objects.FindId(map.TargetId);
                if (source == null || target == null) { failures.Add(prefix + "object_missing"); continue; }
                if (source.Id == target.Id || !targets.Add(target.Id) || protectedObjects.Any(x => x != null && x.ObjectId == target.Id)) failures.Add(prefix + "target_not_new_or_unique");
                if (!protectedObjects.Any(x => x != null && x.ObjectId == source.Id)) failures.Add(prefix + "source_baseline_missing");
                if (source is InstanceObject sourceBlock && target is InstanceObject targetBlock)
                {
                    if (sourceBlock.InstanceDefinition.Id != targetBlock.InstanceDefinition.Id) failures.Add(prefix + "block_definition_changed");
                    if (!sourceBlock.InstanceXform.TryGetInverse(out var inverse) || !DetailTransferQuality.IsRigid(Matrix(targetBlock.InstanceXform * inverse))) failures.Add(prefix + "block_scaled_or_sheared");
                    if (!ValidBlock(sourceBlock, 0) || !ValidBlock(targetBlock, 0)) failures.Add(prefix + "block_invalid");
                }
                else
                {
                    foreach (var failure in DetailTransferQuality.Compare(Topology(source.Geometry), Topology(target.Geometry))) failures.Add(prefix + failure);
                    // Rigid reuse proves all geometry; adapted solids must prove both full endpoint regions.
                    if (map.PreservedEndTransforms != null)
                    {
                        if (!PreservedEnds(source.Geometry, target.Geometry, map, context.Document.ModelAbsoluteTolerance)) failures.Add(prefix + "endpoint_geometry_changed_or_unresolved");
                    }
                    else if (!DetailTransferQuality.IsRigid(map.RigidTransform)) failures.Add(prefix + "detail_invariants_unverified");
                    else
                    {
                        var transform = new Transform(1.0);
                        for (int r = 0; r < 4; r++) for (int c = 0; c < 4; c++) transform[r,c] = map.RigidTransform[r*4+c];
                        using (var copy = source.Geometry.Duplicate())
                        {
                            bool transformed = copy.Transform(transform);
                            if (transformed) NormalizeSolidOrientation(copy, Topology(source.Geometry).SolidOrientation);
                            if (!transformed || !GeometryBase.GeometryEquals(copy, target.Geometry)) failures.Add(prefix + "detail_geometry_changed");
                        }
                    }
                }
                var sa = source.Attributes; var ta = target.Attributes;
                if (sa.LayerIndex != ta.LayerIndex || sa.MaterialIndex != ta.MaterialIndex || sa.MaterialSource != ta.MaterialSource || sa.ColorSource != ta.ColorSource || sa.ObjectColor != ta.ObjectColor)
                    failures.Add(prefix + "appearance_attributes_changed");
                if (failures.Count == before) completed.Add(map.CoverageKey);
            }
            failures.AddRange(DetailTransferQuality.CheckCoverage(parameters.ExpectedCoverage, completed.ToArray(), parameters.SkippedCoverage));
            return new Result { AllowedVisibilityChanges = visibility.ToArray(), WholeDocumentBaseline = parameters.CaptureWholeDocument == true, Passed = failures.Count == 0, Failures = failures.ToArray(), ProtectedObjects = snapshots.ToArray(), Mappings = mappings, CompletedCoverage = completed.Distinct().ToArray(), ExpectedCoverage = parameters.ExpectedCoverage ?? Array.Empty<string>(), Units = context.Document.ModelUnitSystem.ToString(), Tolerance = context.Document.ModelAbsoluteTolerance };
        }

        static Transform ReadTransform(double[] values)
        {
            var transform = new Transform(1.0);
            for (int r = 0; r < 4; r++) for (int c = 0; c < 4; c++) transform[r,c] = values[r*4+c];
            return transform;
        }
        static Brep AsBrep(GeometryBase geometry) => geometry is Brep brep ? brep.DuplicateBrep() : (geometry as Extrusion)?.ToBrep();
        static double Coordinate(Point3d point, int axis) => axis == 0 ? point.X : axis == 1 ? point.Y : point.Z;
        static void SetCoordinate(ref Point3d point, int axis, double value)
        {
            if (axis == 0) point.X = value; else if (axis == 1) point.Y = value; else point.Z = value;
        }
        static void NormalizeSolidOrientation(GeometryBase geometry, int expected)
        {
            if (expected != 1 && expected != -1) return;
            if (geometry is Brep brep && brep.IsSolid && (int)brep.SolidOrientation != expected) brep.Flip();
            if (geometry is Mesh mesh && mesh.IsClosed && mesh.SolidOrientation() != expected) mesh.Flip(true, true, true);
        }

        static double[][] PlanarPolygon(BrepFace face, double tolerance)
        {
            if (!face.TryGetPlane(out _, tolerance) || face.Loops.Count != 1 || face.Loops[0].LoopType != BrepLoopType.Outer) return null;
            var trims = face.Loops[0].Trims;
            if (trims.Count < 3) return null;
            var starts = new List<Point3d>(); var ends = new List<Point3d>();
            foreach (var trim in trims)
            {
                var edge = trim.Edge;
                if (edge == null || (trim.TrimType != BrepTrimType.Mated && trim.TrimType != BrepTrimType.Boundary) || !edge.IsLinear(tolerance)) return null;
                starts.Add(trim.IsReversed() ? edge.PointAtEnd : edge.PointAtStart);
                ends.Add(trim.IsReversed() ? edge.PointAtStart : edge.PointAtEnd);
            }
            for (int i = 0; i < starts.Count; i++)
                if (ends[i].DistanceTo(starts[(i + 1) % starts.Count]) > tolerance) return null;
            return starts.Select(p => new[] { p.X, p.Y, p.Z }).ToArray();
        }
        static bool SamePlanarBoundary(Brep a, Brep b, double tolerance)
        {
            if (a.Faces.Count != b.Faces.Count) return false;
            var polygonsA = a.Faces.Select(face => PlanarPolygon(face, tolerance)).ToArray();
            var polygonsB = b.Faces.Select(face => PlanarPolygon(face, tolerance)).ToArray();
            if (polygonsA.Any(p => p == null) || polygonsB.Any(p => p == null)) return false;
            var used = new HashSet<int>();
            foreach (var polygon in polygonsA)
            {
                int match = -1;
                for (int i = 0; i < polygonsB.Length; i++)
                    if (!used.Contains(i) && DetailTransferQuality.SamePolygon(polygon, polygonsB[i], tolerance)) { match = i; break; }
                if (match < 0) return false;
                used.Add(match);
            }
            return true;
        }
        static bool SameEndpointRegions(Brep[] a, Brep[] b, double tolerance)
        {
            if (a.Length != b.Length) return false;
            // These are owned intersection outputs. Shrink only their unused underlying surface domains.
            foreach (var region in a.Concat(b)) region.Faces.ShrinkFaces();
            if (a.Concat(b).Any(region => !region.IsValid || !region.IsSolid)) return false;
            var used = new HashSet<int>();
            foreach (var source in a)
            {
                int match = -1;
                for (int i = 0; i < b.Length; i++)
                    if (!used.Contains(i) && (source.IsDuplicate(b[i], tolerance) || SamePlanarBoundary(source, b[i], tolerance))) { match = i; break; }
                if (match < 0) return false;
                used.Add(match);
            }
            return true;
        }

        // Compare full endpoint solids, not just their bounding boxes or a few sampled vertices.
        static bool PreservedEnds(GeometryBase sourceGeometry, GeometryBase targetGeometry, Mapping map, double tolerance)
        {
            if (map.PreservedEndTransforms.Length != 2 || map.EndAxis == null || map.EndAxis < 0 || map.EndAxis > 2 || map.EndDepth == null || double.IsNaN(map.EndDepth.Value) || double.IsInfinity(map.EndDepth.Value)) return false;
            using (var source = AsBrep(sourceGeometry))
            using (var target = AsBrep(targetGeometry))
            {
                if (source == null || target == null || !source.IsSolid || !target.IsSolid) return false;
                int axis = map.EndAxis.Value;
                var bounds = source.GetBoundingBox(true);
                double low = Coordinate(bounds.Min, axis), high = Coordinate(bounds.Max, axis), depth = map.EndDepth.Value;
                if (depth <= tolerance * 10 || depth * 2 >= high - low) return false;
                for (int end = 0; end < 2; end++)
                {
                    var values = map.PreservedEndTransforms[end];
                    if (!DetailTransferQuality.IsRigid(values) || !ReadTransform(values).TryGetInverse(out var inverse)) return false;
                    using (var alignedTarget = target.DuplicateBrep())
                    {
                        if (!alignedTarget.Transform(inverse)) return false;
                        NormalizeSolidOrientation(alignedTarget, (int)source.SolidOrientation);
                        var targetBounds = alignedTarget.GetBoundingBox(true);
                        var slab = DetailTransferQuality.EndpointSlabBounds(
                            new[] {bounds.Min.X,bounds.Min.Y,bounds.Min.Z,bounds.Max.X,bounds.Max.Y,bounds.Max.Z},
                            new[] {targetBounds.Min.X,targetBounds.Min.Y,targetBounds.Min.Z,targetBounds.Max.X,targetBounds.Max.Y,targetBounds.Max.Z},
                            axis, depth, end == 1, tolerance);
                        using (var box = new BoundingBox(new Point3d(slab[0],slab[1],slab[2]),new Point3d(slab[3],slab[4],slab[5])).ToBrep())
                        {
                        var a = Brep.CreateBooleanIntersection(source, box, tolerance);
                        var b = Brep.CreateBooleanIntersection(alignedTarget, box, tolerance);
                        try
                        {
                            if (a == null || b == null || a.Length == 0 || b.Length == 0 || a.Any(x => !x.IsValid || !x.IsSolid) || b.Any(x => !x.IsValid || !x.IsSolid)) return false;
                            if (SameEndpointRegions(a, b, tolerance)) continue;
                            var ab = Brep.CreateBooleanDifference(a, b, tolerance);
                            var ba = Brep.CreateBooleanDifference(b, a, tolerance);
                            try
                            {
                                // Boolean failure is null; only empty symmetric difference proves equality.
                                if (ab == null || ba == null || ab.Length != 0 || ba.Length != 0) return false;
                            }
                            finally { if (ab != null) foreach (var item in ab) item.Dispose(); if (ba != null) foreach (var item in ba) item.Dispose(); }
                        }
                        finally { if (a != null) foreach (var item in a) item.Dispose(); if (b != null) foreach (var item in b) item.Dispose(); }
                        }
                    }
                }
                return true;
            }
        }

        /// <summary>Never substitute an uncapped fragment after a failed cap of a formerly solid source.</summary>
        public static Brep RequirePreservedClosure(Brep source, Brep candidate, double tolerance)
        {
            if (source == null || candidate == null || !source.IsValid || !candidate.IsValid) throw new InvalidOperationException("Invalid source or candidate");
            var result = candidate.DuplicateBrep();
            if (source.IsSolid && !result.IsSolid)
            {
                var capped = result.CapPlanarHoles(tolerance);
                result.Dispose();
                result = capped;
            }
            if (result == null || !result.IsValid || (source.IsSolid && !result.IsSolid))
            { result?.Dispose(); throw new InvalidOperationException("solid_closure_lost: cap failed; candidate must not be added"); }
            return result;
        }
    }
}
