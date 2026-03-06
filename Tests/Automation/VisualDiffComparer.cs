using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;

namespace NeonTransit.Tests.Automation;

internal sealed class VisualDiffComparer
{
    public VisualComparisonResult Compare(string expectedPath, string actualPath, string diffPath, double maxNormalizedRmse)
    {
        using Image<Rgba32> expected = Image.Load<Rgba32>(expectedPath);
        using Image<Rgba32> actual = Image.Load<Rgba32>(actualPath);

        if (expected.Width != actual.Width || expected.Height != actual.Height)
        {
            return new VisualComparisonResult(
                Matches: false,
                NormalizedRmse: double.PositiveInfinity,
                FailureReason: $"Image dimensions differ. expected={expected.Width}x{expected.Height} actual={actual.Width}x{actual.Height}",
                DiffPath: null);
        }

        using var diff = new Image<Rgba32>(expected.Width, expected.Height);

        double squaredError = 0.0;
        for (int y = 0; y < expected.Height; y++)
        {
            for (int x = 0; x < expected.Width; x++)
            {
                Rgba32 expectedPixel = expected[x, y];
                Rgba32 actualPixel = actual[x, y];

                int dr = Math.Abs(expectedPixel.R - actualPixel.R);
                int dg = Math.Abs(expectedPixel.G - actualPixel.G);
                int db = Math.Abs(expectedPixel.B - actualPixel.B);
                int da = Math.Abs(expectedPixel.A - actualPixel.A);

                squaredError += (dr * dr) + (dg * dg) + (db * db) + (da * da);
                diff[x, y] = new Rgba32(
                    (byte)Math.Min(255, dr * 4),
                    (byte)Math.Min(255, dg * 4),
                    (byte)Math.Min(255, db * 4),
                    255);
            }
        }

        double pixelComponents = expected.Width * expected.Height * 4.0;
        double normalizedRmse = Math.Sqrt(squaredError / pixelComponents) / 255.0;

        if (normalizedRmse > maxNormalizedRmse)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(diffPath)!);
            diff.SaveAsPng(diffPath);
            return new VisualComparisonResult(
                Matches: false,
                NormalizedRmse: normalizedRmse,
                FailureReason: $"Normalized RMSE {normalizedRmse:0.000000} exceeded threshold {maxNormalizedRmse:0.000000}.",
                DiffPath: diffPath);
        }

        return new VisualComparisonResult(
            Matches: true,
            NormalizedRmse: normalizedRmse,
            FailureReason: null,
            DiffPath: null);
    }
}

internal sealed record VisualComparisonResult(
    bool Matches,
    double NormalizedRmse,
    string? FailureReason,
    string? DiffPath);
