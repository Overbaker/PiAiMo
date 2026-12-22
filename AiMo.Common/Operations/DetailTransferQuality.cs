// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Common.Operations
{
    /// <summary>Source-aware decisions shared by the native verifier and deterministic tests.</summary>
    public static class DetailTransferQuality
    {
        /// <summary>Unavailable geometry evidence must never become a comparable fingerprint.</summary>
        public static string CreateFingerprint(Guid objectId, string? geometrySerialization, string metadata)
        {
            if (string.IsNullOrWhiteSpace(geometrySerialization))
                throw new InvalidOperationException("detail_fingerprint_unavailable:" + objectId);
            string value = geometrySerialization + ":" + metadata;
            using (var hash = System.Security.Cryptography.SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(System.Text.Encoding.UTF8.GetBytes(value))).Replace("-", "");
        }

        public sealed class Topology
        {
            public bool Valid { get; set; }
            public bool Supported { get; set; }
            public bool Solid { get; set; }
            public int SolidOrientation { get; set; }
            public int NakedEdges { get; set; }
            public int NonManifoldEdges { get; set; }
        }

        public static bool SamePolygon(double[][] a, double[][] b, double tolerance)
        {
            if (a == null || b == null || a.Length < 3 || a.Length != b.Length || tolerance <= 0 || double.IsNaN(tolerance) || double.IsInfinity(tolerance)) return false;
            if (a.Concat(b).Any(p => p == null || p.Length != 3 || p.Any(x => double.IsNaN(x) || double.IsInfinity(x)))) return false;
            for (int offset = 0; offset < b.Length; offset++)
                foreach (int direction in new[] { 1, -1 })
                {
                    bool match = true;
                    for (int i = 0; i < a.Length && match; i++)
                    {
                        var q = b[(offset + direction * i + b.Length) % b.Length];
                        // Normalize before squaring: finite coordinates/tolerances can still
                        // overflow to Infinity <= Infinity or underflow to 0 <= 0.
                        double distanceSquared = 0;
                        for (int k = 0; k < 3; k++)
                        {
                            double delta = (a[i][k] - q[k]) / tolerance;
                            distanceSquared += delta * delta;
                        }
                        match = distanceSquared <= 1;
                    }
                    if (match) return true;
                }
            return false;
        }

        public static double[] EndpointSlabBounds(double[] sourceBounds, double[] alignedTargetBounds, int axis, double depth, bool highEnd, double tolerance)
        {
            var bounds = new double[6];
            for (int i = 0; i < 3; i++)
            {
                bounds[i] = Math.Min(sourceBounds[i], alignedTargetBounds[i]) - tolerance * 10;
                bounds[i + 3] = Math.Max(sourceBounds[i + 3], alignedTargetBounds[i + 3]) + tolerance * 10;
            }
            if (highEnd) bounds[axis] = sourceBounds[axis + 3] - depth;
            else bounds[axis + 3] = sourceBounds[axis] + depth;
            return bounds;
        }

        public static void RequireExpandedBaseline(string baselineExecutionId, int protectedObjectCount)
        {
            if (!string.IsNullOrWhiteSpace(baselineExecutionId) && protectedObjectCount == 0)
                throw new ArgumentException("baseline_reference_unresolved: Cloud must expand the authorized baseline before native dispatch");
        }

        public static string[] Compare(Topology source, Topology target)
        {
            var failures = new List<string>();
            if (!source.Supported || !target.Supported) failures.Add("unsupported_topology");
            if (!source.Valid) failures.Add("source_invalid");
            if (!target.Valid) failures.Add("target_invalid");
            if (source.Solid && !target.Solid) failures.Add("solid_closure_lost");
            if (source.Solid && source.SolidOrientation != 1 && source.SolidOrientation != -1) failures.Add("source_solid_orientation_unknown");
            if (target.Solid && target.SolidOrientation != 1 && target.SolidOrientation != -1) failures.Add("target_solid_orientation_unknown");
            if (source.Solid && target.Solid && source.SolidOrientation != target.SolidOrientation) failures.Add("solid_orientation_changed");
            if (target.NakedEdges > source.NakedEdges) failures.Add("naked_edges_increased");
            if (target.NonManifoldEdges > 0) failures.Add("non_manifold_target");
            return failures.ToArray();
        }

        public static string[] CheckCoverage(string[] expected, string[] completed, string[] skipped)
        {
            var failures = new List<string>();
            if (expected == null || expected.Length == 0) failures.Add("coverage_missing");
            var wanted = expected ?? Array.Empty<string>();
            if (wanted.Any(string.IsNullOrWhiteSpace) || wanted.Distinct(StringComparer.Ordinal).Count() != wanted.Length)
                failures.Add("coverage_invalid");
            var done = new HashSet<string>(completed ?? Array.Empty<string>(), StringComparer.Ordinal);
            foreach (var key in wanted.Where(key => !done.Contains(key))) failures.Add("coverage_unresolved:" + key);
            foreach (var key in skipped ?? Array.Empty<string>()) failures.Add("coverage_skipped:" + key);
            foreach (var key in done.Where(key => !wanted.Contains(key))) failures.Add("coverage_undeclared:" + key);
            return failures.ToArray();
        }

        // Dimensionless orthonormal columns: translations/rotations/reflections only, no scale or shear.
        public static bool IsRigid(double[] matrix, double tolerance = 1e-8)
        {
            if (matrix == null || matrix.Length != 16 || matrix.Any(x => double.IsNaN(x) || double.IsInfinity(x))) return false;
            if (Math.Abs(matrix[12]) > tolerance || Math.Abs(matrix[13]) > tolerance || Math.Abs(matrix[14]) > tolerance || Math.Abs(matrix[15] - 1) > tolerance) return false;
            for (int i = 0; i < 3; i++)
                for (int j = i; j < 3; j++)
                {
                    double dot = 0;
                    for (int k = 0; k < 3; k++) dot += matrix[k * 4 + i] * matrix[k * 4 + j];
                    if (Math.Abs(dot - (i == j ? 1 : 0)) > tolerance) return false;
                }
            return true;
        }
    }
}
