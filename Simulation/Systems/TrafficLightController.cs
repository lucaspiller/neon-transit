using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class TrafficLightController
{
    private const uint TrafficLightSeedSalt = 0xCAFE;

    public sealed class LightState
    {
        public int NodeId;
        public Dictionary<int, int> ApproachGroups { get; init; } = new();
        public int ActiveGroup;
        public float CycleTimer;
        public float CycleDuration;
    }

    public Dictionary<int, LightState> Lights { get; } = new();

    public void Init(RoadGraph graph, uint seed)
    {
        Lights.Clear();

        for (int i = 0; i < graph.Nodes.Count; i++)
        {
            RoadGraph.Node node = graph.Nodes[i];
            if (!node.HasTrafficLight)
            {
                continue;
            }

            Lights[node.Id] = new LightState
            {
                NodeId = node.Id,
                ApproachGroups = BuildApproachGroups(node.Id, graph),
                ActiveGroup = 0,
                CycleTimer = 0.0f,
                CycleDuration = 45.0f + ((seed ^ TrafficLightSeedSalt ^ (uint)node.Id) % 10),
            };
        }
    }

    public void Tick(float dt)
    {
        var keys = new List<int>(Lights.Keys);
        foreach (int nodeId in keys)
        {
            LightState state = Lights[nodeId];
            state.CycleTimer += dt;
            if (state.CycleTimer >= state.CycleDuration)
            {
                state.CycleTimer -= state.CycleDuration;
                state.ActiveGroup = 1 - state.ActiveGroup;
            }
        }
    }

    public bool IsGreen(int nodeId, int fromEdgeId, RoadGraph graph)
    {
        if (!Lights.TryGetValue(nodeId, out LightState? state) || state == null)
        {
            return true;
        }

        if (!state.ApproachGroups.TryGetValue(fromEdgeId, out int edgeGroup))
        {
            return true;
        }

        return edgeGroup == state.ActiveGroup;
    }

    private static Dictionary<int, int> BuildApproachGroups(int nodeId, RoadGraph graph)
    {
        var incoming = graph.Edges
            .Where(edge => edge.ToNodeId == nodeId)
            .OrderBy(edge => edge.Id)
            .ToList();
        var groups = new Dictionary<int, int>(incoming.Count);
        if (incoming.Count == 0)
        {
            return groups;
        }

        Vector3 primaryAxis = SelectPrimaryCorridorAxis(incoming);
        foreach (RoadGraph.Edge edge in incoming)
        {
            float primaryWeight = MathF.Abs(Dot(edge.Direction, primaryAxis));
            float secondaryWeight = MathF.Abs(Dot(edge.Direction, new Vector3(-primaryAxis.Z, 0f, primaryAxis.X)));
            groups[edge.Id] = primaryWeight >= secondaryWeight ? 0 : 1;
        }

        return groups;
    }

    private static Vector3 SelectPrimaryCorridorAxis(List<RoadGraph.Edge> incoming)
    {
        RoadGraph.Edge longest = incoming[0];
        for (int i = 1; i < incoming.Count; i++)
        {
            if (incoming[i].Length > longest.Length)
            {
                longest = incoming[i];
            }
        }

        return longest.Direction;
    }

    private static float Dot(Vector3 a, Vector3 b)
    {
        return a.X * b.X + a.Y * b.Y + a.Z * b.Z;
    }
}
