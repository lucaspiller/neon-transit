using Godot;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace NeonTransit;

public static partial class OrganicRoadGenerator
{
    private const float SmallRoadWidth = 3.1f;
    private const float MediumRoadWidth = 6.6f;

    public enum RoadClass
    {
        Small,
        Medium,
    }

    public struct RoadNode
    {
        public int Id;
        public Vector3 Position;
        public bool IsArterial;
        public bool IsDistrictCentre;
        public int DistrictId;
    }

    public struct RoadSegment
    {
        public int FromNodeId;
        public int ToNodeId;
        public bool IsArterial;
        public RoadClass Class;
    }

    public struct OrganicRoadNetwork
    {
        public Node3D RootNode;
        public List<RoadNode> Nodes;
        public List<RoadSegment> Segments;
        public List<List<Vector3>> SegmentProfiles;
    }

    public static bool TryFindClosestRoadInScreenSpace(
        IReadOnlyList<IReadOnlyList<Vector2>> projectedProfiles,
        Vector2 screenPoint,
        float maxDistancePixels,
        out int segmentIndex,
        out float distancePixels)
    {
        segmentIndex = -1;
        distancePixels = maxDistancePixels;

        for (int i = 0; i < projectedProfiles.Count; i++)
        {
            IReadOnlyList<Vector2> profile = projectedProfiles[i];
            for (int pointIndex = 0; pointIndex < profile.Count - 1; pointIndex++)
            {
                float distance = DistancePointToSegment(screenPoint, profile[pointIndex], profile[pointIndex + 1]);
                if (distance > distancePixels)
                {
                    continue;
                }

                segmentIndex = i;
                distancePixels = distance;
            }
        }

        return segmentIndex >= 0;
    }

    public static string DescribeRoadForDebug(OrganicRoadNetwork network, int segmentIndex)
    {
        RoadSegment segment = network.Segments[segmentIndex];
        List<Vector3> profile = network.SegmentProfiles[segmentIndex];
        float length = 0f;
        for (int i = 0; i < profile.Count - 1; i++)
        {
            length += profile[i].DistanceTo(profile[i + 1]);
        }

        var builder = new StringBuilder();
        builder.Append("[debug-road] ");
        builder.AppendFormat(CultureInfo.InvariantCulture, "segment_index={0} ", segmentIndex);
        builder.AppendFormat(CultureInfo.InvariantCulture, "from_node={0} ", segment.FromNodeId);
        builder.AppendFormat(CultureInfo.InvariantCulture, "to_node={0} ", segment.ToNodeId);
        builder.AppendFormat(CultureInfo.InvariantCulture, "class={0} ", segment.Class);
        builder.AppendFormat(CultureInfo.InvariantCulture, "arterial={0} ", segment.IsArterial);
        builder.AppendFormat(CultureInfo.InvariantCulture, "width={0:0.###} ", SurfaceWidth(segment.IsArterial));
        builder.AppendFormat(CultureInfo.InvariantCulture, "length={0:0.###} ", length);
        builder.AppendFormat(CultureInfo.InvariantCulture, "profile_points={0} ", profile.Count);
        builder.Append("profile=");

        for (int i = 0; i < profile.Count; i++)
        {
            if (i > 0)
            {
                builder.Append(" -> ");
            }

            Vector3 point = profile[i];
            builder.AppendFormat(
                CultureInfo.InvariantCulture,
                "({0:0.###},{1:0.###},{2:0.###})",
                point.X,
                point.Y,
                point.Z);
        }

        return builder.ToString();
    }

    public static RoadClass ResolveRoadClass(bool isArterial)
    {
        return isArterial ? RoadClass.Medium : RoadClass.Small;
    }

    public static float SurfaceWidth(bool isArterial)
    {
        return SurfaceWidth(ResolveRoadClass(isArterial));
    }

    public static float SurfaceWidth(RoadClass roadClass)
    {
        return roadClass == RoadClass.Medium ? MediumRoadWidth : SmallRoadWidth;
    }

    private static float DistancePointToSegment(Vector2 point, Vector2 from, Vector2 to)
    {
        float dx = to.X - from.X;
        float dy = to.Y - from.Y;
        float lengthSquared = dx * dx + dy * dy;
        if (lengthSquared <= 0.0001f)
        {
            return MathF.Sqrt(DistanceSquared(point, from));
        }

        float t = ((point.X - from.X) * dx + (point.Y - from.Y) * dy) / lengthSquared;
        t = Math.Clamp(t, 0f, 1f);
        Vector2 projected = new(from.X + dx * t, from.Y + dy * t);
        return MathF.Sqrt(DistanceSquared(point, projected));
    }

    private static float DistanceSquared(Vector2 a, Vector2 b)
    {
        float dx = a.X - b.X;
        float dy = a.Y - b.Y;
        return dx * dx + dy * dy;
    }
}
