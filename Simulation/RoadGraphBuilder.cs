using Godot;

namespace NeonTransit.Simulation;

public static class RoadGraphBuilder
{
    private const uint GraphSeedSalt = 0x47525048;

    /// <summary>
    /// Build a RoadGraph from the v0.1 road network.
    /// </summary>
    public static RoadGraph Build(
        RoadGenerator.RoadNetwork network,
        FastNoiseLite noise,
        float heightScale,
        uint seed)
    {
        var graph = new RoadGraph();
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ GraphSeedSalt;

        float[] xLines = network.XLines;
        float[] zLines = network.ZLines;

        var nodeIds = new int[zLines.Length, xLines.Length];
        int nextNodeId = 0;

        for (int row = 0; row < zLines.Length; row++)
        {
            for (int col = 0; col < xLines.Length; col++)
            {
                float x = xLines[col];
                float z = zLines[row];
                float y = TerrainGenerator.SampleHeight(noise, heightScale, x, z);

                bool isBoundary = row == 0 || row == zLines.Length - 1
                    || col == 0 || col == xLines.Length - 1;

                float lightChance = isBoundary ? 0.6f : 0.15f;
                bool hasLight = rng.Randf() < lightChance;

                int id = nextNodeId++;
                nodeIds[row, col] = id;
                graph.AddNode(new RoadGraph.Node
                {
                    Id = id,
                    Position = new Vector3(x, y, z),
                    HasTrafficLight = hasLight,
                    IsArterial = isBoundary,
                });
            }
        }

        const float arterialSpeed = 14.0f;
        const float sideStreetSpeed = 8.0f;

        int nextEdgeId = 0;

        foreach (var (row, col) in network.HorizontalSegments)
        {
            int fromNode = nodeIds[row, col];
            int toNode = nodeIds[row, col + 1];
            bool isArterial = row == 0 || row == zLines.Length - 1;
            int lanes = isArterial ? 2 : 1;
            float speed = isArterial ? arterialSpeed : sideStreetSpeed;

            var fromPos = graph.Nodes[fromNode].Position;
            var toPos = graph.Nodes[toNode].Position;
            float length = fromPos.DistanceTo(toPos);
            var direction = (toPos - fromPos).Normalized();
            var perpendicular = new Vector3(-direction.Z, 0, direction.X);

            graph.AddEdge(new RoadGraph.Edge
            {
                Id = nextEdgeId++,
                FromNodeId = fromNode,
                ToNodeId = toNode,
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
                FromNodeId = toNode,
                ToNodeId = fromNode,
                LanesForward = lanes,
                Length = length,
                SpeedLimit = speed,
                Start = toPos,
                End = fromPos,
                Direction = -direction,
                Perpendicular = -perpendicular,
            });
        }

        foreach (var (col, row) in network.VerticalSegments)
        {
            int fromNode = nodeIds[row, col];
            int toNode = nodeIds[row + 1, col];
            bool isArterial = col == 0 || col == xLines.Length - 1;
            int lanes = isArterial ? 2 : 1;
            float speed = isArterial ? arterialSpeed : sideStreetSpeed;

            var fromPos = graph.Nodes[fromNode].Position;
            var toPos = graph.Nodes[toNode].Position;
            float length = fromPos.DistanceTo(toPos);
            var direction = (toPos - fromPos).Normalized();
            var perpendicular = new Vector3(-direction.Z, 0, direction.X);

            graph.AddEdge(new RoadGraph.Edge
            {
                Id = nextEdgeId++,
                FromNodeId = fromNode,
                ToNodeId = toNode,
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
                FromNodeId = toNode,
                ToNodeId = fromNode,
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
