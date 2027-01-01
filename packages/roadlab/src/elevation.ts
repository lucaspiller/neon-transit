import type { Layout } from './geometry.ts';
import { inside, required } from './math.ts';
import type { Point, Station } from './math.ts';
import { nodeHeight, nodeLevel } from './network.ts';
import { groundAt, highest } from './terrain.ts';
import type { Terrain } from './terrain.ts';
import type { Network, RoadType } from './network.ts';
export { roadKey, nodeKey, surfaces, heightOn } from './elevation-surfaces.ts';
export { separation, layers, piers } from './elevation-layers.ts';
export { padHeight } from './elevation-pads.ts';
export type { Box, Surface } from './elevation-surfaces.ts';
export type { Pad, Planned } from './elevation-pads.ts';

import { groundLine } from './elevation-ground.ts';
import type { Pad, Planned, Seam, Streets } from './elevation-pads.ts';
import { edgesOf, padHeight, plane, sameTerrain } from './elevation-pads.ts';
import type { Box, Surface } from './elevation-surfaces.ts';
import { heightOn, nodeKey, project, roadKey, surfaces } from './elevation-surfaces.ts';
import { PointMemo, boxOf, edgeDistance, inBox } from './elevation-layers.ts';

// Heights. Every node has a height, and every road a height line between its two nodes: a smooth
// curve that leaves and arrives at the grade the road has through each node, so a climb over
// several segments reads as one slope, and that never rises above or dips below its two nodes.
// A junction on the ground tilts with it (see Pad), and a raised one is level. Each surface carries
// its heights along its own sweep, and surfaces that pass over each other sit in different layers, each built and
// picked on its own, so a bridge never takes the height of the road below or cuts into it.

export const step = 3; // Metres per press of the elevation buttons.
export const deckDepth = 1.2; // A raised road's deck, from the asphalt down.
export const clearance = 4.5; // Least height between two levels that pass over each other.
export const minimumSpan = 24; // Pier spacing along a raised road.

// Railway grade changes: the least radius of their vertical curves, in metres.
export const railRadius = 800;
// Paths are steps where they need to be: any grade a walker can climb.
export const maxGrade = (type: RoadType): number =>
  type === 'rail' ? 0.035 : type === 'path' ? 1 : 0.2;
// The steepest ground a road follows. Steeper than this it keeps this grade and leaves the ground,
// over a valley on a bridge. Well under the limit, so a road on a hillside has grade to spare for
// the height changes a builder asks for, and reads as a road rather than a roller coaster.
export const snapGrade = (type: RoadType): number => (type === 'rail' ? 0.025 : 0.08);
// A ground line's kinks are eased over this many metres: rail needs far gentler vertical curves.
export const easing = (type: RoadType): number => (type === 'rail' ? 60 : 24);
// The steepest a junction on the ground tilts with it: the steepest ground a road follows.
const tilt = 0.08;
// How much more a junction's edge may rise or fall toward a street that can't reach it otherwise,
// per metre from its node: with the tilt, its edges never climb from the node faster than a road.
const bendGrade = 0.2 - tilt;

export interface Profile {
  start: number; // Where the line starts along the road: after a junction, or 0.
  length: number;
  at: (s: number) => number;
  grade: (s: number) => number;
  // Change of grade per metre: one over the vertical radius.
  bend: (s: number) => number;
  flat: boolean;
  // Its ends are farther apart in height than the grade limit climbs over its length, so it
  // climbs steeper to meet them.
  strained: boolean;
}

// Hermite curve from height `a` with grade `ga` to `b` with grade `gb` over `length`.
export function hermite(a: number, b: number, ga: number, gb: number, length: number): Profile {
  const flat = Math.abs(a - b) < 1e-6 && Math.abs(ga) < 1e-6 && Math.abs(gb) < 1e-6;
  return {
    start: 0,
    length,
    flat,
    strained: false,
    at: (s) => {
      const u = Math.max(0, Math.min(1, s / length));
      const u2 = u * u;
      const u3 = u2 * u;
      return (
        (2 * u3 - 3 * u2 + 1) * a +
        (u3 - 2 * u2 + u) * length * ga +
        (-2 * u3 + 3 * u2) * b +
        (u3 - u2) * length * gb
      );
    },
    grade: (s) => {
      const u = Math.max(0, Math.min(1, s / length));
      const u2 = u * u;
      return (
        ((6 * u2 - 6 * u) * a) / length +
        (3 * u2 - 4 * u + 1) * ga +
        ((-6 * u2 + 6 * u) * b) / length +
        (3 * u2 - 2 * u) * gb
      );
    },
    bend: (s) => {
      const u = Math.max(0, Math.min(1, s / length));
      return (((12 * u - 6) * (a - b)) / length + (6 * u - 4) * ga + (6 * u - 2) * gb) / length;
    },
  };
}

// Heights for every road and junction: the pads, then each road's line between their seams.
export function plan(graph: Network, samples: Station[][], streets: Streets): Planned {
  const lengths = samples.map((rows) => required(rows.at(-1)).s);
  // Where each road's line runs, and the ground it starts and ends on: the junction's edge
  // where it meets one, else the ground at its node.
  const span = graph.roads.map((_, i) => {
    const street = required(streets[i]);
    const from = street.fromJunction ? required(street.rows[0]).s : 0;
    const to = street.toJunction ? required(street.rows.at(-1)).s : required(lengths[i]);
    return { from, to };
  });
  const ends = graph.roads.map((road): [number, number] => [
    nodeLevel(graph, road.a) - nodeHeight(graph, road.a),
    nodeLevel(graph, road.b) - nodeHeight(graph, road.b),
  ]);
  const pads = new Map<number, Pad>();
  const terrain = sameTerrain(graph.terrain);
  // The seams of each junction on the ground, with the road end each one belongs to.
  const seamsAt = new Map<
    number,
    { road: number; end: 0 | 1; seam: Seam; p: Point; ground: number }[]
  >();
  if (terrain !== undefined) {
    const edges = graph.roads.map((road, i) =>
      edgesOf(required(streets[i]).rows, road.type, terrain),
    );
    graph.roads.forEach((road, i) => {
      const street = required(streets[i]);
      const edge = required(edges[i]);
      for (const end of [0, 1] as const) {
        const node = end === 0 ? road.a : road.b;
        if (!(end === 0 ? street.fromJunction : street.toJunction)) continue;
        if (nodeHeight(graph, node) !== 0) continue;
        const { p, a, b, ground } = edge[end];
        const list = seamsAt.get(node) ?? [];
        list.push({ road: i, end, seam: { a, b, h: 0 }, p, ground });
        seamsAt.set(node, list);
      }
    });
    for (const [node, seams] of seamsAt) {
      const centre = required(graph.nodes[node]);
      const level = nodeLevel(graph, node);
      // The plane through the node that best fits the ground where the streets meet it.
      let [sxx, sxy, syy, sxh, syh] = [0, 0, 0, 0, 0];
      for (const { p, ground } of seams) {
        const dx = p.x - centre.x;
        const dy = p.y - centre.y;
        const dh = ground - level;
        sxx += dx * dx;
        sxy += dx * dy;
        syy += dy * dy;
        sxh += dx * dh;
        syh += dy * dh;
      }
      const det = sxx * syy - sxy * sxy;
      let gx = det > 1e-6 ? (sxh * syy - syh * sxy) / det : 0;
      let gy = det > 1e-6 ? (syh * sxx - sxh * sxy) / det : 0;
      const grade = Math.hypot(gx, gy);
      if (grade > tilt) {
        gx *= tilt / grade;
        gy *= tilt / grade;
      }
      const pad: Pad = { centre, level, gx, gy, seams: seams.map(({ seam }) => seam), flat: true };
      for (const { road, end, seam, p } of seams) {
        seam.h = plane(pad, p);
        required(ends[road])[end] = seam.h;
      }
      pads.set(node, pad);
    }
    // A street that can't climb from one seam to the other within the grade limit bends the
    // junctions' edges toward each other, as far as they can go. Each plane fits all of its
    // junction's streets, so it can climb less along one than the ground does: one that is
    // steeper than its ground also bends them, but only back toward the ground, so a short
    // street between two such junctions follows its ground rather than a creased 20% ramp.
    graph.roads.forEach((road, i) => {
      const { from, to } = required(span[i]);
      const heights = required(ends[i]);
      const length = Math.max(1, to - from);
      const rise = Math.abs(heights[0] - heights[1]);
      const must = rise - maxGrade(road.type) * length;
      const edge = required(edges[i]);
      const climb = Math.abs(edge[0].ground - edge[1].ground) / length;
      const gentle = rise - Math.max(snapGrade(road.type), climb) * length;
      if (must <= 0 && gentle <= 0) return;
      const ground = [edge[0].ground, edge[1].ground];
      const own = [0, 1].map((end) =>
        seamsAt.get(end === 0 ? road.a : road.b)?.find((s) => s.road === i && s.end === end),
      );
      const room = own.map((s, end) => {
        if (s === undefined) return 0;
        const pad = required(pads.get(end === 0 ? road.a : road.b));
        const d = Math.hypot(s.p.x - pad.centre.x, s.p.y - pad.centre.y);
        return Math.max(0, bendGrade * d - Math.abs(s.seam.h - plane(pad, s.p)));
      });
      const higher = heights[0] > heights[1] ? 0 : 1;
      // First each seam back toward its own ground, then whatever the limit still needs.
      const toward = room.map((r, end) => {
        const off = required(heights[end]) - required(ground[end]);
        return Math.min(r, Math.max(0, end === higher ? off : -off));
      });
      const towardTotal = required(toward[0]) + required(toward[1]);
      const soft = Math.min(Math.max(0, gentle), towardTotal);
      const first = toward.map((t) => (towardTotal > 0 ? (soft * t) / towardTotal : 0));
      const left = room.map((r, end) => r - required(first[end]));
      const leftTotal = required(left[0]) + required(left[1]);
      const hard = Math.min(Math.max(0, must - soft), leftTotal);
      own.forEach((s, end) => {
        if (s === undefined) return;
        const extra = leftTotal > 0 ? (hard * required(left[end])) / leftTotal : 0;
        const shift = required(first[end]) + extra;
        s.seam.h += end === higher ? -shift : shift;
        heights[end] = s.seam.h;
      });
    });
    for (const pad of pads.values()) {
      pad.flat =
        Math.abs(pad.gx) < 1e-9 &&
        Math.abs(pad.gy) < 1e-9 &&
        pad.seams.every((seam) => Math.abs(seam.h - pad.level) < 1e-6);
    }
  }
  const lines = profileLines(graph, samples, streets, span, ends);
  return { lines, pads };
}

// A road's height line runs between its visible ends where they meet a junction, which is flat,
// and between its nodes otherwise, so it carries on through bends and transitions.
export const profiles = (graph: Network, samples: Station[][], streets: Streets): Profile[] =>
  plan(graph, samples, streets).lines;

function profileLines(
  graph: Network,
  samples: Station[][],
  streets: Streets,
  span: { from: number; to: number }[],
  ends: [number, number][],
): Profile[] {
  const chord = new Float64Array(graph.roads.length);
  // How many roads meet at each node, and the first two.
  const degree = new Int32Array(graph.nodes.length);
  const firstTwo = new Int32Array(2 * graph.nodes.length);
  const meet = (node: number, road: number): void => {
    const k = degree[node] ?? 0;
    if (k < 2) firstTwo[2 * node + k] = road;
    degree[node] = k + 1;
  };
  graph.roads.forEach((road, i) => {
    const length = required(samples[i]?.at(-1)).s;
    chord[i] = (nodeHeight(graph, road.b) - nodeHeight(graph, road.a)) / Math.max(1, length);
    meet(road.a, i);
    if (road.b !== road.a) meet(road.b, i);
  });
  // The road's grade at one of its ends, measured from a to b.
  const endGrade = (road: number, node: number, junction: boolean): number => {
    const count = degree[node] ?? 0;
    const own = chord[road] ?? 0;
    if (count === 1) return own;
    if (junction || count > 2) return 0;
    const first = firstTwo[2 * node] ?? 0;
    const other = first !== road ? first : (firstTwo[2 * node + 1] ?? 0);
    const arrives = required(graph.roads[road]).b === node;
    const leaves = required(graph.roads[other]).a === node;
    const next = (arrives === leaves ? 1 : -1) * (chord[other] ?? 0);
    // Carry the grade through only where the climb carries on. At a crest or where a ramp meets a
    // level span the node is level, so a bridge deck between two ramps stays flat instead of
    // bulging over them. Capped as in monotone splines, so the line never overshoots its nodes.
    if (own * next <= 0) return 0;
    const sign = own > 0 ? 1 : -1;
    return (
      sign *
      Math.min((Math.abs(own) + Math.abs(next)) / 2, 3 * Math.min(Math.abs(own), Math.abs(next)))
    );
  };
  // Set heights ride on the ground the road runs on.
  const terrain = sameTerrain(graph.terrain);
  return graph.roads.map((road, i) => {
    const street = required(streets[i]);
    const { from, to } = required(span[i]);
    const rows = required(samples[i]);
    const ha = nodeHeight(graph, road.a);
    const hb = nodeHeight(graph, road.b);
    const ga = endGrade(i, road.a, street.fromJunction);
    const gb = endGrade(i, road.b, street.toJunction);
    const [e0, e1] = required(ends[i]);
    let known = lineCache.get(rows);
    const hit = known?.find(
      (k) =>
        k.terrain === terrain &&
        k.type === road.type &&
        Object.is(k.from, from) &&
        Object.is(k.to, to) &&
        Object.is(k.ha, ha) &&
        Object.is(k.hb, hb) &&
        Object.is(k.ga, ga) &&
        Object.is(k.gb, gb) &&
        Object.is(k.e0, e0) &&
        Object.is(k.e1, e1),
    );
    if (hit !== undefined) return hit.line;
    const made = roadLine(terrain, rows, from, to, [e0, e1], road.type, [ha, hb, ga, gb]);
    if (known === undefined) {
      known = [];
      lineCache.set(rows, known);
    }
    if (known.length >= 4) known.shift();
    known.push({ terrain, type: road.type, from, to, ha, hb, ga, gb, e0, e1, line: made });
    return made;
  });
}

// A road's height line: the hermite through its set heights, on the ground it runs on.
function roadLine(
  terrain: Terrain | undefined,
  rows: Station[],
  from: number,
  to: number,
  ends: readonly [number, number],
  type: RoadType,
  [ha, hb, ga, gb]: readonly [number, number, number, number],
): Profile {
  const line = hermite(ha, hb, ga, gb, Math.max(1, to - from));
  const ground =
    terrain === undefined
      ? undefined
      : groundLine(terrain, rows, from, Math.max(from + 1, to), ends, type);
  if (ground === undefined) {
    return {
      ...line,
      start: from,
      at: (s) => line.at(s - from),
      grade: (s) => line.grade(s - from),
      bend: (s) => line.bend(s - from),
    };
  }
  return {
    ...line,
    start: from,
    flat: line.flat && ground.flat,
    strained: ground.strained,
    at: (s) => line.at(s - from) + ground.at(s),
    grade: (s) => line.grade(s - from) + ground.grade(s),
    bend: (s) => line.bend(s - from),
  };
}

// Lines already worked out, by the samples they run along: a road whose ends, heights and
// neighbours' grades are unchanged keeps its line, and what was found about it.
const lineCache = new WeakMap<
  Station[],
  {
    terrain: Terrain | undefined;
    type: RoadType;
    from: number;
    to: number;
    ha: number;
    hb: number;
    ga: number;
    gb: number;
    e0: number;
    e1: number;
    line: Profile;
  }[]
>();

// The steepest grade and sharpest change of grade along each line, as checkGrades samples them.
const steepness = new WeakMap<Profile, [number, number]>();

export function checkGrades(
  graph: Network,
  samples: Station[][],
  streets: Streets,
  fail: (message: string, where: { roads: number[] }) => void = (message) => {
    throw new Error(message);
  },
  lines: Profile[] = profiles(graph, samples, streets),
): void {
  for (const [i, profile] of lines.entries()) {
    if (profile.flat) continue;
    const type = required(graph.roads[i]).type;
    let found = steepness.get(profile);
    if (found === undefined) {
      let steepest = 0;
      let sharpest = 0;
      for (let k = 0; k <= 32; k++) {
        const s = profile.start + (profile.length * k) / 32;
        steepest = Math.max(steepest, Math.abs(profile.grade(s)));
        sharpest = Math.max(sharpest, Math.abs(profile.bend(s)));
      }
      found = [steepest, sharpest];
      steepness.set(profile, found);
    }
    const [steepest, sharpest] = found;
    if (type === 'rail' && sharpest * railRadius > 1 + 1e-6) {
      fail(
        `Too sharp a change of grade: railways need vertical curves of ${String(railRadius)} m. Lengthen the segment or change the height less.`,
        { roads: [i] },
      );
    }
    if (steepest > maxGrade(type) + 1e-6) {
      // Name the road: a new junction can steepen a ramp next to it by taking its flat part.
      const { a, b } = required(graph.roads[i]);
      const percent = (grade: number): string => `${String(Math.round(grade * 1000) / 10)}%`;
      const street = required(streets[i]);
      if (profile.strained && (street.fromJunction || street.toJunction)) {
        // The ground between two junctions climbs too much for the street left between them.
        fail(
          `Too steep between junctions: N${String(a + 1)} to N${String(b + 1)} climbs ${percent(steepest)} between them, and ${
            type === 'rail' ? 'railways' : 'roads'
          } climb at most ${percent(maxGrade(type))}. Lengthen the road or move a junction.`,
          { roads: [i] },
        );
        continue;
      }
      fail(
        `Too steep: N${String(a + 1)} to N${String(b + 1)} would climb ${percent(steepest)}, and ${
          type === 'rail' ? 'railways' : 'roads'
        } climb at most ${percent(maxGrade(type))}. Lengthen it or change the height less.`,
        { roads: [i] },
      );
    }
  }
}

export interface Elevation {
  // Height of the road surface at a point: the top surface there, else the nearest road close by,
  // else the ground.
  at: (p: Point) => number;
  // Height of the top surface at a point, or undefined off the roads.
  surface: (p: Point) => number | undefined;
  // Height along road `road` at curve parameter `t`. Past its line's ends, inside a junction,
  // the junction's height at `p` when given.
  road: (road: number, t: number, p?: Point) => number;
  sloped: Box[];
  raised: boolean;
  top: number; // The highest a surface or the ground goes.
  ground: (p: Point) => number; // The terrain, under everything.
}

const cell = 6;
// Every how many rows a lookup piece ends, so pieces are about 2 m long.
const stride = (rows: readonly Station[]): number => {
  const spacing = required(rows.at(-1)).s / Math.max(1, rows.length - 1);
  return Math.max(1, Math.round(2 / Math.max(spacing, 1e-3)));
};
const cache = new WeakMap<Layout, Map<number, Elevation>>();

// The height field of one layer, or of all of them when `layer` is left out.
export function elevation(graph: Network, layout: Layout, layer = -1): Elevation {
  let fields = cache.get(layout);
  if (fields === undefined) {
    fields = new Map();
    cache.set(layout, fields);
  }
  const cached = fields.get(layer);
  if (cached !== undefined) return cached;
  const { lines, list, pads: junctionPads } = surfaces(graph, layout);
  const layerOf = (key: string): number => layout.layers.get(key) ?? 0;
  const terrain = graph.terrain;
  const raised = terrain !== undefined || graph.nodes.some((node) => (node.h ?? 0) !== 0);
  const segments: { a: Station; b: Station; surface: Surface; layer: number }[] = [];
  // Each piece's cells, x0, x1, y0, y1, gathered into `grid` once they're all known.
  const spans: number[] = [];
  const cellKey = (x: number, y: number): number => x * 65_536 + y;
  const sloped: Box[] = [];
  const pads: { surface: Surface; box: Box; tight: Box; layer: number }[] = [];
  // The pads whose boxes touch each cell, so a lookup checks a few rather than every junction.
  const padGrid = new Map<number, number[]>();
  if (raised) {
    for (const surface of list) {
      const own = layerOf(surface.key);
      if (layer >= 0 && own !== layer) continue;
      const rows = surface.rows;
      if (rows === undefined) {
        const box = boxOf(surface.pavement, 6);
        for (let x = Math.floor(box.minX / cell); x <= Math.floor(box.maxX / cell); x++) {
          for (let y = Math.floor(box.minY / cell); y <= Math.floor(box.maxY / cell); y++) {
            const key = cellKey(x, y);
            const found = padGrid.get(key);
            if (found === undefined) padGrid.set(key, [pads.length]);
            else found.push(pads.length);
          }
        }
        pads.push({ surface, box, tight: boxOf(surface.pavement, 0), layer: own });
        // A tilted junction curves near its seams; slabs follow it every couple of metres.
        if (!surface.flat) sloped.push({ ...boxOf(surface.pavement, 1), step: 2 });
        continue;
      }
      // Pieces of at least 2 m: rail rows come every half metre, and every lookup near a road
      // checks each piece in its cell. A cell holds the pieces within a little of the pavement;
      // points beyond that only need a rough height, and junction pads cover their own corners.
      const near = surface.limit + 2;
      const every = stride(rows);
      const kept = rows.filter((_, i) => i === 0 || i === rows.length - 1 || i % every === 0);
      for (let i = 1; i < kept.length; i++) {
        const a = required(kept[i - 1]);
        const b = required(kept[i]);
        segments.push({ a, b, surface, layer: own });
        const x0 = Math.floor((Math.min(a.p.x, b.p.x) - near) / cell);
        const x1 = Math.floor((Math.max(a.p.x, b.p.x) + near) / cell);
        const y0 = Math.floor((Math.min(a.p.y, b.p.y) - near) / cell);
        const y1 = Math.floor((Math.max(a.p.y, b.p.y) + near) / cell);
        spans.push(x0, x1, y0, y1);
      }
      if (!surface.flat) {
        for (let i = 0; i < rows.length - 1; i += 8) {
          const piece = rows.slice(i, i + 9);
          // Flat triangles sag below a curving height line by bend times step squared over 8.
          // Keep that under the gap between asphalt and paint, or paint sinks on steep ramps.
          let bend = 0;
          const [first, last] = [required(rows[0]).s + 1, required(rows.at(-1)).s - 1];
          for (const row of piece) {
            // Sampled inside the road: past a dead end the line stops with a kink.
            const s = Math.max(first, Math.min(last, row.s));
            const d = 1;
            bend = Math.max(
              bend,
              Math.abs(surface.height(s + d) - 2 * surface.height(s) + surface.height(s - d)) /
                (d * d),
            );
          }
          sloped.push({
            ...boxOf(
              piece.map(({ p }) => p),
              surface.limit + 1,
            ),
            step: Math.max(1.5, Math.min(6, Math.sqrt((8 * 0.008) / Math.max(bend, 1e-9)))),
          });
        }
      }
    }
  }
  const grid = pieceGrid(spans);
  // Per layer, the nearest sweep decides; across layers the top surface wins.
  // The best sweep per layer, reused by every lookup: a map per lookup cost more than the lookup.
  // Each layer keeps its winner (a piece and where along it, or a pad) and only the winners'
  // heights are worked out, once the lookup has seen every candidate.
  const count = 1 + Math.max(0, ...list.map((surface) => layerOf(surface.key)));
  const bestD = new Float64Array(count);
  const bestOn = new Uint8Array(count);
  const bestWho = new Int32Array(count);
  const bestU = new Float64Array(count);
  // The pieces as plain numbers: start, direction, squared length, reach and layer.
  const pieces = new Float64Array(segments.length * 7);
  for (const [i, { a, b, surface, layer: own }] of segments.entries()) {
    const dx = b.p.x - a.p.x;
    const dy = b.p.y - a.p.y;
    pieces.set([a.p.x, a.p.y, dx, dy, dx * dx + dy * dy || 1, surface.limit + 0.05, own], i * 7);
  }
  const consider = (own: number, d: number, on: boolean, who: number, u: number): void => {
    const was = bestOn[own] === 1;
    const current = bestD[own] ?? 0;
    if ((on && !was) || (on === was && d < current)) {
      bestD[own] = d;
      bestWho[own] = who;
      bestU[own] = u;
      bestOn[own] = on ? 1 : 0;
    }
  };
  const heightOf = (own: number, p: Point): number => {
    const who = bestWho[own] ?? 0;
    if (who < 0) return heightOn(required(pads[-who - 1]).surface, p);
    const { a, b, surface } = required(segments[who]);
    return surface.height(a.s + (b.s - a.s) * (bestU[own] ?? 0));
  };
  // Meshes ask for the same corners many times, once per triangle and wall that shares them, and
  // corners of different coats that meet can be a fraction of a millimetre apart. So heights are
  // worked out at the nearest whole millimetre and kept by it. Where the field jumps, at a seam
  // between two surfaces, every corner in that millimetre gets the same side, in any order.
  const memo = new PointMemo(1 << 19);
  const query = (p: Point): { top: number | undefined; near: number | undefined } => {
    const x = Math.round(p.x * 1000);
    const y = Math.round(p.y * 1000);
    const slot = memo.find(x, y);
    if (slot >= 0) return { top: memo.top(slot), near: memo.near(slot) };
    const found = lookup({ x: x / 1000, y: y / 1000 });
    memo.set(x, y, found.top, found.near);
    return found;
  };
  const lookup = (p: Point): { top: number | undefined; near: number | undefined } => {
    bestD.fill(Infinity);
    bestOn.fill(0);
    const [cx, cy] = [Math.floor(p.x / cell), Math.floor(p.y / cell)];
    const cellAt = cellKey(cx, cy);
    const gx = cx - grid.x0;
    const gy = cy - grid.y0;
    if (gx >= 0 && gx < grid.cols && gy >= 0 && gy < grid.rows) {
      const { x, y } = p;
      const c = gy * grid.cols + gx;
      for (let k = grid.start[c] ?? 0, end = grid.start[c + 1] ?? 0; k < end; k++) {
        const index = grid.pieces[k] ?? 0;
        const at = index * 7;
        const ax = pieces[at] ?? 0;
        const ay = pieces[at + 1] ?? 0;
        const dx = pieces[at + 2] ?? 0;
        const dy = pieces[at + 3] ?? 0;
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (pieces[at + 4] ?? 1)));
        const d = Math.hypot(x - ax - dx * u, y - ay - dy * u);
        // A road the point is on beats a nearer one it is only beside: the edge of a wide avenue
        // can sit closer to a narrow slip's centre line than to its own.
        consider(pieces[at + 6] ?? 0, d, d <= (pieces[at + 5] ?? 0), index, u);
      }
    }
    // A junction counts on its outline too, and reaches out like a street does: its corners are
    // often farther from the streets' sweeps than they reach, and must not fall to the ground.
    // Junctions come after the streets but win ties with them, as if they came first. One whose
    // outline's box is already too far to beat the best so far skips the outline.
    for (const index of padGrid.get(cellAt) ?? []) {
      const { surface, box, tight, layer: own } = required(pads[index]);
      if (!inBox(p, box)) continue;
      const gx = Math.max(tight.minX - p.x, 0, p.x - tight.maxX);
      const gy = Math.max(tight.minY - p.y, 0, p.y - tight.maxY);
      const least = Math.hypot(gx, gy);
      if (least > 0.05 && (bestOn[own] === 1 || least > (bestD[own] ?? 0))) continue;
      const d = inside(p, surface.pavement) ? 0 : edgeDistance(p, surface.pavement);
      const on = d <= 0.05;
      const was = bestOn[own] === 1;
      const current = bestD[own] ?? 0;
      if (
        (on && !was) ||
        (on === was && (d < current || (d === current && (bestWho[own] ?? 0) >= 0)))
      ) {
        bestD[own] = d;
        bestWho[own] = -index - 1;
        bestU[own] = 0;
        bestOn[own] = on ? 1 : 0;
      }
    }
    let top: number | undefined;
    let near: number | undefined;
    let nearest = Infinity;
    for (let own = 0; own < count; own++) {
      const d = required(bestD[own]);
      if (d === Infinity) continue;
      const h = heightOf(own, p);
      if (bestOn[own] === 1 && (top === undefined || h > top)) top = h;
      if (d < nearest) {
        nearest = d;
        near = h;
      }
    }
    return { top, near };
  };
  const result: Elevation = {
    raised,
    sloped,
    top: highest(terrain) + Math.max(0, ...graph.nodes.map((node) => node.h ?? 0)),
    ground: (p) => groundAt(terrain, p),
    at: (p) => {
      if (!raised) return 0;
      const { top, near } = query(p);
      return top ?? near ?? groundAt(terrain, p);
    },
    surface: (p) => {
      if (!raised) {
        return list.some(
          (surface) =>
            (surface.rows === undefined
              ? inside(p, surface.pavement)
              : project(surface.rows, p).d <= surface.limit) &&
            (layer < 0 || layerOf(surface.key) === layer),
        )
          ? 0
          : undefined;
      }
      return query(p).top;
    },
    road: (road, t, p) => {
      if (!raised) return 0;
      const rows = required(layout.samples[road]);
      const line = required(lines[road]);
      // The first row at or past t (rows run by t), as findIndex would, by halves: asked for every car drawn.
      let lo = 0;
      let hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (required(rows[mid]).t >= t) hi = mid;
        else lo = mid + 1;
      }
      const i = Math.max(1, lo < rows.length ? lo : -1);
      const a = required(rows[i - 1]);
      const b = required(rows[i] ?? a);
      const u = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
      const s = a.s + (b.s - a.s) * u;
      if (p !== undefined) {
        // Inside a junction at either end: its surface, which tilts across the road.
        const ends = required(graph.roads[road]);
        const node = s < line.start ? ends.a : s > line.start + line.length ? ends.b : undefined;
        const pad = node === undefined ? undefined : junctionPads.get(node);
        if (pad !== undefined && !pad.flat) return padHeight(pad, p);
      }
      return line.at(s);
    },
  };
  fields.set(layer, result);
  return result;
}

/** Pieces by cell, in piece order: cell (x, y)'s are pieces[start[c]] to pieces[start[c + 1]], c = (y - y0) * cols + x - x0. */
interface PieceGrid {
  readonly x0: number;
  readonly y0: number;
  readonly cols: number;
  readonly rows: number;
  readonly start: Int32Array;
  readonly pieces: Int32Array;
}

/** The grid of pieces whose cell spans are `spans` (x0, x1, y0, y1 each): counted, then filled. */
function pieceGrid(spans: readonly number[]): PieceGrid {
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let k = 0; k < spans.length; k += 4) {
    x0 = Math.min(x0, spans[k] ?? 0);
    x1 = Math.max(x1, spans[k + 1] ?? 0);
    y0 = Math.min(y0, spans[k + 2] ?? 0);
    y1 = Math.max(y1, spans[k + 3] ?? 0);
  }
  if (spans.length === 0) {
    return { x0: 0, y0: 0, cols: 0, rows: 0, start: new Int32Array(1), pieces: new Int32Array(0) };
  }
  const cols = x1 - x0 + 1;
  const rows = y1 - y0 + 1;
  const start = new Int32Array(cols * rows + 1);
  const each = (visit: (c: number, piece: number) => void): void => {
    for (let k = 0; k < spans.length; k += 4) {
      const [a, b, c, d] = [spans[k] ?? 0, spans[k + 1] ?? 0, spans[k + 2] ?? 0, spans[k + 3] ?? 0];
      for (let y = c; y <= d; y++) {
        for (let x = a; x <= b; x++) visit((y - y0) * cols + x - x0, k / 4);
      }
    }
  };
  each((c) => {
    start[c + 1] = (start[c + 1] ?? 0) + 1;
  });
  for (let c = 0; c < cols * rows; c++) start[c + 1] = (start[c + 1] ?? 0) + (start[c] ?? 0);
  const pieces = new Int32Array(start[cols * rows] ?? 0);
  const fill = start.slice(0, cols * rows);
  each((c, piece) => {
    const at = fill[c] ?? 0;
    pieces[at] = piece;
    fill[c] = at + 1;
  });
  return { x0, y0, cols, rows, start, pieces };
}

// The height field a road and its marks follow: its own layer's, so a road under a bridge keeps
// its marks on itself.
export const roadField = (graph: Network, layout: Layout, road: number): Elevation =>
  elevation(graph, layout, layout.layers.size === 0 ? -1 : (layout.layers.get(roadKey(road)) ?? 0));
export const nodeField = (graph: Network, layout: Layout, node: number): Elevation =>
  elevation(graph, layout, layout.layers.size === 0 ? -1 : (layout.layers.get(nodeKey(node)) ?? 0));
