using System;
using System.Collections.Generic;
using System.Linq;

namespace NeonTransit.Simulation;

public static class OrganicRoadTopology
{
    public readonly record struct DistrictPoint(int Id, float X, float Z);
    public readonly record struct TopologyNode(int Id, float X, float Z);
    public readonly record struct TopologySegment(int FromId, int ToId, bool IsArterial);
    public readonly record struct PlanarizedNetwork(
        List<TopologyNode> Nodes,
        List<TopologySegment> Segments);

    public static List<GraphAlgorithms.WeightedEdge> BuildCandidateEdges(
        IReadOnlyList<DistrictPoint> districts,
        int maxNeighboursPerDistrict,
        float maxEdgeLength)
    {
        var edges = new Dictionary<(int From, int To), GraphAlgorithms.WeightedEdge>();
        float maxEdgeLengthSquared = maxEdgeLength * maxEdgeLength;
        int neighbourCount = Math.Max(1, maxNeighboursPerDistrict);

        for (int i = 0; i < districts.Count; i++)
        {
            DistrictPoint source = districts[i];
            var nearest = new List<(int Id, float Distance)>();

            for (int j = 0; j < districts.Count; j++)
            {
                if (i == j)
                {
                    continue;
                }

                float dx = source.X - districts[j].X;
                float dz = source.Z - districts[j].Z;
                float distanceSquared = dx * dx + dz * dz;
                if (distanceSquared > maxEdgeLengthSquared)
                {
                    continue;
                }

                nearest.Add((districts[j].Id, MathF.Sqrt(distanceSquared)));
            }

            foreach ((int targetId, float distance) in nearest
                .OrderBy(candidate => candidate.Distance)
                .Take(neighbourCount))
            {
                (int from, int to) key = NormalizeEdge(source.Id, targetId);
                edges[key] = new GraphAlgorithms.WeightedEdge(key.from, key.to, distance);
            }
        }

        return edges.Values.OrderBy(edge => edge.Weight).ToList();
    }

    public static List<GraphAlgorithms.WeightedEdge> BuildPerimeterRingEdges(
        IReadOnlyList<DistrictPoint> districts,
        int ringDistrictCount)
    {
        if (districts.Count < 3 || ringDistrictCount < 3)
        {
            return new List<GraphAlgorithms.WeightedEdge>();
        }

        float centreX = districts.Average(point => point.X);
        float centreZ = districts.Average(point => point.Z);

        var outer = districts
            .OrderByDescending(point => DistanceSquared(point.X, point.Z, centreX, centreZ))
            .Take(Math.Min(ringDistrictCount, districts.Count))
            .OrderBy(point => MathF.Atan2(point.Z - centreZ, point.X - centreX))
            .ToList();

        var edges = new List<GraphAlgorithms.WeightedEdge>(outer.Count);
        for (int i = 0; i < outer.Count; i++)
        {
            DistrictPoint from = outer[i];
            DistrictPoint to = outer[(i + 1) % outer.Count];
            (int a, int b) = NormalizeEdge(from.Id, to.Id);
            float distance = MathF.Sqrt(DistanceSquared(from.X, from.Z, to.X, to.Z));
            edges.Add(new GraphAlgorithms.WeightedEdge(a, b, distance));
        }

        return edges;
    }

    public static List<GraphAlgorithms.WeightedEdge> BuildArterialEdgeSet(
        IReadOnlyList<DistrictPoint> districts,
        uint seed,
        int maxNeighboursPerDistrict,
        float extraEdgeRatio)
    {
        if (districts.Count <= 1)
        {
            return new List<GraphAlgorithms.WeightedEdge>();
        }

        float maxEdgeLength = EstimateNeighbourhoodRadius(districts);
        int neighbourCount = Math.Max(1, maxNeighboursPerDistrict);
        List<GraphAlgorithms.WeightedEdge> candidates = new();
        List<GraphAlgorithms.WeightedEdge> chosen = new();

        while (neighbourCount < districts.Count)
        {
            candidates = BuildCandidateEdges(districts, neighbourCount, maxEdgeLength);
            foreach (GraphAlgorithms.WeightedEdge ringEdge in BuildPerimeterRingEdges(districts, Math.Min(5, districts.Count)))
            {
                (int from, int to) = NormalizeEdge(ringEdge.From, ringEdge.To);
                if (!candidates.Any(edge => edge.From == from && edge.To == to))
                {
                    candidates.Add(new GraphAlgorithms.WeightedEdge(from, to, ringEdge.Weight));
                }
            }

            chosen = GraphAlgorithms.MstPlusExtraEdges(
                districts.Count,
                candidates,
                extraEdgeRatio,
                seed ^ 0xA470u);

            if (GraphAlgorithms.MinimumSpanningTree(districts.Count, candidates).Count == districts.Count - 1)
            {
                return chosen;
            }

            neighbourCount++;
        }

        return chosen;
    }

    public static PlanarizedNetwork Planarize(
        IReadOnlyList<TopologyNode> nodes,
        IReadOnlyList<TopologySegment> segments,
        float snapTolerance)
    {
        const float epsilon = 0.0001f;
        var nodeLookup = nodes.ToDictionary(node => node.Id);
        var splitMap = new Dictionary<int, List<SplitPoint>>();
        var snappedConnectors = new List<ConnectorSegment>();
        for (int i = 0; i < segments.Count; i++)
        {
            TopologySegment segment = segments[i];
            TopologyNode start = nodeLookup[segment.FromId];
            TopologyNode end = nodeLookup[segment.ToId];
            splitMap[i] = new List<SplitPoint>
            {
                new(0f, start.X, start.Z),
                new(1f, end.X, end.Z),
            };
        }

        for (int i = 0; i < segments.Count; i++)
        {
            for (int j = i + 1; j < segments.Count; j++)
            {
                TopologySegment a = segments[i];
                TopologySegment b = segments[j];
                if (SharesEndpoint(a, b))
                {
                    continue;
                }

                if (TryIntersect(nodeLookup[a.FromId], nodeLookup[a.ToId], nodeLookup[b.FromId], nodeLookup[b.ToId], out var hit))
                {
                    AddSplit(splitMap[i], hit.TOnFirst, hit.X, hit.Z, snapTolerance);
                    AddSplit(splitMap[j], hit.TOnSecond, hit.X, hit.Z, snapTolerance);
                }
            }
        }

        for (int i = 0; i < segments.Count; i++)
        {
            for (int j = 0; j < segments.Count; j++)
            {
                if (i == j)
                {
                    continue;
                }

                TopologySegment sourceSegment = segments[i];
                TopologySegment targetSegment = segments[j];
                TrySnapEndpoint(nodeLookup, sourceSegment.FromId, sourceSegment, targetSegment, splitMap, snappedConnectors, j, snapTolerance, epsilon);
                TrySnapEndpoint(nodeLookup, sourceSegment.ToId, sourceSegment, targetSegment, splitMap, snappedConnectors, j, snapTolerance, epsilon);
            }
        }

        var outputNodes = nodes
            .OrderBy(node => node.Id)
            .ToList();
        int nextId = outputNodes.Count == 0 ? 0 : outputNodes[^1].Id + 1;
        var outputSegments = new List<TopologySegment>();
        var emittedSegments = new HashSet<(int From, int To, bool IsArterial)>();

        for (int segmentIndex = 0; segmentIndex < segments.Count; segmentIndex++)
        {
            TopologySegment segment = segments[segmentIndex];
            List<SplitPoint> ordered = splitMap[segmentIndex]
                .OrderBy(point => point.T)
                .ToList();
            ordered = DeduplicateSplits(ordered, snapTolerance);

            for (int i = 0; i < ordered.Count - 1; i++)
            {
                SplitPoint from = ordered[i];
                SplitPoint to = ordered[i + 1];
                if (DistanceSquared(from.X, from.Z, to.X, to.Z) <= epsilon * epsilon)
                {
                    continue;
                }

                int fromId = FindOrAddNode(outputNodes, ref nextId, from.X, from.Z);
                int toId = FindOrAddNode(outputNodes, ref nextId, to.X, to.Z);
                if (fromId == toId)
                {
                    continue;
                }

                (int a, int b) = NormalizeEdge(fromId, toId);
                if (!emittedSegments.Add((a, b, segment.IsArterial)))
                {
                    continue;
                }

                outputSegments.Add(new TopologySegment(a, b, segment.IsArterial));
            }
        }

        foreach (ConnectorSegment connector in snappedConnectors)
        {
            int toId = FindOrAddNode(outputNodes, ref nextId, connector.X, connector.Z);
            if (connector.FromId == toId)
            {
                continue;
            }

            (int a, int b) = NormalizeEdge(connector.FromId, toId);
            if (!emittedSegments.Add((a, b, connector.IsArterial)))
            {
                continue;
            }

            outputSegments.Add(new TopologySegment(a, b, connector.IsArterial));
        }

        return new PlanarizedNetwork(outputNodes.OrderBy(node => node.Id).ToList(), outputSegments);
    }

    public static PlanarizedNetwork EnforceMinimumIntersectionSpacing(
        PlanarizedNetwork network,
        float minimumSpacing)
    {
        if (network.Nodes.Count == 0 || network.Segments.Count == 0)
        {
            return network;
        }

        float minimumSpacingSquared = minimumSpacing * minimumSpacing;
        Dictionary<int, int> degreeMap = BuildDegreeMap(network.Segments);
        List<TopologyNode> intersectionNodes = network.Nodes
            .Where(node => degreeMap.GetValueOrDefault(node.Id) >= 3)
            .OrderBy(node => node.Id)
            .ToList();

        if (intersectionNodes.Count < 2)
        {
            return network;
        }

        var clusterMembers = new Dictionary<int, List<int>>();
        foreach (TopologyNode node in intersectionNodes)
        {
            clusterMembers[node.Id] = new List<int> { node.Id };
        }

        for (int i = 0; i < intersectionNodes.Count; i++)
        {
            for (int j = i + 1; j < intersectionNodes.Count; j++)
            {
                if (DistanceSquared(
                    intersectionNodes[i].X,
                    intersectionNodes[i].Z,
                    intersectionNodes[j].X,
                    intersectionNodes[j].Z) >= minimumSpacingSquared)
                {
                    continue;
                }

                MergeClusterLists(clusterMembers, intersectionNodes[i].Id, intersectionNodes[j].Id);
            }
        }

        var clusteredIntersections = clusterMembers.Values
            .Where(cluster => cluster.Count > 1)
            .Select(cluster => cluster.OrderBy(id => id).ToList())
            .Distinct(ClusterComparer.Instance)
            .ToList();

        if (clusteredIntersections.Count == 0)
        {
            return network;
        }

        var nodeLookup = network.Nodes.ToDictionary(node => node.Id);
        var remappedNodeIds = new Dictionary<int, int>();
        var remappedNodePositions = new Dictionary<int, TopologyNode>();

        foreach (List<int> cluster in clusteredIntersections)
        {
            int anchorId = cluster[0];
            float x = 0f;
            float z = 0f;
            foreach (int nodeId in cluster)
            {
                TopologyNode node = nodeLookup[nodeId];
                x += node.X;
                z += node.Z;
                remappedNodeIds[nodeId] = anchorId;
            }

            remappedNodePositions[anchorId] = new TopologyNode(
                anchorId,
                x / cluster.Count,
                z / cluster.Count);
        }

        foreach (TopologyNode node in network.Nodes)
        {
            if (remappedNodeIds.ContainsKey(node.Id))
            {
                continue;
            }

            remappedNodeIds[node.Id] = node.Id;
            remappedNodePositions[node.Id] = node;
        }

        var mergedSegments = new Dictionary<(int From, int To), bool>();
        foreach (TopologySegment segment in network.Segments)
        {
            int fromId = remappedNodeIds[segment.FromId];
            int toId = remappedNodeIds[segment.ToId];
            if (fromId == toId)
            {
                continue;
            }

            (int from, int to) = NormalizeEdge(fromId, toId);
            mergedSegments[(from, to)] = mergedSegments.TryGetValue((from, to), out bool existingArterial)
                ? existingArterial || segment.IsArterial
                : segment.IsArterial;
        }

        var referencedNodeIds = mergedSegments.Keys
            .SelectMany(edge => new[] { edge.From, edge.To })
            .ToHashSet();

        List<TopologyNode> nodes = remappedNodePositions.Values
            .Where(node => referencedNodeIds.Contains(node.Id))
            .OrderBy(node => node.Id)
            .ToList();
        List<TopologySegment> segments = mergedSegments
            .OrderBy(pair => pair.Key.From)
            .ThenBy(pair => pair.Key.To)
            .Select(pair => new TopologySegment(pair.Key.From, pair.Key.To, pair.Value))
            .ToList();

        return new PlanarizedNetwork(nodes, segments);
    }

    public static PlanarizedNetwork CleanupResolvedTopology(
        PlanarizedNetwork network,
        float minimumLeafSegmentLength,
        int maximumIntersectionDegree)
    {
        PlanarizedNetwork cleaned = DeduplicateSegments(network);
        cleaned = PruneShortLeafSegments(cleaned, minimumLeafSegmentLength);
        cleaned = CapIntersectionDegree(cleaned, maximumIntersectionDegree);
        cleaned = PruneShortLeafSegments(cleaned, minimumLeafSegmentLength);
        return cleaned;
    }

    public static bool HasCrossingSegments(
        IReadOnlyList<TopologyNode> nodes,
        IReadOnlyList<TopologySegment> segments)
    {
        var lookup = nodes.ToDictionary(node => node.Id);
        for (int i = 0; i < segments.Count; i++)
        {
            for (int j = i + 1; j < segments.Count; j++)
            {
                if (SharesEndpoint(segments[i], segments[j]))
                {
                    continue;
                }

                if (TryIntersect(
                    lookup[segments[i].FromId],
                    lookup[segments[i].ToId],
                    lookup[segments[j].FromId],
                    lookup[segments[j].ToId],
                    out _))
                {
                    return true;
                }
            }
        }

        return false;
    }

    private static float EstimateNeighbourhoodRadius(IReadOnlyList<DistrictPoint> districts)
    {
        float maxDistance = 0f;
        for (int i = 0; i < districts.Count; i++)
        {
            for (int j = i + 1; j < districts.Count; j++)
            {
                float distance = MathF.Sqrt(DistanceSquared(
                    districts[i].X,
                    districts[i].Z,
                    districts[j].X,
                    districts[j].Z));
                maxDistance = Math.Max(maxDistance, distance);
            }
        }

        return Math.Max(1f, maxDistance * 0.75f);
    }

    private static float DistanceSquared(float ax, float az, float bx, float bz)
    {
        float dx = ax - bx;
        float dz = az - bz;
        return dx * dx + dz * dz;
    }

    private static (int from, int to) NormalizeEdge(int a, int b)
    {
        return (Math.Min(a, b), Math.Max(a, b));
    }

    private static void TrySnapEndpoint(
        Dictionary<int, TopologyNode> nodeLookup,
        int endpointId,
        TopologySegment sourceSegment,
        TopologySegment targetSegment,
        Dictionary<int, List<SplitPoint>> splitMap,
        List<ConnectorSegment> snappedConnectors,
        int targetIndex,
        float snapTolerance,
        float epsilon)
    {
        if (endpointId == targetSegment.FromId || endpointId == targetSegment.ToId)
        {
            return;
        }

        TopologyNode endpoint = nodeLookup[endpointId];
        TopologyNode sourceA = nodeLookup[sourceSegment.FromId];
        TopologyNode sourceB = nodeLookup[sourceSegment.ToId];
        TopologyNode targetA = nodeLookup[targetSegment.FromId];
        TopologyNode targetB = nodeLookup[targetSegment.ToId];

        if (!TryProjectPoint(targetA, targetB, endpoint.X, endpoint.Z, out float targetT, out float targetX, out float targetZ))
        {
            return;
        }

        if (targetT <= epsilon || targetT >= 1f - epsilon)
        {
            return;
        }

        float distanceToTarget = MathF.Sqrt(DistanceSquared(endpoint.X, endpoint.Z, targetX, targetZ));
        if (distanceToTarget > snapTolerance)
        {
            return;
        }

        AddSplit(splitMap[targetIndex], targetT, targetX, targetZ, snapTolerance);
        snappedConnectors.Add(new ConnectorSegment(endpointId, targetX, targetZ, sourceSegment.IsArterial));
    }

    private static int FindOrAddNode(
        List<TopologyNode> nodes,
        ref int nextId,
        float x,
        float z)
    {
        const float mergeTolerance = 0.05f;
        float snapSquared = mergeTolerance * mergeTolerance;
        for (int i = 0; i < nodes.Count; i++)
        {
            if (DistanceSquared(nodes[i].X, nodes[i].Z, x, z) <= snapSquared)
            {
                return nodes[i].Id;
            }
        }

        int id = nextId++;
        nodes.Add(new TopologyNode(id, x, z));
        return id;
    }

    private static List<SplitPoint> DeduplicateSplits(List<SplitPoint> splits, float snapTolerance)
    {
        var result = new List<SplitPoint>();
        foreach (SplitPoint split in splits)
        {
            if (result.Count > 0)
            {
                SplitPoint previous = result[^1];
                if (MathF.Abs(previous.T - split.T) <= 0.0001f ||
                    DistanceSquared(previous.X, previous.Z, split.X, split.Z) <= snapTolerance * snapTolerance * 0.25f)
                {
                    continue;
                }
            }

            result.Add(split);
        }

        return result;
    }

    private static void AddSplit(List<SplitPoint> splits, float t, float x, float z, float snapTolerance)
    {
        foreach (SplitPoint existing in splits)
        {
            if (MathF.Abs(existing.T - t) <= 0.0001f ||
                DistanceSquared(existing.X, existing.Z, x, z) <= snapTolerance * snapTolerance * 0.25f)
            {
                return;
            }
        }

        splits.Add(new SplitPoint(t, x, z));
    }

    private static PlanarizedNetwork DeduplicateSegments(PlanarizedNetwork network)
    {
        var mergedSegments = new Dictionary<(int From, int To), bool>();
        foreach (TopologySegment segment in network.Segments)
        {
            (int from, int to) = NormalizeEdge(segment.FromId, segment.ToId);
            mergedSegments[(from, to)] = mergedSegments.TryGetValue((from, to), out bool existingArterial)
                ? existingArterial || segment.IsArterial
                : segment.IsArterial;
        }

        return FinalizeNetwork(
            network.Nodes,
            mergedSegments
                .OrderBy(pair => pair.Key.From)
                .ThenBy(pair => pair.Key.To)
                .Select(pair => new TopologySegment(pair.Key.From, pair.Key.To, pair.Value))
                .ToList());
    }

    private static PlanarizedNetwork PruneShortLeafSegments(
        PlanarizedNetwork network,
        float minimumLeafSegmentLength)
    {
        if (network.Segments.Count == 0)
        {
            return network;
        }

        List<TopologySegment> segments = network.Segments.ToList();
        Dictionary<int, TopologyNode> nodeLookup = network.Nodes.ToDictionary(node => node.Id);

        bool changed;
        do
        {
            changed = false;
            Dictionary<int, int> degreeMap = BuildDegreeMap(segments);
            var keptSegments = new List<TopologySegment>(segments.Count);

            foreach (TopologySegment segment in segments)
            {
                float length = SegmentLength(nodeLookup, segment);
                bool isLeaf = degreeMap.GetValueOrDefault(segment.FromId) <= 1 || degreeMap.GetValueOrDefault(segment.ToId) <= 1;
                if (isLeaf && length < minimumLeafSegmentLength)
                {
                    changed = true;
                    continue;
                }

                keptSegments.Add(segment);
            }

            segments = keptSegments;
        }
        while (changed);

        return FinalizeNetwork(network.Nodes, segments);
    }

    private static PlanarizedNetwork CapIntersectionDegree(
        PlanarizedNetwork network,
        int maximumIntersectionDegree)
    {
        if (network.Segments.Count == 0)
        {
            return network;
        }

        Dictionary<int, TopologyNode> nodeLookup = network.Nodes.ToDictionary(node => node.Id);
        List<TopologySegment> segments = network.Segments.ToList();

        bool changed;
        do
        {
            changed = false;
            Dictionary<int, int> degreeMap = BuildDegreeMap(segments);
            foreach (int nodeId in degreeMap
                .Where(pair => pair.Value > maximumIntersectionDegree)
                .OrderByDescending(pair => pair.Value)
                .ThenBy(pair => pair.Key)
                .Select(pair => pair.Key)
                .ToList())
            {
                while (degreeMap.GetValueOrDefault(nodeId) > maximumIntersectionDegree)
                {
                    TopologySegment? candidate = segments
                        .Where(segment => segment.FromId == nodeId || segment.ToId == nodeId)
                        .OrderBy(segment => segment.IsArterial ? 1 : 0)
                        .ThenBy(segment => SegmentLength(nodeLookup, segment))
                        .ThenBy(segment => Math.Max(segment.FromId, segment.ToId))
                        .ThenBy(segment => Math.Min(segment.FromId, segment.ToId))
                        .Cast<TopologySegment?>()
                        .FirstOrDefault();

                    if (!candidate.HasValue)
                    {
                        break;
                    }

                    segments.Remove(candidate.Value);
                    changed = true;
                    degreeMap = BuildDegreeMap(segments);
                }
            }
        }
        while (changed);

        return FinalizeNetwork(network.Nodes, segments);
    }

    private static float SegmentLength(
        IReadOnlyDictionary<int, TopologyNode> nodeLookup,
        TopologySegment segment)
    {
        TopologyNode from = nodeLookup[segment.FromId];
        TopologyNode to = nodeLookup[segment.ToId];
        return MathF.Sqrt(DistanceSquared(from.X, from.Z, to.X, to.Z));
    }

    private static PlanarizedNetwork FinalizeNetwork(
        IReadOnlyList<TopologyNode> allNodes,
        List<TopologySegment> segments)
    {
        var referencedNodeIds = segments
            .SelectMany(segment => new[] { segment.FromId, segment.ToId })
            .ToHashSet();

        List<TopologyNode> nodes = allNodes
            .Where(node => referencedNodeIds.Contains(node.Id))
            .OrderBy(node => node.Id)
            .ToList();

        return new PlanarizedNetwork(nodes, segments);
    }

    private static Dictionary<int, int> BuildDegreeMap(IReadOnlyList<TopologySegment> segments)
    {
        var degreeMap = new Dictionary<int, int>();
        foreach (TopologySegment segment in segments)
        {
            degreeMap[segment.FromId] = degreeMap.GetValueOrDefault(segment.FromId) + 1;
            degreeMap[segment.ToId] = degreeMap.GetValueOrDefault(segment.ToId) + 1;
        }

        return degreeMap;
    }

    private static void MergeClusterLists(
        Dictionary<int, List<int>> clusterMembers,
        int a,
        int b)
    {
        List<int> first = clusterMembers[a];
        List<int> second = clusterMembers[b];
        if (ReferenceEquals(first, second))
        {
            return;
        }

        var merged = first
            .Concat(second)
            .Distinct()
            .OrderBy(id => id)
            .ToList();

        foreach (int nodeId in merged)
        {
            clusterMembers[nodeId] = merged;
        }
    }

    private static bool SharesEndpoint(TopologySegment a, TopologySegment b)
    {
        return a.FromId == b.FromId ||
            a.FromId == b.ToId ||
            a.ToId == b.FromId ||
            a.ToId == b.ToId;
    }

    private static bool TryProjectPoint(
        TopologyNode a,
        TopologyNode b,
        float px,
        float pz,
        out float t,
        out float x,
        out float z)
    {
        float dx = b.X - a.X;
        float dz = b.Z - a.Z;
        float lengthSquared = dx * dx + dz * dz;
        if (lengthSquared <= 0.0001f)
        {
            t = 0f;
            x = a.X;
            z = a.Z;
            return false;
        }

        t = ((px - a.X) * dx + (pz - a.Z) * dz) / lengthSquared;
        x = a.X + dx * t;
        z = a.Z + dz * t;
        return true;
    }

    private static bool TryIntersect(
        TopologyNode a0,
        TopologyNode a1,
        TopologyNode b0,
        TopologyNode b1,
        out Intersection intersection)
    {
        const float epsilon = 0.0001f;
        float ax = a1.X - a0.X;
        float az = a1.Z - a0.Z;
        float bx = b1.X - b0.X;
        float bz = b1.Z - b0.Z;
        float determinant = ax * bz - az * bx;
        if (MathF.Abs(determinant) <= epsilon)
        {
            intersection = default;
            return false;
        }

        float dx = b0.X - a0.X;
        float dz = b0.Z - a0.Z;
        float t = (dx * bz - dz * bx) / determinant;
        float u = (dx * az - dz * ax) / determinant;
        if (t <= epsilon || t >= 1f - epsilon || u <= epsilon || u >= 1f - epsilon)
        {
            intersection = default;
            return false;
        }

        intersection = new Intersection(
            t,
            u,
            a0.X + ax * t,
            a0.Z + az * t);
        return true;
    }

    private readonly record struct SplitPoint(float T, float X, float Z);
    private readonly record struct Intersection(float TOnFirst, float TOnSecond, float X, float Z);
    private readonly record struct ConnectorSegment(int FromId, float X, float Z, bool IsArterial);

    private sealed class ClusterComparer : IEqualityComparer<List<int>>
    {
        public static readonly ClusterComparer Instance = new();

        public bool Equals(List<int>? x, List<int>? y)
        {
            if (ReferenceEquals(x, y))
            {
                return true;
            }

            if (x is null || y is null || x.Count != y.Count)
            {
                return false;
            }

            for (int i = 0; i < x.Count; i++)
            {
                if (x[i] != y[i])
                {
                    return false;
                }
            }

            return true;
        }

        public int GetHashCode(List<int> obj)
        {
            var hash = new HashCode();
            foreach (int value in obj)
            {
                hash.Add(value);
            }

            return hash.ToHashCode();
        }
    }
}
