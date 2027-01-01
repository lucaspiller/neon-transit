import { PAVING_PALE } from './paving-pale.ts';
import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import type { Node, Texture, UniformNode } from 'three/webgpu';
import { DoubleSide, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  attribute,
  float,
  mix,
  positionWorld,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { MATERIALS, flatNoise, litCheaplyAtNight, srgb } from '@neon-transit/assets';
import { grassSurface, lowSunGreen } from './grass-look.ts';
import { WetRoads } from './wet.ts';
import { lampOn } from './lamp-switch.ts';

/**
 * Materials for the parts of the city that aren't assets: the ground, the
 * water, the road surface and the pools of lamp light on it. Same rules as
 * the style bible: dark, wet, and lit by what's on it. Lamp light comes from
 * the light map (see lightmap.ts), read at each fragment's world position.
 */

type Float = Node<'float'>;
type Vec3Node = Node<'vec3'>;

/** World-space noise in metres; three's world is y-up, so the ground plane is x, z. */
function groundNoise(scale: number, seed: number): Float {
  return flatNoise(positionWorld.xz.mul(scale), seed);
}

/** What the light map says about the current fragment. */
export interface StreetLight {
  /** All the light falling here, lamps and cars, linear HDR. */
  readonly light: Vec3Node;
  /** Just the lamps'. */
  readonly lamps: Vec3Node;
  /** Just the cars' (see carlight.ts). */
  readonly cars: Vec3Node;
  /** Metres above the ground under this point. */
  readonly aboveGround: Float;
  /**
   * 1 by day, for looking at the roads: no lamp or car light, dry roads,
   * and plain daytime colours. 0 at night.
   */
  readonly day: UniformNode<'float', number>;
  /** Wetness, and the reflections on wet roads (see wet.ts). */
  readonly wet: WetRoads;
  /**
   * 1 on lawn, 0 elsewhere: the gardens and parks from the lawn mask (see lawn-mask.ts), and the
   * ground along the city's edge, which turns to meadow to meet the landscape.
   */
  readonly lawn: Float;
  /** The albedo of the meadow here, linear: what the landscape paints (see grass.ts). */
  readonly meadow: Vec3Node;
}

/** The ground this far in from the city's edge or less is meadow, then fades to bare earth over the next, metres. */
export const RIM_MEADOW = 40;
export const RIM_FADE = 100;

/**
 * Reads the light map at the fragment's position (three space: city y is
 * -z), plus the car light map's node when there is one.
 */
export function streetLight(
  map: Texture,
  citySize: number,
  cars: Vec3Node = vec3(0, 0, 0),
  wet: WetRoads = new WetRoads(),
  lawns?: Texture,
  meadow?: Texture,
): StreetLight {
  const p = vec2(positionWorld.x, positionWorld.z.negate()).div(citySize);
  const sample = texture(map, p);
  const inside = step(0, p.x).mul(step(p.x, 1)).mul(step(0, p.y)).mul(step(p.y, 1));
  const day = uniform(0);
  const night = float(1).sub(day);
  const edge = p.x.min(p.y).min(float(1).sub(p.x)).min(float(1).sub(p.y)).mul(citySize);
  const rim = float(1).sub(smoothstep(RIM_MEADOW, RIM_FADE, edge));
  // Each neighbourhood's pools come on with its lamps (lamp-switch.ts).
  const lamps = sample.rgb.mul(inside).mul(lampOn(day, positionWorld.x, positionWorld.z));
  const carLight = cars.mul(night);
  return {
    light: lamps.add(carLight),
    lamps,
    cars: carLight,
    aboveGround: positionWorld.y.sub(sample.a),
    day,
    wet,
    lawn: lawns === undefined ? float(0) : texture(lawns, p).r.max(rim).mul(inside),
    meadow: meadow === undefined ? vec3(0, 0, 0) : texture(meadow, p).rgb,
  };
}

/**
 * How lamp light shows on the ground and road: a floor, since wet dark
 * asphalt still throws plenty of it back, plus some per unit of albedo so
 * paint and kerbs stand out.
 */
const GROUND_FLOOR = 0.3;
const GROUND_GAIN = 3;
/** And on walls, which face sideways to it and fade out with height. */
const WALL_GAIN = 7;
const WALL_REACH = 7;
/** Headlights sit low: their light climbs a wall only a few metres. */
const CAR_WALL_REACH = 3.5;
/** Car light on cars and buses: enough to show on dark paint without blowing out light paint and chrome. */
const VEHICLE_GAIN = 2;

/** How much of the lamp light the old dark lawns caught a lawn of the meadow's albedo catches. */
const LAWN_LAMP = 0.2;

/** Bare earth takes lamp light like the verges: dark, so the paving round it reads pale. */
const EARTH_FLOOR = 0.1;

/**
 * Bare earth by night and by day: its colour for the scene's lights (`color`) and, by night, the
 * albedo the lamps' light falls on. The city's ground and the landscape's shelf under the sea
 * share it, noise and all.
 */
export function earthSurface(day: Float): { color: Vec3Node; albedo: Vec3Node } {
  const patch = groundNoise(0.02, 1.7).mul(0.5).add(0.5);
  const grit = groundNoise(0.6, 4.1).mul(0.15).add(1);
  const earth: Vec3Node = mix(vec3(...srgb(0x141318)), vec3(...srgb(0x161a14)), patch);
  const dayEarth = vec3(...srgb(0x6f7a5c)).mul(lowSunGreen);
  return { color: mix(earth, dayEarth, day).mul(grit), albedo: earth.mul(grit) };
}

/** Bare ground between lots: dark earth and paving, damp. */
export function groundMaterial(
  lit: StreetLight,
  tint?: { readonly color: readonly [number, number, number]; readonly on: UniformNode<'float'> },
): MeshStandardNodeMaterial {
  const material = litCheaplyAtNight(new MeshStandardNodeMaterial());
  const patch = groundNoise(0.02, 1.7).mul(0.5).add(0.5);
  const grit = groundNoise(0.6, 4.1).mul(0.15).add(1);
  const bare = earthSurface(lit.day);
  // Earth takes the sun and the lamps like any ground. Lawns are the landscape's meadow,
  // shaded as it is (grass-look.ts), so the ground runs into the land with no seam; the lamps'
  // pools add to them at the strength they had on the old dark lawns.
  const grass = grassSurface(lit.meadow, lit.day);
  const color = mix(bare.color, grass.color, lit.lawn);
  const earthLight = bare.albedo.mul(GROUND_GAIN).add(EARTH_FLOOR).mul(lit.light);
  const lawnLight = grass.emissive.add(
    lit.meadow.mul(LAWN_LAMP).mul(GROUND_GAIN).add(EARTH_FLOOR).mul(lit.light),
  );
  const emissive = mix(earthLight, lawnLight, lit.lawn);
  if (tint === undefined) {
    material.colorNode = color;
    material.emissiveNode = emissive;
  } else {
    // Debug: the level's colour, lit up so it shows by night too.
    const paint = vec3(...tint.color).mul(grit);
    material.colorNode = mix(color, paint, tint.on);
    material.emissiveNode = mix(emissive, paint.mul(0.35), tint.on);
  }
  material.roughnessNode = mix(float(0.75).add(patch.mul(0.2)), float(1), lit.lawn);
  material.metalnessNode = float(0);
  material.polygonOffset = true;
  material.polygonOffsetFactor = 1;
  material.polygonOffsetUnits = 1;
  return material;
}

/** Still black water with a slow ripple in its roughness, so lights smear on it. */
export function waterMaterial(): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial();
  const ripple = groundNoise(0.08, 9.3).mul(0.5).add(0.5);
  material.colorNode = vec3(...srgb(0x05080d));
  material.roughnessNode = float(0.06).add(ripple.mul(0.12));
  material.metalnessNode = float(0.6);
  return material;
}

/** Each of Road Lab's coats by night (dark and wet) and by day; others draw as pavement. */
const COATS: Readonly<Record<string, { night: number; day: number }>> = {
  deck: { night: 0x2a2826, day: 0x8a8782 },
  piers: { night: 0x24221f, day: 0x7a7670 },
  pavement: { night: 0x4c4a47, day: 0x9a9a94 },
  asphalt: { night: 0x0a0b0e, day: 0x45484e },
  reservation: { night: 0x141c12, day: 0x5f7a4a },
  kerbs: { night: 0x5e5c58, day: 0xc4c4bc },
  markings: { night: 0x8a8a80, day: 0xf2f2ea },
};

/** Coats that are paler still under a shining sun. */
const SUNNY_COATS: Readonly<Record<string, number>> = { asphalt: 0x5c5f65 };

/** Coats that hold water: asphalt and paint fully, pavement a little. */
const WET_COATS: Readonly<Record<string, number>> = { asphalt: 1, markings: 1, pavement: 0.2 };
/**
 * The lamp light every coat shows whatever its colour (GROUND_FLOOR elsewhere): asphalt much
 * less, so from above roads read dark between pale pavements and plazas, the pools on them warm.
 */
const COAT_FLOOR: Readonly<Record<string, number>> = {
  asphalt: 0.1,
  markings: 0.2,
  reservation: 0.1,
};
/** How much of the lamp pools a soaked road loses to its reflections. */
const WET_POOL_LOSS = 0.8;
/** And of the headlight cones. */
const WET_CONE_LOSS = 0.6;

/**
 * One of Road Lab's road coats (see roads.ts): its colour, darkened on walls
 * by the `shade` attribute, lit by lamps and car lights like the ground.
 * Wet coats get puddles, a rippled film and the reflected highlights of
 * nearby signs, lamps and cars (wet.ts), as wet as `lit.wet.wetness`.
 */
export function roadMaterial(
  lit: StreetLight,
  coat: string,
  tint?: { readonly color: readonly [number, number, number]; readonly on: UniformNode<'float'> },
): MeshStandardNodeMaterial {
  const material = litCheaplyAtNight(new MeshStandardNodeMaterial());
  const colors = COATS[coat] ?? COATS['pavement'] ?? { night: 0, day: 0 };
  const shade = attribute('shade', 'float');
  const holds = WET_COATS[coat] ?? 0;
  const floor = COAT_FLOOR[coat] ?? GROUND_FLOOR;
  const grain = groundNoise(1.3, 5.5).mul(0.12).add(1);
  // Under a shining sun asphalt is a lighter grey, so roads read as roads and not black bands.
  const sunny = smoothstep(0.6, 0.9, lit.day);
  const dayColor = mix(
    vec3(...srgb(colors.day)),
    vec3(...srgb(SUNNY_COATS[coat] ?? colors.day)),
    sunny,
  );
  const color = mix(vec3(...srgb(colors.night)), dayColor, lit.day).mul(grain);
  const { wet } = lit;
  // Water sends light on rather than scattering it: a wet road shows less of its lamp pools and
  // headlight cones and more of the lights themselves, as the highlights below. Only as much as
  // the coat holds water: pavements a little, verges and medians not at all.
  const soak = wet.wetness.mul(wet.reflect).mul(holds);
  const pooled = lit.lamps
    .mul(float(1).sub(soak.mul(WET_POOL_LOSS)))
    .add(lit.cars.mul(float(1).sub(soak.mul(WET_CONE_LOSS))));
  if (holds === 0) {
    const plain = color.mul(shade).mul(GROUND_GAIN).add(floor).mul(pooled);
    material.colorNode = color.mul(shade);
    material.emissiveNode = plain;
    material.roughnessNode = float(0.85);
    material.metalnessNode = float(0.05);
    if (tint !== undefined) {
      const paint = vec3(...tint.color)
        .mul(shade)
        .mul(grain);
      material.colorNode = mix(color.mul(shade), paint, tint.on);
      material.emissiveNode = mix(plain, paint.mul(0.35), tint.on);
    }
    material.side = DoubleSide;
    return material;
  }
  const surface = wet.surface();
  const film = wet.wetness.mul(holds);
  const puddles = surface.puddles.mul(holds);
  // Water darkens what it soaks; standing water most.
  const albedo = color
    .mul(shade)
    .mul(float(1).sub(puddles.mul(0.35)))
    .mul(float(1).sub(film.mul(0.15)));
  // Puddles throw a little more of the lamp back, as a sheen: less where the reflections show the lamp itself.
  const sheen = puddles.mul(float(0.15).sub(wet.reflect.mul(0.1)));
  const emissive = albedo.mul(GROUND_GAIN).add(sheen.add(floor)).mul(pooled);
  // Dry, rough as the ground: a glossier road catches the sun so tightly that a street sloping
  // a degree or two more than the junction it meets reads as a lighter patch, edged at the seam.
  // Paint stays a little rougher than the water on asphalt, so streaks break at it.
  const dry = float(coat === 'markings' ? 0.7 : 0.85);
  const damp = float(coat === 'markings' ? 0.42 : 0.3);
  const glossy = mix(mix(dry, damp, film), float(coat === 'markings' ? 0.12 : 0.05), puddles);
  // By night the scene's own specular would mirror the pale sky over the whole road: there the
  // highlights below are all the road reflects, and between them the asphalt stays black.
  const roughness = mix(glossy, dry, wet.night);
  const off = tint?.on ?? float(0);
  // The highlights' own gloss: the water's, not the grain's under it.
  const gloss = mix(
    float(coat === 'markings' ? 0.3 : 0.17),
    float(coat === 'markings' ? 0.12 : 0.035),
    puddles,
  );
  const reflected = wet.highlights(
    surface.normal,
    gloss,
    film.mul(float(0.55).add(puddles.mul(0.45))).mul(surface.cover),
    surface.footprint,
    off,
  );
  const lit2 = emissive.add(reflected);
  if (tint === undefined) {
    material.colorNode = albedo;
    material.emissiveNode = lit2;
  } else {
    // Debug: the level's colour, lit up so it shows by night too.
    const paint = vec3(...tint.color)
      .mul(shade)
      .mul(grain);
    material.colorNode = mix(albedo, paint, tint.on);
    material.emissiveNode = mix(lit2, paint.mul(0.35), tint.on);
  }
  material.roughnessNode = roughness;
  // Water over asphalt is a dielectric: no more metal than the dry road.
  material.metalnessNode = float(0.05);
  // Road Lab's slabs don't keep one winding, so both sides draw and light.
  material.side = DoubleSide;
  return material;
}

/** How much of their own glow buildings keep by day. */
export const DAY_GLOW = 0.15;

/** Materials whose surfaces stand in the street and catch lamp light near the ground. */
const WALLS: readonly MaterialName[] = [
  'facade',
  'stone',
  'roof',
  'paving',
  'metal',
  'paint',
  'rubber',
  'glass',
];

/**
 * Adds lamp light from the light map to the asset materials, fading out up
 * a wall so the ground floor glows and the roofline stays dark. Changes the
 * materials in place: make a set for the city with createMaterials().
 */
export function lightBuildings(
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
  lit: StreetLight,
): void {
  const fade = smoothstep(WALL_REACH, 0, lit.aboveGround);
  const carFade = smoothstep(CAR_WALL_REACH, 0, lit.aboveGround);
  const light = lit.lamps.mul(fade).add(lit.cars.mul(carFade));
  // By day lit windows and signs fade to a hint, as they would in sunlight.
  const glow = mix(float(1), float(DAY_GLOW), lit.day);
  for (const name of MATERIALS) {
    const { material, nodes } = materials[name];
    const own = nodes.emissive.mul(glow);
    const color =
      name === 'paving' ? nodes.color.mul(mix(float(PAVING_PALE), float(1), lit.day)) : nodes.color;
    if (name === 'paving') {
      material.colorNode = color;
    }
    material.emissiveNode = WALLS.includes(name) ? own.add(color.mul(light).mul(WALL_GAIN)) : own;
  }
}

/**
 * Adds car light to the materials of things that move (cars, buses, stops),
 * so a car driving into another's headlights lights up. No fade with height:
 * they're always on the street, bridges included. Changes them in place.
 */
export function lightVehicles(
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
  cars: Vec3Node,
): void {
  for (const name of WALLS) {
    const { material, nodes } = materials[name];
    material.emissiveNode = carLit(nodes.emissive, nodes.color, cars);
  }
}

/** A vehicle surface's own glow plus other cars' headlights on its colour. */
export function carLit(emissive: Vec3Node, color: Vec3Node, cars: Vec3Node): Vec3Node {
  return emissive.add(color.mul(cars).mul(VEHICLE_GAIN));
}
