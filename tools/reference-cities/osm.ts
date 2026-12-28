/** The parts of an Overpass JSON answer we read. The file is untrusted: check shapes. */
export interface OsmNode {
  readonly lat: number;
  readonly lon: number;
}

export interface OsmWay {
  readonly id: number;
  readonly nodes: readonly number[];
  readonly tags: Readonly<Record<string, string>>;
}

/** A water shape or coastline, each ring or piece as a list of points. */
export interface OsmShape {
  readonly id: string;
  readonly tags: Readonly<Record<string, string>>;
  readonly lines: readonly (readonly OsmNode[])[];
}

export interface OsmExtract {
  readonly timestamp: string;
  readonly nodes: ReadonlyMap<number, OsmNode>;
  readonly roads: readonly OsmWay[];
  readonly water: readonly OsmShape[];
}

export function parseOverpass(text: string): OsmExtract {
  const json: unknown = JSON.parse(text);
  if (!isRecord(json) || !Array.isArray(json['elements'])) {
    throw new Error('not an Overpass JSON answer');
  }
  const osm3s = json['osm3s'];
  const timestamp =
    isRecord(osm3s) && typeof osm3s['timestamp_osm_base'] === 'string'
      ? osm3s['timestamp_osm_base']
      : 'unknown';
  const nodes = new Map<number, OsmNode>();
  const roads: OsmWay[] = [];
  const water: OsmShape[] = [];
  for (const element of json['elements'] as unknown[]) {
    if (!isRecord(element)) {
      continue;
    }
    const id = element['id'];
    const type = element['type'];
    if (typeof id !== 'number') {
      continue;
    }
    const tags = stringRecord(element['tags']);
    if (type === 'node') {
      const point = toPoint(element);
      if (point !== undefined) {
        nodes.set(id, point);
      }
    } else if (type === 'way' && Array.isArray(element['geometry'])) {
      water.push({ id: `w${String(id)}`, tags, lines: [toPoints(element['geometry'])] });
    } else if (type === 'way' && Array.isArray(element['nodes'])) {
      const refs = (element['nodes'] as unknown[]).filter(
        (n): n is number => typeof n === 'number',
      );
      roads.push({ id, nodes: refs, tags });
    } else if (type === 'relation' && Array.isArray(element['members'])) {
      const lines: OsmNode[][] = [];
      for (const member of element['members'] as unknown[]) {
        if (isRecord(member) && member['type'] === 'way' && Array.isArray(member['geometry'])) {
          lines.push(toPoints(member['geometry']));
        }
      }
      water.push({ id: `r${String(id)}`, tags, lines });
    }
  }
  return { timestamp, nodes, roads, water };
}

function toPoints(list: unknown[]): OsmNode[] {
  const points: OsmNode[] = [];
  for (const item of list) {
    const point = isRecord(item) ? toPoint(item) : undefined;
    if (point !== undefined) {
      points.push(point);
    }
  }
  return points;
}

function toPoint(record: Record<string, unknown>): OsmNode | undefined {
  const lat = record['lat'];
  const lon = record['lon'];
  return typeof lat === 'number' && typeof lon === 'number' ? { lat, lon } : undefined;
}

function stringRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isRecord(value)) {
    for (const [key, v] of Object.entries(value)) {
      if (typeof v === 'string') {
        out[key] = v;
      }
    }
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
