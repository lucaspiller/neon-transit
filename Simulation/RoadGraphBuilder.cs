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

        int nextEdgeId = 0;
        foreach (var segment in network.Segments)
        {
            var fromPos = network.Nodes[segment.FromNodeId].Position;
            var toPos = network.Nodes[segment.ToNodeId].Position;
            float length = fromPos.DistanceTo(toPos);
            if (length < 0.01f)
            {
                continue;
            }

            var direction = (toPos - fromPos).Normalized();
            var perpendicular = new Vector3(-direction.Z, 0, direction.X);
            int lanes = segment.IsArterial ? 2 : 1;
            float speed = segment.IsArterial ? arterialSpeed : sideStreetSpeed;

            graph.AddEdge(new RoadGraph.Edge
            {
                Id = nextEdgeId++,
                FromNodeId = segment.FromNodeId,
                ToNodeId = segment.ToNodeId,
                LanesForward = lanes,
                Length = length,
                SpeedLimit = speed,
                Start = fromPos,
                End = toPos,
                Direction = direction,
                Perpendicular = perpendicular,
            });

            graph.AddEdge(new RoadGraph.Edge
            {
                Id = nextEdgeId++,
                FromNodeId = segment.ToNodeId,
                ToNodeId = segment.FromNodeId,
                LanesForward = lanes,
                Length = length,
                SpeedLimit = speed,
                Start = toPos,
                End = fromPos,
                Direction = -direction,
                Perpendicular = -perpendicular,
            });
        }

        return graph;
    }
}
