import type { AssetBuild, AssetMaterial, MaterialName, MeshData } from '@neon-transit/assets';
import {
  busStop,
  createMaterials,
  light,
  place,
  Random,
  shapes,
  toGeometry,
  tramCar,
  tramJoint,
} from '@neon-transit/assets';
import type { City, StreetKind } from '@neon-transit/core';
import { heightAt, ROAD_TYPE } from '@neon-transit/core';
import { types } from '@neon-transit/roadlab/network.ts';
import type { Material, UniformNode } from 'three/webgpu';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
} from 'three/webgpu';
import { attribute, smoothstep, uniform, uv, vec3 } from 'three/tsl';
import type { TrainState, Timetable, XY } from './elevated-path.ts';
import type { Approach, Plaza } from './elevated-plazas.ts';
import { furnish, Taken } from './elevated-plazas.ts';
import { arrivalTime, Centreline, trainAt } from './elevated-path.ts';
import {
  DECK_HALF,
  escalator,
  LINE_CYAN,
  Parts,
  pier,
  RAIL_TOP,
  STATION_HALF,
  station,
  TRACKS,
  tree,
  viaductSpan,
  WARM,
} from './elevated-models.ts';
import { figure } from './person.ts';
import { blob } from './shadows.ts';
import { halfWidth } from './streets.ts';

/**
 * A visual fixture for judging the night look (docs/local/neon-night-rendering.md,
 * step 4): an elevated line on a fixed curved path with a ribbed station, and
 * 2 trains that run through it on a clock. Not part of the simulation: the
 * sim never sees it, nothing routes on it, and it is built once per city.
 *
 * Its materials are its own, outside the city's light map, which shades by
 * horizontal distance alone and would light the deck with the street under
 * it. Platform light is emissive on the station's materials; the street
 * under the span gets its own warm pools from downlights under the deck.
 */

export interface ElevatedOptions {
  /** Centreline control points, city space metres; smoothed through every point. */
  readonly path: readonly XY[];
  /** Deck top above the highest ground under the line, metres. 8 by default. */
  readonly deckHeight?: number;
  readonly station: {
    /** Metres along the smoothed line of the platform's middle. */
    readonly at?: number;
    /** Or the point the platform's middle is nearest. */
    readonly near?: XY;
    /** Platform length, metres. 70 by default. */
    readonly length?: number;
  };
  readonly seed?: number;
  /** Cars per unit. 4 by default. */
  readonly cars?: number;
  /** Units coupled into each train. 2 by default. */
  readonly units?: number;
  /**
   * Squares kept free of buildings ([x0, y0, x1, y1], city metres) to pave
   * and furnish: trees, benches, kiosks, bike racks, lanterns and people.
   */
  readonly plazas?: readonly Plaza[];
  /** Paved ground in front of building entrances: a quieter forecourt than a plaza. */
  readonly approaches?: readonly Approach[];
}

export interface ElevatedStats {
  readonly triangles: number;
  readonly draws: number;
  readonly piers: number;
  readonly length: number;
}

export interface ElevatedLine {
  /** City space (z up): add under the city scene's root. */
  readonly root: Group;
  readonly line: Centreline;
  /** Metres along the line of the platform's middle. */
  readonly stationAt: number;
  /**
   * A clock time, seconds, for stills: one train standing at the platform,
   * the other just leaving it toward the line's start, its tail still under
   * the vault and its front out on the curve.
   */
  readonly stillTime: number;
  readonly stats: ElevatedStats;
  /** Moves the trains to `seconds` on the line's clock: any clock, it loops. */
  update(seconds: number): void;
  /** Where each train is at `seconds`, for tests. */
  trains(seconds: number): readonly TrainState[];
  /** 1 day: no warm pools on the street, dimmer platform light; 0 night. */
  setDaylight(amount: number): void;
  dispose(): void;
}

const CAR_LENGTH = 12;
const CAR_GAP = 1;
const CAR_SPACING = CAR_LENGTH + CAR_GAP;
/** Bogie centres from a car's middle: where it sits on the curve. */
const BOGIE = 4.2;
/** Metres between candidate piers on plain track, and under the station. */
const PIER_STEP = 26;
const STATION_PIER_STEP = 18;
/** How close a pier may come to a street's pavement edge. */
const PIER_CLEAR = 1.6;

/** Tram model kinds the trains are built from. */
const KINDS = ['front', 'middle', 'rear'] as const;

export function createElevatedLine(city: City, options: ElevatedOptions): ElevatedLine {
  const random = new Random(options.seed ?? 11);
  const line = new Centreline(options.path);
  const length = line.length;
  const platform = options.station.length ?? 70;
  const stationAt =
    options.station.at ??
    (options.station.near === undefined
      ? length / 2
      : line.nearest(options.station.near[0], options.station.near[1]));
  const groundAt = (x: number, y: number): number => heightAt(city, x, y);
  let highest = -Infinity;
  for (let s = 0; s <= length; s += 5) {
    const p = line.at(s);
    highest = Math.max(highest, groundAt(p.x, p.y));
  }
  const top = highest + (options.deckHeight ?? 8);

  const outsideMaterials = createMaterials();
  const insideMaterials = createMaterials();
  const warmth: UniformNode<'float', number> = uniform(1);
  warmInside(insideMaterials, warmth);
  const root = new Group();
  root.name = 'elevated';
  const owned: { dispose(): void }[] = [];
  let triangles = 0;
  let draws = 0;
  const addParts = (
    parts: Parts,
    materials: Record<MaterialName, AssetMaterial>,
    name: string,
  ): void => {
    for (const [material, mesh] of parts.meshes) {
      if (mesh.vertexCount === 0) {
        continue;
      }
      const geometry = toGeometry(mesh);
      const object = new Mesh(geometry, materials[material].material);
      object.name = `elevated-${name}-${material}`;
      root.add(object);
      owned.push(geometry);
      triangles += mesh.triangleCount;
      draws++;
    }
  };

  // The line: plain deck either side of the station, the station's own wider deck between.
  const outside = new Parts();
  const inside = new Parts();
  // Glass lit from inside: drawn additively and from both sides, so the ribs
  // and bars in front of or behind it stay dark lines across it.
  const glass = new Parts();
  const st0 = stationAt - platform / 2 - 3;
  const st1 = stationAt + platform / 2 + 3;
  viaductSpan(outside, line, 0, st0, top);
  viaductSpan(outside, line, st1, length, top);
  station(
    inside,
    outside,
    glass,
    line,
    { middle: stationAt, length: platform, top },
    random.seed(),
  );

  // Piers where they stand clear of every street; the station's closer together.
  const piers: number[] = [];
  const clear = (x: number, y: number): boolean => clearOfStreets(city, x, y, PIER_CLEAR + 1.3);
  for (let s = 6; s <= length - 4;) {
    const inStation = s > st0 - 2 && s < st1 + 2;
    const p = line.at(s);
    if (clear(p.x, p.y)) {
      piers.push(s);
      s += inStation ? STATION_PIER_STEP : PIER_STEP;
    } else {
      s += 2;
    }
  }
  const pools: Pool[] = [];
  const taken = new Taken();
  const blobs: { x: number; y: number; z: number; turn: number }[] = [];
  for (const s of piers) {
    const p = line.at(s);
    const ground = groundAt(p.x, p.y);
    const half = s > st0 && s < st1 ? STATION_HALF : DECK_HALF;
    pier(outside, line, s, ground, top, half);
    taken.add(p.x, p.y, 2.6);
    blobs.push({ x: p.x, y: p.y, z: ground, turn: Math.atan2(p.dy, p.dx) });
    for (const side of [1, -1]) {
      const [x, y] = line.side(s, side * half * 0.4);
      pools.push({ x, y, z: groundAt(x, y), r: 9, color: light(WARM, 0.22) });
    }
  }
  // Downlights under the station deck, every 9 m both sides.
  for (let s = st0 + 4; s < st1 - 2; s += 9) {
    for (const side of [1, -1]) {
      const u = side * 6;
      const [x, y] = line.side(s, u);
      pools.push({ x, y, z: groundAt(x, y), r: 7, color: light(WARM, 0.16) });
      outside.add(
        'glow',
        boxMesh(1.4, 0.3, 0.05, light(WARM, 5)),
        frameMatrix(line, s, u, top - 2.45),
      );
    }
  }

  // The escalator down on the side away from the street the line follows, and life at its foot.
  const escalatorSide: 1 | -1 = -1;
  const foot = escalator(
    inside,
    outside,
    glass,
    line,
    stationAt - platform / 2 + 18,
    top,
    groundAt(...line.side(stationAt, -14)),
    escalatorSide,
  );
  const escalatorTop = line.side(
    stationAt - platform / 2 + 18,
    escalatorSide * (STATION_HALF + 2.2),
  );
  taken.segment(escalatorTop, foot, 2.4);
  taken.add(foot[0], foot[1], 4);
  pools.push({
    x: foot[0],
    y: foot[1],
    z: groundAt(foot[0], foot[1]),
    r: 8,
    color: light(WARM, 0.3),
  });
  for (let i = 0; i < 7; i++) {
    const a = random.range(0, Math.PI * 2);
    const d = random.range(2, 6);
    const x = foot[0] + Math.cos(a) * d;
    const y = foot[1] + Math.sin(a) * d;
    if (clearOfStreets(city, x, y, 0.5, true)) {
      inside.include(
        figure(random, random.chance(0.6)),
        place(x, y, groundAt(x, y), random.range(0, Math.PI * 2)),
      );
    }
  }

  // Street furniture along the nearest kerb under the station: a shelter, trees, people waiting.
  const furniture = new Parts();
  const kerb = nearestKerb(city, ...line.side(stationAt - 10, -16));
  if (kerb !== undefined) {
    const shelterAt = place(kerb.x, kerb.y, groundAt(kerb.x, kerb.y), kerb.turn);
    furniture.include(busStop(random.seed()), shelterAt);
    taken.add(kerb.x - kerb.nx * 0.8, kerb.y - kerb.ny * 0.8, 3.4);
    for (let i = 0; i < 4; i++) {
      const local = new Matrix4().makeTranslation(
        random.range(-2.5, 2.5),
        random.range(-1, -0.4),
        0.15,
      );
      const at = shelterAt
        .clone()
        .multiply(local)
        .multiply(new Matrix4().makeRotationZ(Math.PI / 2 + random.range(-0.5, 0.5)));
      furniture.include(figure(random, random.chance(0.5)), at);
    }
    // Trees along that kerb either side of the shelter, clear of the piers.
    for (let k = -4; k <= 4; k++) {
      if (Math.abs(k) < 1) {
        continue;
      }
      const along = k * 11 + random.range(-1.5, 1.5);
      const x = kerb.x + kerb.ax * along - kerb.nx * 1.6;
      const y = kerb.y + kerb.ay * along - kerb.ny * 1.6;
      if (!clearOfStreets(city, x, y, 0.6, true) || piers.some((s) => dist(line.at(s), x, y) < 4)) {
        continue;
      }
      furniture.include(
        tree(random, random.range(5.5, 7.5)),
        place(x, y, groundAt(x, y), random.range(0, 6)),
      );
      pools.push({ x, y, z: groundAt(x, y), r: 4, color: light(WARM, 0.12) });
      taken.add(x, y, 1.3);
      if (random.chance(0.5)) {
        const px = x - kerb.nx * random.range(1, 2.5) + kerb.ax * random.range(-2, 2);
        const py = y - kerb.ny * random.range(1, 2.5) + kerb.ay * random.range(-2, 2);
        furniture.include(
          figure(random, random.chance(0.5)),
          place(px, py, groundAt(px, py), random.range(0, 6)),
        );
      }
    }
  }

  // The open squares round the line, and a planted strip along its footprint.
  furnish(
    furniture,
    {
      line,
      random,
      taken,
      heightAt: groundAt,
      clear: (x, y, margin) => clearOfStreets(city, x, y, margin, true),
      deckHalf: (s) => (s > st0 && s < st1 ? STATION_HALF : DECK_HALF),
      pool: (x, y, z, r, color) => {
        pools.push({ x, y, z, r, color });
      },
    },
    options.plazas ?? [],
    options.approaches ?? [],
  );

  addParts(outside, outsideMaterials, 'shell');
  addParts(inside, insideMaterials, 'station');
  addParts(furniture, outsideMaterials, 'street');
  const glassMesh = glassLayer(glass, warmth);
  if (glassMesh !== undefined) {
    root.add(glassMesh);
    owned.push(glassMesh.geometry, glassMesh.material as Material);
    triangles += glass.triangles;
    draws++;
  }

  // Warm pools on the street under the deck, and dark feet under the piers.
  const poolMesh = poolLayer(pools);
  root.add(poolMesh);
  owned.push(poolMesh.geometry, poolMesh.material as Material);
  draws++;
  const footShadow = blob(1.6, 2.6, 2.2, 0.08);
  owned.push(footShadow.geometry, footShadow.material);
  const feet = new InstancedMesh(
    footShadow.geometry,
    footShadow.material,
    Math.max(1, blobs.length),
  );
  blobs.forEach((b, i) => feet.setMatrixAt(i, place(b.x, b.y, b.z, b.turn)));
  feet.count = blobs.length;
  feet.name = 'elevated-pier-feet';
  root.add(feet);
  draws++;

  // Trains: per kind of car, one instanced mesh per material sharing their matrices.
  const unit = options.cars ?? 4;
  const cars = unit * (options.units ?? 2);
  const trainLength = cars * CAR_SPACING - CAR_GAP;
  const timetables: Timetable[] = [
    {
      length,
      stop: stationAt,
      train: trainLength,
      speed: 13,
      accel: 1.1,
      dwell: 24,
      headway: 150,
      direction: 1,
    },
    {
      length,
      stop: stationAt,
      train: trainLength,
      speed: 13,
      accel: 1.1,
      dwell: 24,
      headway: 150,
      direction: -1,
    },
  ];
  const trackOf = (direction: 1 | -1): number => (direction === 1 ? TRACKS[1] : TRACKS[0]);
  const lineSeed = random.seed();
  const fleets = new Map<string, InstancedMesh[]>();
  const fleet = (kind: string, build: AssetBuild, count: number): void => {
    const meshes: InstancedMesh[] = [];
    for (const [name, mesh] of build.parts) {
      if (mesh.vertexCount === 0) {
        continue;
      }
      const geometry = toGeometry(mesh);
      owned.push(geometry);
      const instanced = new InstancedMesh(geometry, outsideMaterials[name].material, count);
      const first = meshes[0];
      if (first !== undefined) {
        instanced.instanceMatrix = first.instanceMatrix;
      }
      instanced.count = 0;
      instanced.frustumCulled = false;
      instanced.name = `elevated-train-${kind}-${name}`;
      meshes.push(instanced);
      root.add(instanced);
      triangles += mesh.triangleCount * count;
      draws++;
    }
    fleets.set(kind, meshes);
  };
  const trainCount = timetables.length;
  for (const end of KINDS) {
    const units = cars / unit;
    const count =
      end === 'middle' ? trainCount * cars - 2 * trainCount * units : trainCount * units;
    fleet(
      end,
      metroCar(tramCar({ seed: lineSeed, lineColor: LINE_CYAN, end, length: CAR_LENGTH })),
      Math.max(1, count),
    );
  }
  fleet(
    'joint',
    tramJoint({ length: CAR_GAP + 0.4, neon: 0x000000 }),
    Math.max(1, trainCount * (cars - 1)),
  );

  const matrix = new Matrix4();
  const place2 = (s: number, u: number): XY => line.side(s, u);
  const update = (seconds: number): void => {
    const used = new Map<string, number>();
    const put = (kind: string, m: Matrix4): void => {
      const meshes = fleets.get(kind);
      const first = meshes?.[0];
      if (meshes === undefined || first === undefined) {
        return;
      }
      const i = used.get(kind) ?? 0;
      first.setMatrixAt(i, m);
      used.set(kind, i + 1);
    };
    for (const tt of timetables) {
      const state = trainAt(seconds, tt);
      if (!state.shown) {
        continue;
      }
      const u = trackOf(tt.direction);
      const dir = tt.direction;
      const z = top + RAIL_TOP;
      const carMatrix = (centre: number): Matrix4 | undefined => {
        if (centre < 2 || centre > length - 2) {
          return undefined;
        }
        const f = place2(centre + dir * BOGIE, u);
        const r = place2(centre - dir * BOGIE, u);
        return matrix.copy(
          place((f[0] + r[0]) / 2, (f[1] + r[1]) / 2, z, Math.atan2(f[1] - r[1], f[0] - r[0])),
        );
      };
      for (let c = 0; c < cars; c++) {
        const centre = state.front - dir * (CAR_LENGTH / 2 + c * CAR_SPACING);
        // Units coupled cab to cab: each has its own front and rear.
        const k = c % unit;
        const kind = k === 0 ? 'front' : k === unit - 1 ? 'rear' : 'middle';
        const m = carMatrix(centre);
        if (m !== undefined) {
          put(kind, m);
        }
        if (c + 1 < cars) {
          const joint = carMatrix(centre - dir * (CAR_SPACING / 2));
          if (joint !== undefined) {
            put('joint', joint);
          }
        }
      }
    }
    for (const [kind, meshes] of fleets) {
      const count = used.get(kind) ?? 0;
      const first = meshes[0];
      if (first !== undefined) {
        first.instanceMatrix.needsUpdate = true;
      }
      for (const mesh of meshes) {
        mesh.count = count;
      }
    }
  };

  // The still: the second train pulling out toward the line's start, its
  // tail 10 m inside the vault, while the first stands at the platform.
  let stillTime = 0;
  const [arriving, leaving] = timetables;
  if (arriving !== undefined && leaving !== undefined) {
    const target = stationAt - platform / 2 - trainLength + 10;
    let last = trainAt(0, leaving).front;
    for (let t = 0.05; t < leaving.headway; t += 0.05) {
      const front = trainAt(t, leaving).front;
      if (last > target && front <= target) {
        stillTime = t;
        break;
      }
      last = front;
    }
    const standing = arrivalTime(arriving) + arriving.dwell / 2;
    const offset =
      (((standing - stillTime) % arriving.headway) + arriving.headway) % arriving.headway;
    timetables[0] = { ...arriving, offset };
  }
  update(stillTime);

  return {
    root,
    line,
    stationAt,
    stillTime,
    stats: { triangles: Math.round(triangles), draws, piers: piers.length, length },
    update,
    trains: (seconds) => timetables.map((tt) => trainAt(seconds, tt)),
    setDaylight(amount) {
      poolMesh.visible = amount < 0.3;
      warmth.value = 1 - 0.75 * amount;
    },
    dispose() {
      for (const item of owned) {
        item.dispose();
      }
      for (const set of [outsideMaterials, insideMaterials]) {
        for (const { material } of Object.values(set)) {
          material.dispose();
        }
      }
      root.removeFromParent();
    },
  };
}

/** Warm light from the station's lamps on its own surfaces: albedo times a warm white. */
function warmInside(
  materials: Record<MaterialName, AssetMaterial>,
  warmth: UniformNode<'float', number>,
): void {
  const [r, g, b] = light(WARM, 0.55);
  for (const name of ['stone', 'paving', 'metal', 'paint', 'rubber'] as const) {
    const { material, nodes } = materials[name];
    material.emissiveNode = nodes.emissive.add(nodes.color.mul(vec3(r, g, b)).mul(warmth));
  }
}

/**
 * A tram car made into this line's metro car: the window band warm whatever
 * the tram's seed picked, and a cyan sill along the whole body, unbroken by
 * the doors, so a train reads as one line of cyan under one row of warm.
 */
function metroCar(build: AssetBuild): AssetBuild {
  const glow = build.parts.get('glow');
  if (glow === undefined) {
    return build;
  }
  const warm = light(0xffb468, 1);
  let reach = 0;
  for (let i = 0; i < glow.vertexCount; i++) {
    reach = Math.max(reach, Math.abs(glow.positions[i * 3] ?? 0));
    const r = glow.colors[i * 3] ?? 0;
    const g = glow.colors[i * 3 + 1] ?? 0;
    const b = glow.colors[i * 3 + 2] ?? 0;
    const top = Math.max(r, g, b);
    // The window band and doorways: a near-white, warm or cool by the tram's
    // seed. The line's stripes, head and tail lights are coloured or brighter.
    if (top < 1.6 && Math.min(r, g, b) > top * 0.3) {
      const k = (top / 0.6) * 1.1;
      glow.colors.splice(i * 3, 3, warm[0] * k, warm[1] * k, warm[2] * k);
    }
  }
  const sill = light(LINE_CYAN, 3.2);
  for (const side of [1, -1]) {
    glow.append(
      shapes.box(reach * 2 - 0.3, 0.03, 0.17, { color: sill }),
      place(0, side * 1.215, 0.76),
    );
  }
  return build;
}

/** The glass parts as one additive, two-sided, unlit mesh in their vertex colours. */
function glassLayer(glass: Parts, warmth: UniformNode<'float', number>): Mesh | undefined {
  const mesh = glass.meshes.get('glow');
  if (mesh === undefined || mesh.vertexCount === 0) {
    return undefined;
  }
  const geometry = toGeometry(mesh);
  const material = new MeshBasicNodeMaterial();
  material.colorNode = attribute('color', 'vec3').mul(warmth);
  material.blending = AdditiveBlending;
  material.transparent = true;
  material.depthWrite = false;
  material.side = DoubleSide;
  material.fog = true;
  const object = new Mesh(geometry, material);
  object.name = 'elevated-glass';
  object.renderOrder = 3;
  return object;
}

interface Pool {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly r: number;
  readonly color: readonly [number, number, number];
}

/** One quad per pool, added on top of whatever is under it, fading to nothing at its rim. */
function poolLayer(pools: readonly Pool[]): Mesh {
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  for (const p of pools) {
    const corners = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, -1],
      [1, 1],
      [-1, 1],
    ] as const;
    for (const [cx, cy] of corners) {
      positions.push(p.x + cx * p.r, p.y + cy * p.r, p.z + 0.12);
      colors.push(...p.color);
      uvs.push(cx, cy);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.computeBoundingSphere();
  const material = new MeshBasicNodeMaterial();
  const r = uv().length();
  const falloff = smoothstep(1, 0, r).pow(2);
  material.colorNode = attribute('color', 'vec3').mul(falloff);
  material.blending = AdditiveBlending;
  material.transparent = true;
  material.depthWrite = false;
  material.polygonOffset = true;
  material.polygonOffsetFactor = -4;
  material.polygonOffsetUnits = -8;
  material.fog = true;
  const mesh = new Mesh(geometry, material);
  mesh.name = 'elevated-pools';
  mesh.renderOrder = 2;
  return mesh;
}

function boxMesh(
  w: number,
  d: number,
  h: number,
  color: readonly [number, number, number],
): MeshData {
  return shapes.box(w, d, h, { color });
}

function frameMatrix(line: Centreline, s: number, u: number, z: number): Matrix4 {
  const p = line.at(s);
  return place(p.x - p.dy * u, p.y + p.dx * u, z, Math.atan2(p.dy, p.dx));
}

function dist(p: { x: number; y: number }, x: number, y: number): number {
  return Math.hypot(p.x - x, p.y - y);
}

/** Distance from (x, y) to the segment a-b. */
function segmentDistance(
  x: number,
  y: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { d: number; t: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
  return { d: Math.hypot(x - ax - dx * t, y - ay - dy * t), t };
}

/**
 * Is (x, y) at least `margin` metres clear of every street's pavement
 * (`kerbOnly`: of every carriageway, so on a pavement is fine)?
 */
export function clearOfStreets(
  city: City,
  x: number,
  y: number,
  margin: number,
  kerbOnly = false,
): boolean {
  const { from, to } = city.edges;
  for (let e = 0; e < from.length; e++) {
    const a = from[e] ?? 0;
    const b = to[e] ?? 0;
    const { d } = segmentDistance(
      x,
      y,
      city.nodes.x[a] ?? 0,
      city.nodes.y[a] ?? 0,
      city.nodes.x[b] ?? 0,
      city.nodes.y[b] ?? 0,
    );
    const reach = kerbOnly ? carriageway(city, e) : halfWidth(city, e);
    if (d < reach + margin) {
      return false;
    }
  }
  return true;
}

function carriageway(city: City, edge: number): number {
  return types[ROAD_TYPE[(city.edges.kind[edge] ?? 0) as StreetKind]].half;
}

/**
 * The kerb nearest (x, y): a point on it, its direction (ax, ay), the
 * normal toward the road (nx, ny), and the turn that puts a bus stop's road
 * (its +y) on the road.
 */
function nearestKerb(
  city: City,
  x: number,
  y: number,
):
  | { x: number; y: number; ax: number; ay: number; nx: number; ny: number; turn: number }
  | undefined {
  let best: ReturnType<typeof nearestKerb>;
  let bestD = Infinity;
  const { from, to } = city.edges;
  for (let e = 0; e < from.length; e++) {
    const a = from[e] ?? 0;
    const b = to[e] ?? 0;
    const ax = city.nodes.x[a] ?? 0;
    const ay = city.nodes.y[a] ?? 0;
    const bx = city.nodes.x[b] ?? 0;
    const by = city.nodes.y[b] ?? 0;
    const { d, t } = segmentDistance(x, y, ax, ay, bx, by);
    // Away from the ends, where junctions are.
    if (t < 0.15 || t > 0.85) {
      continue;
    }
    const half = carriageway(city, e);
    const kerbGap = Math.abs(d - half);
    if (kerbGap >= bestD) {
      continue;
    }
    const l = Math.hypot(bx - ax, by - ay) || 1;
    const ux = (bx - ax) / l;
    const uy = (by - ay) / l;
    const cx = ax + (bx - ax) * t;
    const cy = ay + (by - ay) * t;
    // Normal from the centreline out to (x, y); the road is back the other way.
    const side = Math.sign((x - cx) * -uy + (y - cy) * ux) || 1;
    const ox = -uy * side;
    const oy = ux * side;
    bestD = kerbGap;
    best = {
      x: cx + ox * half,
      y: cy + oy * half,
      ax: ux,
      ay: uy,
      nx: -ox,
      ny: -oy,
      // A bus stop's road is its +y: turn that onto (nx, ny).
      turn: Math.atan2(ox, -oy),
    };
  }
  return best;
}
