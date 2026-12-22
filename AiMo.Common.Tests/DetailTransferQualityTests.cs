// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;

namespace AiMo.Common.Tests;
public class DetailTransferQualityTests
{
    [Theory]
    [InlineData(null)] [InlineData("")] [InlineData(" \r\n")]
    public void UnavailableGeometryRefusesBaselineCapture(string? geometry)
    {
        var id = Guid.NewGuid();
        var baseline = new Dictionary<Guid, string>();
        var error = Assert.Throws<InvalidOperationException>(() =>
            baseline.Add(id, DetailTransferQuality.CreateFingerprint(id, geometry, "attributes:layer:material")));
        Assert.Equal("detail_fingerprint_unavailable:" + id, error.Message);
        Assert.Empty(baseline);
    }

    [Theory]
    [InlineData(null)] [InlineData("")] [InlineData(" \r\n")]
    public void UnavailableGeometryCannotPassProtectedObjectVerification(string? geometry)
    {
        var id = Guid.NewGuid();
        const string metadata = "attributes:layer:material";
        string baseline = DetailTransferQuality.CreateFingerprint(id, "serialized original", metadata);
        bool verified = false;
        var error = Assert.Throws<InvalidOperationException>(() =>
            verified = DetailTransferQuality.CreateFingerprint(id, geometry, metadata) == baseline);
        Assert.Equal("detail_fingerprint_unavailable:" + id, error.Message);
        Assert.False(verified);
    }

    [Fact] public void AvailableGeometryPreservesFingerprintFormatAndDetectsChanges()
    {
        var id = Guid.NewGuid();
        const string geometry = "serialized geometry", metadata = "attributes:layer:material:definition";
        string expected = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes(geometry + ":" + metadata)));
        string baseline = DetailTransferQuality.CreateFingerprint(id, geometry, metadata);
        Assert.Equal(expected, baseline);
        Assert.Equal(baseline, DetailTransferQuality.CreateFingerprint(id, geometry, metadata));
        Assert.NotEqual(baseline, DetailTransferQuality.CreateFingerprint(id, "modified geometry", metadata));
        Assert.NotEqual(baseline, DetailTransferQuality.CreateFingerprint(id, geometry, "modified metadata"));
    }

    static DetailTransferQuality.Topology Solid() => new() { Valid = true, Supported = true, Solid = true, SolidOrientation = 1 };
    [Fact] public void CompletePolygonBoundaryMatchesCyclicOrderButNotEqualAreaDifferentShape()
    {
        double[][] square = {new[]{0.0,0,0},new[]{1.0,0,0},new[]{1.0,1,0},new[]{0.0,1,0}};
        double[][] reversed = {square[2],square[1],square[0],square[3]};
        double[][] equalAreaRectangle = {new[]{0.0,0,0},new[]{2.0,0,0},new[]{2.0,.5,0},new[]{0.0,.5,0}};
        Assert.True(DetailTransferQuality.SamePolygon(square,reversed,.001));
        Assert.False(DetailTransferQuality.SamePolygon(square,equalAreaRectangle,.001));
        var notch = new[] {square[0],square[1],new[]{.9,.9,0},square[3]};
        Assert.False(DetailTransferQuality.SamePolygon(square,notch,.001));
    }
    [Fact] public void EndpointSlabsIncludeTargetWingsAndOutwardExtensions()
    {
        double[] source = {0,0,0,1,1,10}, wing = {0,0,-2,3,1,20};
        var low = DetailTransferQuality.EndpointSlabBounds(source, wing, 2, 2, false, .001);
        Assert.True(low[3] > 3); Assert.True(low[2] < -2); Assert.Equal(2, low[5]);
        var high = DetailTransferQuality.EndpointSlabBounds(source, wing, 2, 2, true, .001);
        Assert.True(high[3] > 3); Assert.True(high[5] > 20); Assert.Equal(8, high[2]);
    }
    [Fact] public void PolygonComparisonChecksEveryCyclicOffsetAndBothDirections()
    {
        double[][] polygon = { new[] { 0.0, 0, 0 }, new[] { 3.0, 0, 0 }, new[] { 2.0, 1, 0 }, new[] { 0.0, 2, 0 } };
        foreach (int direction in new[] { 1, -1 })
            for (int offset = 0; offset < polygon.Length; offset++)
            {
                var reordered = Enumerable.Range(0, polygon.Length)
                    .Select(i => polygon[(offset + direction * i + polygon.Length) % polygon.Length]).ToArray();
                Assert.True(DetailTransferQuality.SamePolygon(polygon, reordered, .001));
            }
        // Same vertex set alone does not prove the same boundary.
        Assert.False(DetailTransferQuality.SamePolygon(polygon, new[] { polygon[0], polygon[2], polygon[1], polygon[3] }, .001));
    }
    [Theory]
    [InlineData(1e200, 1e199)]
    [InlineData(1e-200, 1e-210)]
    public void PolygonDistanceCannotOverflowOrUnderflowIntoAMatch(double scale, double tolerance)
    {
        double[][] polygon = { new[] { 0.0, 0, 0 }, new[] { scale, 0, 0 }, new[] { 0.0, scale, 0 } };
        var shifted = polygon.Select(p => new[] { p[0], p[1], scale }).ToArray();
        Assert.True(DetailTransferQuality.SamePolygon(polygon, polygon, tolerance));
        Assert.False(DetailTransferQuality.SamePolygon(polygon, shifted, tolerance));
    }
    [Fact] public void PolygonToleranceUsesThreeDimensionalEuclideanDistance()
    {
        double[][] polygon = { new[] { 0.0, 0, 0 }, new[] { 10.0, 0, 0 }, new[] { 0.0, 10, 0 } };
        Assert.True(DetailTransferQuality.SamePolygon(polygon, polygon.Select(p => new[] { p[0], p[1], .5 }).ToArray(), .5));
        Assert.False(DetailTransferQuality.SamePolygon(polygon, polygon.Select(p => new[] { p[0], p[1], .5001 }).ToArray(), .5));
        Assert.False(DetailTransferQuality.SamePolygon(polygon, polygon.Select(p => new[] { p[0] + .4, p[1] + .4, p[2] }).ToArray(), .5));
    }
    [Fact] public void MalformedPolygonEvidenceFailsClosed()
    {
        double[][] polygon = { new[] { 0.0, 0, 0 }, new[] { 1.0, 0, 0 }, new[] { 0.0, 1, 0 } };
        foreach (double tolerance in new[] { 0, -1, double.NaN, double.PositiveInfinity })
            Assert.False(DetailTransferQuality.SamePolygon(polygon, polygon, tolerance));
        foreach (double[][] invalid in new double[][][] { null, Array.Empty<double[]>(), polygon.Take(2).ToArray(),
            new[] { polygon[0], polygon[1], polygon[2], polygon[0] },
            new[] { polygon[0], polygon[1], null }, new[] { polygon[0], polygon[1], new[] { 0.0, 1 } },
            new[] { polygon[0], polygon[1], new[] { 0.0, double.NaN, 0 } },
            new[] { polygon[0], polygon[1], new[] { 0.0, 1, double.PositiveInfinity } } })
        {
            Assert.False(DetailTransferQuality.SamePolygon(polygon, invalid, .001));
            Assert.False(DetailTransferQuality.SamePolygon(invalid, polygon, .001));
        }
    }
    [Theory]
    [InlineData(0)] [InlineData(2)] [InlineData(-2)]
    public void UnknownSolidOrientationFailsEvenWhenBothSidesAgree(int orientation)
    {
        var source = Solid(); source.SolidOrientation = orientation;
        var target = Solid(); target.SolidOrientation = orientation;
        var failures = DetailTransferQuality.Compare(source, target);
        Assert.Contains("source_solid_orientation_unknown", failures);
        Assert.Contains("target_solid_orientation_unknown", failures);
    }
    [Theory]
    [InlineData(1)] [InlineData(-1)]
    public void KnownSolidOrientationIsPreservedIncludingInwardSources(int orientation)
    {
        var source = Solid(); source.SolidOrientation = orientation;
        var target = Solid(); target.SolidOrientation = orientation;
        Assert.Empty(DetailTransferQuality.Compare(source, target));
        target.SolidOrientation = -orientation;
        Assert.Contains("solid_orientation_changed", DetailTransferQuality.Compare(source, target));
    }
    [Fact] public void MirrorTransformIsRigidButDoesNotExcuseFlippedStoredSolids()
    {
        double[] mirror = { -1,0,0,2, 0,1,0,3, 0,0,1,4, 0,0,0,1 };
        Assert.True(DetailTransferQuality.IsRigid(mirror));
        var flipped = Solid(); flipped.SolidOrientation = -1;
        Assert.Contains("solid_orientation_changed", DetailTransferQuality.Compare(Solid(), flipped));
    }
    [Fact] public void NativeBaselineReferenceRequiresCloudExpansion()
    {
        Assert.Throws<ArgumentException>(() => DetailTransferQuality.RequireExpandedBaseline("baseline-execution", 0));
        DetailTransferQuality.RequireExpandedBaseline("baseline-execution", 1);
        DetailTransferQuality.RequireExpandedBaseline(null, 0);
    }
    [Fact] public void FailedCapCannotPassAsValidOpenFragment()
    {
        var fragment = new DetailTransferQuality.Topology { Valid = true, Supported = true, NakedEdges = 4 };
        Assert.Contains("solid_closure_lost", DetailTransferQuality.Compare(Solid(), fragment));
    }
    [Fact] public void IntendedOpenSurfaceIsAllowed()
    {
        var open = new DetailTransferQuality.Topology { Valid = true, Supported = true, NakedEdges = 4 };
        Assert.Empty(DetailTransferQuality.Compare(open, open));
    }
    [Fact] public void FlippedClosedSolidFailsDespiteIdenticalBoundary()
    {
        var flipped = Solid(); flipped.SolidOrientation = -1;
        Assert.Contains("solid_orientation_changed", DetailTransferQuality.Compare(Solid(), flipped));
    }
    [Fact] public void ValidControlPasses() => Assert.Empty(DetailTransferQuality.Compare(Solid(), Solid()));
    [Fact] public void MissingOrSkippedRegionCannotPass()
    {
        Assert.Contains("coverage_unresolved:rear", DetailTransferQuality.CheckCoverage(new[] { "front", "rear" }, new[] { "front" }, null));
        Assert.Contains("coverage_skipped:rear", DetailTransferQuality.CheckCoverage(new[] { "front" }, new[] { "front" }, new[] { "rear" }));
    }
    [Fact] public void UnknownTopologyCannotPass() => Assert.Contains("unsupported_topology", DetailTransferQuality.Compare(Solid(), new()));
    [Fact] public void ScaleAndShearCannotMasqueradeAsRigidTransfer()
    {
        double[] matrix = { 1,0,0,2, 0,1,0,3, 0,0,1,4, 0,0,0,1 };
        Assert.True(DetailTransferQuality.IsRigid(matrix));
        matrix[0] = 2;
        Assert.False(DetailTransferQuality.IsRigid(matrix));
        matrix[0] = 1; matrix[1] = .1;
        Assert.False(DetailTransferQuality.IsRigid(matrix));
    }
}
