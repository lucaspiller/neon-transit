import type { Paint } from '@neon-transit/assets';
import { place, Random, shapes, srgb, toGeometry } from '@neon-transit/assets';
import { Color, Group, Mesh, MeshBasicNodeMaterial } from 'three/webgpu';
import { cameraPosition, float, mix, positionWorld, smoothstep, vec3 } from 'three/tsl';
import { GROUND_HAZE } from './atmosphere.ts';
import { Parts } from './elevated-models.ts';

/**
 * A made-up distant skyline all round the map, for depth on the horizon at night. Rooflines,
 * a few towers, factory chimneys, church spires and a dome, 1.7 to 2.4 km out from a small
 * map and further from a big one (so it always stands clear of the real city, whatever its
 * size). It is drawn in one flat colour just under the night sky's horizon glow and left out
 * of the fog (which would swallow it at that range), so it reads as a faint outline, never as
 * detail. Seeded, so every city gets the same ring.
 */

/** The nearest the ring comes, and the room it keeps beyond the city's far corner, metres. */
const RING_NEAR = 1700;
const RING_CLEARANCE = 900;
/** The ring's depth as a share of its nearest radius (1.7 km to 2.4 km). */
const RING_DEPTH = 2400 / 1700;
/** The radius the heights below are drawn for; further out they scale up, so it reads the same size. */
const REFERENCE_RADIUS = 2050;

/** atmosphere.ts's night horizon, linear: the outline sits just under it. */
const HORIZON = new Color(0x3a4258).multiplyScalar(1.5);
/** The outline's colour at its foot (hazier, nearer the glow) and at its top, as shares of it. */
const FOOT = 0.86;
const TOP = 0.5;
/** Metres up over which the outline darkens from FOOT to TOP. */
const RISE = 220;
/**
 * The ring stands in the haze: from the water line (where it meets the far ground, which the
 * fog has turned the colour of GROUND_HAZE) up to this many metres, it takes that colour, so
 * rooftops rise out of the mist instead of hanging above it, whatever height they are seen from.
 */
const MIST_FROM = -5;
const MIST_TOP = 170;
/** And more of it the higher the eye: looking down through more haze, only the tallest things clear it. */
const MIST_PER_EYE_METRE = 1;
/** Seen from higher than this the ring thins out, and is gone by FADE_TO: above the roofs it floats clear of the ground haze, so it is no horizon. */
const FADE_FROM = 70;
const FADE_TO = 160;

/** A dome's outline (radius, height) at the reference radius. */
const DOME: readonly (readonly [number, number])[] = [
  [0, 0],
  [14, 0],
  [12, 9],
  [7, 15],
  [0.8, 18],
  [0.8, 26],
  [0, 27],
];

const PLAIN: Paint = { color: srgb(0xffffff) };

export interface Skyline {
  readonly root: Group;
  /** By day the sky is bright and the ring would only be a grey smudge: hidden. */
  setDay(on: boolean): void;
  dispose(): void;
  readonly stats: { readonly triangles: number };
}

/**
 * The ring for a square city `size` metres across (city space, z up); `ground` is the height
 * the rooftops stand on.
 */
export function createSkyline(size: number, ground = 10): Skyline {
  const parts = new Parts();
  const random = new Random(7731);
  const cx = size / 2;
  const cy = size / 2;
  const near = Math.max(RING_NEAR, (size / 2) * Math.SQRT2 + RING_CLEARANCE);
  const far = near * RING_DEPTH;
  // Points around the ring, each facing the centre.
  const at = (angle: number, r: number): [number, number, number] => [
    cx + Math.cos(angle) * r,
    cy + Math.sin(angle) * r,
    angle + Math.PI / 2,
  ];
  const z0 = ground - 40;
  const step = (Math.PI * 2) / 640;
  for (let a = 0; a < Math.PI * 2; a += step * random.range(0.7, 1.4)) {
    const r = random.range(near, far);
    // Taller the further out, so the outline is as high in the sky on a big city as a small one.
    const up = r / REFERENCE_RADIUS;
    const [x, y, rot] = at(a, r);
    const width = r * step * random.range(1.1, 1.8);
    // The roofline: mostly low blocks, with gaps where the land shows through.
    if (random.chance(0.85)) {
      const h = random.range(45, 85) * up * (random.chance(0.15) ? 1.5 : 1);
      parts.add('glow', shapes.box(width, 20, h + 40, PLAIN), place(x, y, z0, rot));
      // A pitched roof on some.
      if (random.chance(0.35)) {
        parts.add(
          'glow',
          shapes.cylinder(width * 0.55, h * 0.25, PLAIN, 4, 0),
          place(x, y, z0 + h + 40, rot + Math.PI / 4),
        );
      }
    }
    const pick = random.float();
    if (pick < 0.03) {
      // A factory chimney.
      const h = random.range(170, 230) * up;
      parts.add('glow', shapes.cylinder(6 * up, h + 40, PLAIN, 6, 4), place(x, y, z0, rot));
    } else if (pick < 0.05) {
      // A church: a square tower and a needle spire.
      const h = random.range(100, 130) * up;
      parts.add('glow', shapes.box(12 * up, 12 * up, h + 40, PLAIN), place(x, y, z0, rot));
      parts.add(
        'glow',
        shapes.cylinder(6.5 * up, random.range(70, 100) * up, PLAIN, 4, 0),
        place(x, y, z0 + h + 40, rot + Math.PI / 4),
      );
    } else if (pick < 0.058) {
      // A dome on a drum.
      const h = random.range(80, 100) * up;
      parts.add('glow', shapes.cylinder(14 * up, h + 40, PLAIN, 10), place(x, y, z0, rot));
      parts.add(
        'glow',
        shapes.lathe(
          DOME.map(([r, z]) => [r * up, z * up] as [number, number]),
          PLAIN,
          10,
        ),
        place(x, y, z0 + h + 40, rot),
      );
    } else if (pick < 0.08) {
      // A slab tower.
      const h = random.range(140, 190) * up;
      parts.add('glow', shapes.box(width * 0.8, 18, h + 40, PLAIN), place(x, y, z0, rot));
    }
  }

  // One flat colour, darker up the outline, out of the fog.
  const material = new MeshBasicNodeMaterial();
  material.fog = false;
  material.transparent = true;
  material.opacityNode = float(1).sub(
    smoothstep(float(FADE_FROM), float(FADE_TO), cameraPosition.y),
  );
  const lift = smoothstep(float(ground), float(ground + RISE), positionWorld.y);
  const base = vec3(HORIZON.r, HORIZON.g, HORIZON.b);
  const outline = base.mul(mix(float(FOOT), float(TOP), lift));
  const mist = vec3(GROUND_HAZE.r, GROUND_HAZE.g, GROUND_HAZE.b);
  const mistTop = float(MIST_TOP).add(cameraPosition.y.max(0).mul(MIST_PER_EYE_METRE));
  material.colorNode = mix(mist, outline, smoothstep(float(MIST_FROM), mistTop, positionWorld.y));

  const root = new Group();
  root.name = 'skyline';
  const owned: { dispose(): void }[] = [material];
  let triangles = 0;
  for (const [, mesh] of parts.meshes) {
    if (mesh.vertexCount === 0) continue;
    const geometry = toGeometry(mesh);
    triangles += (geometry.index?.count ?? geometry.attributes['position']?.count ?? 0) / 3;
    root.add(new Mesh(geometry, material));
    owned.push(geometry);
  }
  return {
    root,
    setDay: (on) => {
      root.visible = !on;
    },
    dispose: () => {
      owned.forEach((o) => {
        o.dispose();
      });
    },
    stats: { triangles },
  };
}
