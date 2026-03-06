using Godot;

namespace NeonTransit.Simulation;

public static class RoadGraphBuilder
{
    private const uint GraphSeedSalt = 0x47525048;

    public static RoadGraph Build(
        OrganicRoadGenerator.OrganicRoadNetwork network,
        uint seed)
    {
        var graph = new RoadGraph();
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ GraphSeedSalt;

        const float arterialSpeed = 14.0f;
        const float sideStreetSpeed = 8.0f;

        foreach (var roadNode in network.Nodes)
        {
            float lightChance = roadNode.IsArterial ? 0.5f : 0.12f;
            bool hasLight = rng.Randf() < lightChance;

            graph.AddNode(new RoadGraph.Node
            {
                Id = roadNode.Id,
                Position = roadNode.Position,
                HasTrafficLight = hasLight,
                IsArterial = roadNode.IsArterial,
            });
        }

        int nextNodeId = graph.Nodes.Count;
        int nextEdgeId = 0;
        for (int segmentIndex = 0; segmentIndex < network.Segments.Count; segmentIndex++)
        {
            var segment = network.Segments[segmentIndex];
            OrganicRoadGenerator.RoadClass sourceRoadClass = segment.Class;
            RoadGraph.RoadClass roadClass = ToGraphRoadClass(sourceRoadClass);
            int lanesPerDirection = sourceRoadClass == OrganicRoadGenerator.RoadClass.Medium ? 2 : 1;
            float speed = segment.IsArterial ? arterialSpeed : sideStreetSpeed;
            bool overtakingAllowed = sourceRoadClass == OrganicRoadGenerator.RoadClass.Medium;
            float renderedWidth = OrganicRoadGenerator.SurfaceWidth(sourceRoadClass);
            var profile = network.SegmentProfiles[segmentIndex]
                .Select(point => new RoadSurfacePath.Point3(point.X, point.Y, point.Z))
                .ToList();
            var profileSegments = RoadSurfacePath.BuildSegments(profile);
            if (profileSegments.Count == 0)
            {
                continue;
            }

            var nodeIds = new List<int>(profile.Count) { segment.FromNodeId };
            for (int i = 1; i < profile.Count - 1; i++)
            {
                Vector3 position = network.SegmentProfiles[segmentIndex][i];
                int nodeId = nextNodeId++;
                graph.AddNode(new RoadGraph.Node
                {
                    Id = nodeId,
                    Position = position,
                    HasTrafficLight = false,
                    IsArterial = segment.IsArterial,
                });
                nodeIds.Add(nodeId);
            }

            nodeIds.Add(segment.ToNodeId);

            for (int i = 0; i < profileSegments.Count; i++)
            {
                RoadSurfacePath.ProfileSegment profileSegment = profileSegments[i];
                var fromPos = new Vector3(profileSegment.Start.X, profileSegment.Start.Y, profileSegment.Start.Z);
                var toPos = new Vector3(profileSegment.End.X, profileSegment.End.Y, profileSegment.End.Z);
                var direction = new Vector3(profileSegment.DirectionX, 0f, profileSegment.DirectionZ);
                var perpendicular = new Vector3(profileSegment.PerpendicularX, 0f, profileSegment.PerpendicularZ);

                graph.AddEdge(new RoadGraph.Edge
                {
                    Id = nextEdgeId++,
                    FromNodeId = nodeIds[i],
                    ToNodeId = nodeIds[i + 1],
                    Class = roadClass,
                    LanesForward = lanesPerDirection,
                    LanesPerDirection = lanesPerDirection,
                    OvertakingAllowed = overtakingAllowed,
                    Length = profileSegment.Length,
                    SpeedLimit = speed,
                    Start = fromPos,
                    End = toPos,
                    Direction = direction,
                    Perpendicular = perpendicular,
                    RenderWidth = renderedWidth,
                });

                graph.AddEdge(new RoadGraph.Edge
                {
                    Id = nextEdgeId++,
                    FromNodeId = nodeIds[i + 1],
                    ToNodeId = nodeIds[i],
                    Class = roadClass,
                    LanesForward = lanesPerDirection,
                    LanesPerDirection = lanesPerDirection,
                    OvertakingAllowed = overtakingAllowed,
                    Length = profileSegment.Length,
                    SpeedLimit = speed,
                    Start = toPos,
                    End = fromPos,
                    Direction = -direction,
                    Perpendicular = -perpendicular,
                    RenderWidth = renderedWidth,
                });
            }
        }

        var connectionCounts = new Dictionary<int, HashSet<int>>();
        foreach (RoadGraph.Edge edge in graph.Edges)
        {
            if (!connectionCounts.TryGetValue(edge.ToNodeId, out HashSet<int>? incoming))
            {
                incoming = new HashSet<int>();
                connectionCounts[edge.ToNodeId] = incoming;
            }

            incoming.Add(edge.FromNodeId);
        }

        for (int nodeIndex = 0; nodeIndex < graph.Nodes.Count; nodeIndex++)
        {
            RoadGraph.Node node = graph.Nodes[nodeIndex];
            if (connectionCounts.TryGetValue(node.Id, out HashSet<int>? incoming))
            {
                node.HasCrossTrafficConflict = !node.HasTrafficLight && incoming.Count >= 3;
            }

            graph.Nodes[nodeIndex] = node;
        }

        return graph;
    }

    private static RoadGraph.RoadClass ToGraphRoadClass(OrganicRoadGenerator.RoadClass roadClass)
    {
        return roadClass == OrganicRoadGenerator.RoadClass.Medium
            ? RoadGraph.RoadClass.Medium
            : RoadGraph.RoadClass.Small;
    }
}
