using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class TriangulatedHeightFieldTests
{
    [Fact]
    public void Sample_InterpolatesLowerRightTriangle()
    {
        var heights = new float[,]
        {
            { 0f, 30f },
            { 10f, 20f },
        };
        var field = new TriangulatedHeightField(size: 10f, subdivisions: 1, heights);

        float height = field.Sample(x: 2.5f, z: -2.5f);

        Assert.Equal(10f, height, 3);
    }

    [Fact]
    public void Sample_InterpolatesUpperLeftTriangle()
    {
        var heights = new float[,]
        {
            { 0f, 30f },
            { 10f, 20f },
        };
        var field = new TriangulatedHeightField(size: 10f, subdivisions: 1, heights);

        float height = field.Sample(x: -2.5f, z: 2.5f);

        Assert.Equal(20f, height, 3);
    }
}
