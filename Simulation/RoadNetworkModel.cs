using Godot;
using System.Collections.Generic;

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
}
