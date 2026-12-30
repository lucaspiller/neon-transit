import type { Node } from 'three/webgpu';
import { DoubleSide, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs,
  attribute,
  clamp,
  float,
  floor,
  fract,
  hash,
  length,
  max,
  min,
  mix,
  mx_noise_float,
  positionLocal,
  select,
  smoothstep,
  step,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import { LAND_USES } from '@neon-transit/core';
import type { MaterialName } from './kit/build.ts';
import { srgb, USE_HEX } from './palette.ts';

/** The node graph of a material, kept so debug views can show one part of it. */
export interface MaterialNodes {
  readonly color: Node<'vec3'>;
  readonly emissive: Node<'vec3'>;
  readonly roughness: Node<'float'>;
  readonly metalness: Node<'float'>;
}

export interface AssetMaterial {
  readonly material: MeshStandardNodeMaterial;
  readonly nodes: MaterialNodes;
}

/**
 * Brightness of a lit window, in multiples of white before tonemapping.
 * There are 2 levels, a lamp-lit room and a dimmer one; a spread of
 * brighter ones bloomed into white dots and fought the signs.
 */
const WINDOW_LIGHT = 1.4;
const WINDOW_DIM = 0.7;

/**
 * Albedo lift for building walls, roofs and stonework over the palette's
 * values. The palette colours are what each surface is; this is how much
 * of the sky glow and lamp light a dark, wet city surface sends back.
 */
const WALL_ALBEDO = 2.2;
const ROOF_ALBEDO = 2.2;

type Float = Node<'float'>;
type Vec3Node = Node<'vec3'>;

const vertexColor = (): Vec3Node => attribute('color', 'vec3');
const facadeParams = (): Node<'vec4'> => attribute('facade', 'vec4');
const windowParams = (): Node<'vec4'> => attribute('windows', 'vec4');

/** A uint-safe hash of a few non-negative whole numbers. */
function hash3(a: Float, b: Float, c: Float): Float {
  return hash(a.add(b.mul(1013)).add(c.mul(4099)).add(100_000));
}

/** Lit-window colour for a land-use index (0 to 5). */
function useColor(index: Float): Vec3Node {
  let color: Vec3Node = vec3(...srgb(USE_HEX.homes));
  LAND_USES.forEach((use, i) => {
    if (i > 0) {
      color = select(index.equal(float(i)), vec3(...srgb(USE_HEX[use])), color);
    }
  });
  return color;
}

/** Low-frequency stains, 0.75 to 1.25, from metre-scale uv. */
function stains(scale: number): Float {
  const p = uv().mul(scale);
  return mx_noise_float(vec3(p.x, p.y, 0.3))
    .mul(0.25)
    .add(1);
}

/**
 * Walls with a window grid. uv is metres along the wall and up from the
 * building's base; the facade and windows attributes set the grid (see
 * Paint). Where windows.x is 0 the wall is plain.
 */
function facade(): AssetMaterial {
  const f = facadeParams();
  const w = windowParams();
  const p = uv();
  const bay = max(f.x, 0.01);
  const floorHeight = max(f.y, 0.01);
  const ground = f.z;
  const seed = f.w;
  const gx = p.x.div(bay);
  const gy = p.y.sub(ground).div(floorHeight);
  const cx = floor(gx);
  const cy = floor(gy);
  const fx = fract(gx);
  const fy = fract(gy);
  const halfW = w.x.mul(0.5);
  const halfH = w.y.mul(0.5);
  const hasWindows = step(0.001, w.x).mul(step(ground, p.y));
  const dx = abs(fx.sub(0.5));
  const dy = abs(fy.sub(0.55));
  const inWindow = step(dx, halfW).mul(step(dy, halfH)).mul(hasWindows);
  // A recess 10 cm round each window, in bay units.
  const frameX = halfW.add(float(0.1).div(bay));
  const frameY = halfH.add(float(0.1).div(floorHeight));
  const inFrame = step(dx, frameX).mul(step(dy, frameY)).mul(hasWindows).sub(inWindow);
  // Streaks below the sill, in the window's column.
  const belowSill = step(fy, float(0.55).sub(halfH)).mul(step(dx, halfW)).mul(hasWindows);
  const streak = mx_noise_float(vec3(p.x.mul(6), p.y.mul(0.4), seed))
    .mul(0.5)
    .add(0.5);

  // Lit windows cluster: a flat or an office floor spans a few bays, so the
  // decision is mostly per group of 3 bays and partly per window.
  const h1 = hash3(floor(cx.div(3)), cy, seed.add(1))
    .mul(0.7)
    .add(hash3(cx, cy, seed).mul(0.3));
  const h2 = hash3(cx.add(57), cy, seed);
  const h3 = hash3(cx.add(113), cy, seed);
  const darkFloor = step(hash3(float(7), cy, seed), 0.08);
  const lit = step(h1, w.z).mul(float(1).sub(darkFloor)).mul(inWindow);
  const pair = w.w;
  const first = pair.sub(floor(pair.div(8)).mul(8));
  const second = floor(pair.div(8));
  const useIdx = select(h2.lessThan(0.82), first, second);
  // Curtains: some windows only lit through the lower part.
  const curtain = select(h3.lessThan(0.25), smoothstep(0.75, 0.55, fy), float(1));
  // Big panes glow less each, so a curtain wall doesn't outshine its street.
  const area = float(1.25).sub(w.x.mul(w.y)).clamp(0.4, 1);
  const level = select(h2.fract().mul(7).fract().lessThan(0.5), float(1), float(WINDOW_DIM));
  const brightness = level.mul(curtain).mul(area);
  const emissive = useColor(useIdx).mul(lit.mul(brightness).mul(WINDOW_LIGHT));

  const base = vertexColor().mul(WALL_ALBEDO);
  const groundDarken = mix(float(0.55), float(1), smoothstep(0, 3, p.y));
  const wall = base
    .mul(stains(0.15))
    .mul(groundDarken)
    .mul(float(1).sub(belowSill.mul(streak).mul(0.35)));
  const glass = vec3(0.012, 0.014, 0.02);
  const color = mix(mix(wall, wall.mul(0.45), inFrame), glass, inWindow);
  const wet = smoothstep(0.6, 0, p.y);
  const roughness = mix(mix(float(0.85), float(0.35), wet), float(0.06), inWindow);
  const metalness = inWindow.mul(0.4);
  return standard({ color, emissive, roughness, metalness });
}

/** Wet roofs and paving: puddles of low roughness. */
function roof(): AssetMaterial {
  const p = uv();
  const puddle = smoothstep(0.25, 0.5, mx_noise_float(vec3(p.x.mul(0.12), p.y.mul(0.12), 1.7)));
  const color = vertexColor()
    .mul(ROOF_ALBEDO)
    .mul(stains(0.3))
    .mul(mix(float(1), float(0.6), puddle));
  return standard({
    color,
    emissive: vec3(0, 0, 0),
    roughness: mix(float(0.8), float(0.4), puddle),
    metalness: float(0),
  });
}

/**
 * Wet flagstones in courses 0.9 m long, flags 0.6 m wide, every other
 * course offset by half a flag: each flag a shade apart, dark joints
 * between, and the roof's puddles. uv is metres.
 */
function paving(): AssetMaterial {
  const p = uv();
  const course = floor(p.y.div(0.9));
  const across = p.x.div(0.6).add(fract(course.mul(0.5)));
  const cell = vec2(floor(across), course);
  const shade = hash(cell.x.mul(17.3).add(cell.y.mul(131.7)))
    .mul(0.22)
    .add(0.88);
  const ex = fract(across);
  const ey = fract(p.y.div(0.9));
  // Joints about 1.5 cm wide.
  const edge = smoothstep(0, 0.03, ex.min(float(1).sub(ex))).mul(
    smoothstep(0, 0.02, ey.min(float(1).sub(ey))),
  );
  const puddle = smoothstep(0.25, 0.5, mx_noise_float(vec3(p.x.mul(0.12), p.y.mul(0.12), 1.7)));
  const color = vertexColor()
    .mul(ROOF_ALBEDO)
    .mul(shade)
    .mul(mix(float(0.55), float(1), edge))
    .mul(stains(0.3))
    .mul(mix(float(1), float(0.6), puddle));
  return standard({
    color,
    emissive: vec3(0, 0, 0),
    roughness: mix(float(0.8), float(0.35), puddle.max(float(1).sub(edge).mul(0.5))),
    metalness: float(0),
  });
}

function surface(roughness: number, metalness: number, grime = 0, lift = 1): AssetMaterial {
  // Dirt toward the ground, in asset space (z up).
  const low = smoothstep(1.2, 0, positionLocal.z).mul(grime);
  const color = vertexColor()
    .mul(lift)
    .mul(stains(0.6))
    .mul(float(1).sub(low.mul(0.5)));
  return standard({
    color,
    emissive: vec3(0, 0, 0),
    roughness: float(roughness).add(low.mul(0.2)),
    metalness: float(metalness),
  });
}

/** Plain light: the vertex colour is HDR emission. */
function glow(): AssetMaterial {
  return standard({
    color: vec3(0, 0, 0),
    emissive: vertexColor(),
    roughness: float(0.5),
    metalness: float(0),
  });
}

/**
 * Light shaped into rows of blocky glyphs, so a sign reads as lettering from
 * a distance. facade.x is the glyph height in metres (0.35 when unset;
 * below 0 for no glyphs, an even glow as bright on average, for signs too
 * far off to read), facade.w a seed.
 */
function sign(): AssetMaterial {
  const f = facadeParams();
  const size = select(f.x.greaterThan(0), f.x, float(0.35));
  const p = uv().div(vec2(size.mul(0.8), size));
  const cell = floor(p);
  const local = fract(p);
  // 3 by 4 strokes per glyph, with a gap round each glyph.
  const sub = floor(local.mul(vec2(3, 4)));
  const inGlyph = step(0.12, local.x)
    .mul(step(local.x, 0.88))
    .mul(step(0.1, local.y))
    .mul(step(local.y, 0.9));
  const stroke = step(hash3(cell.x.mul(3).add(sub.x), cell.y.mul(4).add(sub.y), f.w), 0.55);
  const present = step(hash3(cell.x, cell.y.add(31), f.w), 0.85);
  const on = inGlyph.mul(stroke).mul(present);
  // About a quarter of a sign's face is lit stroke (0.12 + 0.85 x 0.28 = 0.36); less, as bloom
  // spreads an even band more than broken strokes.
  const plain = step(f.x, -0.5);
  const glyphs = vertexColor().mul(mix(on.mul(0.85).add(0.12), float(0.3), plain));
  // facade.y above 0 picks a poster design instead (see poster()).
  const emissive = select(f.y.greaterThan(0.5), poster(f), glyphs);
  return standard({ color: vec3(0, 0, 0), emissive, roughness: float(0.3), metalness: float(0) });
}

/** 1 inside a disc of radius r round c, softened over `soft`. */
function disc(q: Node<'vec2'>, c: Node<'vec2'>, r: number, soft = 0.006): Float {
  return float(1).sub(smoothstep(float(r - soft), float(r + soft), length(q.sub(c))));
}

/**
 * Floodlit poster artwork, original and flat-coloured so it reads from a
 * distance: uv runs 0 to 1 across and up the poster. facade.y is the design
 * (1 koi, 2 eye, 3 peak, 4 wordmark), facade.z the poster's width over its height,
 * facade.w a seed; the vertex colour is its accent, as light. Each design
 * averages about a third of its accent's brightness, as faceLight assumes
 * (POSTER_LIT_SHARE in components.ts).
 */
function poster(f: Node<'vec4'>): Vec3Node {
  const accent = vertexColor();
  const aspect = max(f.z, float(0.2));
  const seed = f.w;
  // Centred, in poster heights: x from -aspect/2 to aspect/2, y from -0.5 to 0.5.
  const q = vec2(uv().x.sub(0.5).mul(aspect), uv().y.sub(0.5));
  const flip = select(hash(seed.add(7)).greaterThan(0.5), float(1), float(-1));
  const qf = vec2(q.x.mul(flip), q.y);
  const white = vec3(0.75, 0.72, 0.68).mul(accent.x.max(accent.y).max(accent.z));
  const lum = accent.x.max(accent.y).max(accent.z);

  // 1. Koi: a red and white fish curling over blue waves.
  const navy = vec3(0.02, 0.05, 0.16).mul(lum);
  const scales = fract(qf.mul(9).add(vec2(0, 0.5).mul(floor(qf.y.mul(9))))).sub(vec2(0.5, 0));
  const wave = smoothstep(0.32, 0.36, length(scales)).mul(
    float(1).sub(smoothstep(0.4, 0.44, length(scales))),
  );
  const sea = mix(navy, vec3(0.1, 0.25, 0.6).mul(lum), wave.mul(0.6));
  const head = disc(qf, vec2(0.02, 0.2), 0.24);
  const cheek = disc(qf, vec2(0.12, 0.28), 0.13);
  const body = disc(qf, vec2(-0.06, -0.08), 0.17).max(disc(qf, vec2(0.02, -0.3), 0.1));
  const tailX = qf.x.sub(0.1);
  const tail = step(abs(qf.y.add(0.36)), tailX.mul(0.9)).mul(step(tailX, 0.18));
  const spot = disc(qf, vec2(-0.1, 0.05), 0.07).add(disc(qf, vec2(0.05, -0.18), 0.05));
  const fish = head.max(body).max(tail);
  const koi = mix(
    mix(sea, accent, fish),
    white,
    cheek.max(spot.mul(fish)).max(body.mul(step(qf.x, -0.12))),
  );

  // 2. Eye: an almond eye with a cyan iris on violet, cut by an accent slash.
  const violet = mix(vec3(0.08, 0.03, 0.18), vec3(0.32, 0.12, 0.34), uv().y).mul(lum);
  const almond = disc(qf, vec2(0, -0.32), 0.48).mul(disc(qf, vec2(0, 0.32), 0.48));
  const iris = disc(qf, vec2(0, 0), 0.13);
  const pupil = disc(qf, vec2(0, 0), 0.055);
  const glint = disc(qf, vec2(0.04, 0.05), 0.02);
  const slash = step(0.18, qf.x.sub(qf.y.mul(0.7)));
  const eyeBg = mix(violet, accent, slash.mul(0.85));
  const eye = mix(
    mix(mix(mix(eyeBg, white.mul(0.85), almond), vec3(0.1, 0.8, 1).mul(lum), iris), vec3(0), pupil),
    white,
    glint,
  );

  // 3. Peak: a white mountain mark on the accent, a line of glyphs under it.
  const peakY = qf.y.sub(0.08);
  const peakShape = step(abs(qf.x).mul(1.1), float(0.22).sub(peakY)).mul(step(-0.2, peakY));
  const notch = step(abs(qf.x.sub(0.05)).mul(1.1), float(0.04).sub(peakY)).mul(step(-0.2, peakY));
  const row = step(abs(q.y.add(0.3)), 0.05).mul(step(abs(q.x), aspect.mul(0.35)));
  const letters = step(hash3(floor(q.x.mul(16).add(40)), float(3), seed), 0.6);
  const peak = mix(
    mix(accent.mul(0.75), white, peakShape.mul(float(1).sub(notch))),
    white.mul(0.8),
    row.mul(letters),
  );

  // 4. Wordmark: one row of chunky segmented letters and an underline, accent
  // on black or black on the accent, so it reads as a name, not as noise.
  const cellW = 0.36;
  const count = clamp(floor(aspect.mul(1.3)), 3, 8);
  const lx = q.x.add(count.mul(cellW / 2)).div(cellW);
  const v = q.y.sub(0.06).div(0.5).add(0.5);
  const inRow = step(0, lx).mul(step(lx, count)).mul(step(0, v)).mul(step(v, 1));
  const lu = fract(lx).sub(0.14).div(0.72);
  const across = step(0, lu).mul(step(lu, 1));
  const bar = (y: number): Float => step(abs(v.sub(y)), 0.075).mul(across);
  const post = (x: number, y0: number, y1: number): Float =>
    step(abs(lu.sub(x)), 0.13)
      .mul(step(y0, v))
      .mul(step(v, y1));
  const segments = [
    bar(0.92),
    bar(0.5),
    bar(0.08),
    post(0.13, 0.08, 0.5),
    post(0.13, 0.5, 0.92),
    post(0.87, 0.08, 0.5),
    post(0.87, 0.5, 0.92),
  ];
  const letter = floor(lx);
  let ink: Float = float(0);
  segments.forEach((segment, k) => {
    ink = ink.max(segment.mul(step(hash3(letter, float(k + 11), seed), 0.62)));
  });
  ink = ink.mul(inRow);
  const underline = step(abs(q.y.add(0.31)), 0.03).mul(step(abs(q.x), count.mul(cellW / 2)));
  const inverse = step(0.5, hash(seed.add(3)));
  const ground = mix(accent.mul(0.04), accent.mul(0.55), inverse);
  const inkColor = mix(accent, vec3(0.01, 0.01, 0.015), inverse);
  const wordmark = mix(mix(ground, inkColor, ink), white.mul(0.7), underline);

  const design = f.y;
  const art = select(
    design.lessThan(1.5),
    koi,
    select(design.lessThan(2.5), eye, select(design.lessThan(3.5), peak, wordmark)),
  );
  // A dark frame round the edge, so the poster's outline holds.
  const edge = min(
    min(uv().x, float(1).sub(uv().x)).mul(aspect),
    min(uv().y, float(1).sub(uv().y)),
  );
  return art.mul(smoothstep(0.012, 0.03, edge));
}

function standard(nodes: MaterialNodes): AssetMaterial {
  const material = new MeshStandardNodeMaterial();
  material.colorNode = nodes.color;
  material.emissiveNode = nodes.emissive;
  material.roughnessNode = nodes.roughness;
  material.metalnessNode = nodes.metalness;
  return { material, nodes };
}

function clear(): AssetMaterial {
  const made = surface(0.05, 0.1);
  made.material.transparent = true;
  made.material.opacity = 0.28;
  made.material.depthWrite = false;
  made.material.side = DoubleSide;
  return made;
}

/** Makes one of each material. Share them across every asset on screen. */
export function createMaterials(): Record<MaterialName, AssetMaterial> {
  return {
    facade: facade(),
    roof: roof(),
    paving: paving(),
    stone: surface(0.85, 0, 1, WALL_ALBEDO),
    metal: surface(0.45, 0.7),
    paint: surface(0.35, 0.25, 1),
    rubber: surface(0.9, 0),
    glass: surface(0.05, 0.5),
    clear: clear(),
    glow: glow(),
    sign: sign(),
  };
}
