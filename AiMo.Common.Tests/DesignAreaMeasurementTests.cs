// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common;

public class DesignAreaMeasurementTests
{
    [Fact] public void ConvertsSquaredUnitsAndPreservesFar()
    {
        var floor = DesignAreaMeasurement.SquareMeters(new[] { 1700000d, 1700000d }, .001);
        var site = DesignAreaMeasurement.SquareMeters(new[] { 1000000d }, .001);
        Assert.Equal(3.4, floor / site, 10);
    }
    [Fact] public void RejectsDuplicatesAndCrossSetOverlap()
    {
        var id = Guid.NewGuid();
        Assert.Throws<ArgumentException>(() => DesignAreaMeasurement.ValidateIds(new[] { id }, new[] { id }));
        Assert.Throws<ArgumentException>(() => DesignAreaMeasurement.ValidateIds(new[] { id, id }, new[] { Guid.NewGuid() }));
        Assert.Throws<ArgumentException>(() => DesignAreaMeasurement.ValidateIds(Array.Empty<Guid>(), new[] { id }));
    }
    [Theory] [InlineData(0)] [InlineData(-1)] [InlineData(double.NaN)] [InlineData(double.PositiveInfinity)]
    public void RejectsInvalidArea(double area) => Assert.Throws<ArgumentException>(() => DesignAreaMeasurement.SquareMeters(new[] { area }, 1));
    [Fact] public void RejectsOverflowAndUnknownUnits()
    {
        Assert.Throws<ArgumentException>(() => DesignAreaMeasurement.SquareMeters(new[] { double.MaxValue }, 1000));
        Assert.Throws<ArgumentException>(() => DesignAreaMeasurement.SquareMeters(new[] { 1d }, 0));
    }
}
