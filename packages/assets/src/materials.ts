import type { Node, Object3D } from 'three/webgpu';
import {
  DoubleSide,
  Mesh,
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  Vector3,
} from 'three/webgpu';
import {
  abs,
  atan,
  attribute,
  clamp,
  float,
  floor,
  Fn,
  fract,
  fwidth,
  hash,
  If,
  length,
  max,
  min,
  mix,
  mx_noise_float,
  positionGeometry,
  positionLocal,
  modelWorldMatrix,
  normalWorld,
  positionWorld,
  cameraPosition,
  reflect,
  vec4,
  select,
  smoothstep,
  step,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import { LAND_USES } from '@neon-transit/core';
import type { AssetBuild, MaterialName } from './kit/build.ts';
import { blade } from './blade-sign.ts';
import { dressedWall, FRAME, footLight, splitPair } from './facade-dress.ts';
import { darkGlass, glazingBars, hallGlass, litRoom } from './facade-glass.ts';
import { roofCovering } from './roof-cover.ts';
import { hash3 } from './material-nodes.ts';
import { light, srgb, USE_HEX, useIndex } from './palette.ts';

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
const WINDOW_LIGHT = 1.6;
/** Warm windows' light: under the accent colours', so amber never clips to white. */
const WARM_WINDOW_LIGHT = 1.15;
const WINDOW_DIM = 0.7;
const INDUSTRY = useIndex('industry');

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
  // The streak's noise is dear: only pixels under a sill pay for it.
  const sillStreak = Fn(() => {
    const out = float(0).toVar();
    If(belowSill.greaterThan(0), () => {
      const streak = mx_noise_float(vec3(p.x.mul(6), p.y.mul(0.4), seed))
        .mul(0.5)
        .add(0.5);
      out.assign(belowSill.mul(streak));
    });
    return out;
  })();

  // Lit windows cluster: a flat or an office floor spans a few bays, so the
  // decision is mostly per group of 3 bays and partly per window.
  const { pair, style } = splitPair(w.w);
  const dressed = step(0.5, style);
  // Homes are lit window by window more than flat by flat.
  const group = mix(float(0.7), float(0.35), dressed);
  const h1 = hash3(floor(cx.div(3)), cy, seed.add(1))
    .mul(group)
    .add(hash3(cx, cy, seed).mul(float(1).sub(group)));
  const h2 = hash3(cx.add(57), cy, seed);
  const h3 = hash3(cx.add(113), cy, seed);
  const darkFloor = step(hash3(float(7), cy, seed), 0.08);
  const lit = step(h1, w.z.mul(1.15)).mul(float(1).sub(darkFloor)).mul(inWindow);
  const first = pair.sub(floor(pair.div(8)).mul(8));
  const second = floor(pair.div(8));
  const useIdx = select(h2.lessThan(0.82), first, second);
  // Curtains: some windows only lit through the lower part.
  const curtain = select(h3.lessThan(0.25), smoothstep(0.75, 0.55, fy), float(1));
  // Big panes glow less each, so a curtain wall doesn't outshine its street.
  const area = float(1.25).sub(w.x.mul(w.y)).clamp(0.4, 1);
  const level = select(h2.fract().mul(7).fract().lessThan(0.5), float(1), float(WINDOW_DIM));
  const brightness = level.mul(curtain).mul(area);
  // Warm windows stay amber: a deeper pale tone and less light, so none blow to white.
  const amber = select(h2.lessThan(0.55), vec3(...srgb(0xffb45a)), vec3(...srgb(0xffbc6e)));
  // Homes at night: mostly ambers, some warm white, a few rose curtains and TV blue.
  const hue = fract(h3.mul(13));
  const tv = vec3(...srgb(0x8fb4ff));
  const homeTone = select(
    hue.lessThan(0.1),
    tv,
    select(
      hue.lessThan(0.2),
      vec3(...srgb(0xffa078)),
      select(
        hue.lessThan(0.42),
        vec3(...srgb(0xffc890)).mul(0.9),
        select(hue.greaterThan(0.9), vec3(...srgb(0xffc27a)).mul(0.95), amber),
      ),
    ),
  );
  const warmTone = mix(amber, homeTone, dressed);
  // A TV's pane is dimmer and cool; the rest as bright as before.
  const tvPane = dressed.mul(step(hue, 0.1));
  const paneLevel = float(1).sub(tvPane.mul(0.3));
  const accent = h3.greaterThan(0.9);
  // The pane in its own terms: a room behind lit glass, a sky in dark glass, bars across both.
  const wide = w.x.mul(bay);
  const tall = w.y.mul(floorHeight);
  // Derivatives first, where every pixel of a quad runs: the glass below is worked out in branches.
  const px = max(fwidth(p.x), fwidth(p.y)).toVar();
  const pane = {
    // Max'd so a wall with no windows has no division by zero to spread NaN.
    across: fx.sub(0.5).div(halfW.mul(2).max(0.001)).add(0.5),
    up: fy.sub(float(0.55).sub(halfH)).div(halfH.mul(2).max(0.001)),
    wide,
    tall,
    px,
    roll: hash3(cx.add(401), cy, seed),
    // A dressed wall of industry is a hall (a depot's): no curtains or lamps.
    bare: dressed
      .mul(step(abs(first.sub(INDUSTRY)), 0.5))
      .mul(step(abs(second.sub(INDUSTRY)), 0.5)),
  };
  // A hall (pane.bare) has its own small panes in a steel grid, a few lit warm: worked out only
  // in a hall's windows, as vec4(light, bars).
  const hallLook = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar();
    If(pane.bare.mul(inWindow).greaterThan(0), () => {
      const hall = hallGlass(pane, amber.mul(WARM_WINDOW_LIGHT * 0.6), lit, nightAmount());
      out.assign(vec4(hall.emissive, hall.bars));
    });
    return out;
  })();
  // From a few centimetres a pixel the bars are gone: only a dressed wall's near panes draw them
  // (a hall's settle to their average instead, so they never shimmer).
  const bars = Fn(() => {
    const out = float(0).toVar();
    If(
      dressed
        .mul(inWindow)
        .greaterThan(0)
        .and(px.lessThan(0.07).or(pane.bare.greaterThan(0))),
      () => {
        If(pane.bare.greaterThan(0), () => {
          out.assign(hallLook.w);
        }).Else(() => {
          out.assign(glazingBars(pane));
        });
        out.assign(out.mul(dressed).mul(inWindow));
      },
    );
    return out;
  })();
  // Near enough to read, a lamp stands in some lit panes.
  const seen = smoothstep(0.05, 0.025, fwidth(p.y)).mul(dressed).toVar();
  const light = select(
    accent,
    useColor(useIdx).mul(WINDOW_LIGHT),
    warmTone.mul(WARM_WINDOW_LIGHT),
  ).mul(brightness.mul(paneLevel));
  // A pane is lit or dark (lit is 0 or 1): only its own look is worked out, and none on a wall.
  const glassLight = Fn(() => {
    const out = vec3(0, 0, 0).toVar();
    If(pane.bare.mul(inWindow).greaterThan(0), () => {
      out.assign(hallLook.xyz);
    })
      .ElseIf(lit.greaterThan(0), () => {
        out.assign(litRoom(pane, light, seen).mul(lit));
      })
      .ElseIf(inWindow.greaterThan(0), () => {
        out.assign(darkGlass(pane, nightAmount()).mul(inWindow));
      });
    return out;
  })();
  const emissive = glassLight.mul(float(1).sub(bars)).add(footLight(p, style, ground, seed));

  const base = vertexColor().mul(WALL_ALBEDO);
  const groundDarken = mix(float(0.55), float(1), smoothstep(0, 3, p.y));
  const wall = dressedWall(base, p, style, floorHeight, ground)
    .mul(stains(0.15))
    .mul(groundDarken)
    .mul(float(1).sub(sillStreak.mul(0.35)));
  const glass = vec3(0.012, 0.014, 0.02);
  // The reveal is darkest where it meets the glass.
  const inner = max(dx.sub(halfW).mul(bay), dy.sub(halfH).mul(floorHeight));
  const shaded = mix(float(0.55), float(1), smoothstep(0, 0.1, inner));
  // A dressed wall's windows have a painted frame and a stone sill under them.
  const sillTop = float(0.55).sub(halfH);
  const sill = step(sillTop.sub(float(0.12).div(floorHeight)), fy)
    .mul(step(fy, sillTop))
    .mul(step(dx, halfW.add(float(0.1).div(bay))))
    .mul(hasWindows);
  // A painted frame's stains only show on a dressed wall's frames.
  const frameStains = Fn(() => {
    const out = float(1).toVar();
    If(inFrame.mul(dressed).greaterThan(0), () => {
      out.assign(stains(0.5));
    });
    return out;
  })();
  const frame = mix(wall.mul(0.45), FRAME.mul(frameStains), dressed).mul(shaded);
  const trimmed = mix(mix(wall, FRAME.mul(0.85), sill.mul(dressed)), frame, inFrame);
  const color = mix(mix(trimmed, glass, inWindow), FRAME.mul(0.9), bars);
  const wet = smoothstep(0.6, 0, p.y);
  const roughness = mix(mix(float(0.85), float(0.35), wet), float(0.2), inWindow);
  const metalness = inWindow.mul(0.4);
  return standard({ color, emissive, roughness, metalness });
}

/** Wet roofs and paving: puddles of low roughness. */
function roof(): AssetMaterial {
  const p = uv();
  const w = windowParams();
  // A pitched roof's covering rides in windows.x (see roof-cover.ts); flat roofs have none.
  const cover = roofCovering(vertexColor().mul(ROOF_ALBEDO), p, floor(w.x.add(0.5)), w.y, w.z);
  const puddle = smoothstep(0.25, 0.5, mx_noise_float(vec3(p.x.mul(0.12), p.y.mul(0.12), 1.7))).mul(
    float(1).sub(cover.covered),
  );
  const color = mix(
    vertexColor().mul(ROOF_ALBEDO).mul(stains(0.3)),
    cover.color,
    cover.covered,
  ).mul(mix(float(1), float(0.6), puddle));
  // The night fill is blue and a roof faces the sky: warm the albedo to cancel it, so grey stays grey.
  const warm = mix(vec3(1, 1, 1), vec3(1, 0.72, 0.4), nightAmount());
  return standard({
    color: color.mul(warm),
    emissive: vec3(0, 0, 0),
    roughness: mix(mix(float(0.8), float(0.4), puddle), cover.roughness, cover.covered),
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
    // Puddles stay rough enough not to mirror the sky as a white smear from above.
    roughness: mix(float(0.8), float(0.55), puddle.max(float(1).sub(edge).mul(0.5))),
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
  // facade.y above 0 picks a poster design instead (see poster()); below 0, a blade sign's.
  const bladed = vertexColor().mul(select(plain.greaterThan(0.5), float(0.3), blade(f)));
  const emissive = select(
    f.y.greaterThan(0.5),
    poster(f),
    select(f.y.lessThan(-0.5), bladed, glyphs),
  );
  return standard({ color: vec3(0, 0, 0), emissive, roughness: float(0.3), metalness: float(0) });
}

/** Smoked cabin glass by day: dark blue-grey, a faint cool glow off the cabin behind it. */
const CABIN_GLASS = srgb(0x1c2430);
const CABIN_DAY_GLOW = light(0x4a6a90, 0.3);

/**
 * A vehicle's windows onto its cabin: dark, glossy smoked glass with a faint cool glow by
 * day; at night (fading through dusk with nightAmount) the vertex colour as HDR glow, the
 * cabin lit warm behind it.
 */
function cabin(): AssetMaterial {
  const night = nightAmount();
  return standard({
    color: mix(vec3(...CABIN_GLASS), vec3(0, 0, 0), night),
    emissive: mix(vec3(...CABIN_DAY_GLOW), vertexColor(), night),
    roughness: float(0.15),
    metalness: float(0),
  });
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

/**
 * What a car's glossy surfaces mirror, by world direction (y up): a dark
 * street below, a skyline of block silhouettes at the horizon, a sky bright
 * at the horizon and deep overhead, and a ceiling of soft light strips that
 * roll across the hood and roof as the camera turns. Fixed, so it reads the
 * same on every stage; cheap arithmetic, no texture.
 */
/**
 * How bright streetReflection is: 1 by day; the viewer lowers it at night,
 * when a car mirrors a dark sky rather than a bright one.
 */
export const carReflectionLevel = uniform(1);

/** 0 by day, 1 at night (carReflectionLevel 0.3). */
function nightAmount(): Float {
  return float(1).sub(carReflectionLevel).div(0.7).clamp(0, 1);
}

/**
 * `soft` (glass) blends the skyline's blocks into one another, blurs its top and dims the pale
 * horizon, so on a pane it reads as a soft dark band, not a jagged pale sliver.
 */
function streetReflection(d: Vec3Node, soft = false): Vec3Node {
  const up = d.y;
  const around = atan(d.z, d.x).mul(9.5);
  const block = floor(around);
  const blockHeight = (at: Float) => hash(at.add(17)).mul(0.2).add(0.04);
  const height = soft
    ? mix(blockHeight(block), blockHeight(block.add(1)), smoothstep(0, 1, fract(around)))
    : blockHeight(block);
  const building = soft ? smoothstep(height.add(0.06), height.sub(0.06), up) : step(up, height);
  const horizon = soft ? vec3(0.2, 0.22, 0.27) : vec3(0.55, 0.6, 0.68);
  const sky = mix(horizon, vec3(0.07, 0.1, 0.17), smoothstep(0.05, 0.6, up));
  const street = mix(vec3(0.01, 0.01, 0.013), vec3(0.05, 0.05, 0.06), smoothstep(-0.4, 0, up));
  const above = mix(sky, vec3(0.03, 0.032, 0.045), building);
  // Light strips crossing the car, soft-edged, high overhead.
  const strips = smoothstep(0.32, 0.12, abs(fract(d.x.mul(1.6)).sub(0.5))).mul(
    smoothstep(0.5, 0.75, up),
  );
  return select(up.lessThan(0), street, above)
    .add(vec3(1.5, 1.45, 1.4).mul(strips))
    .mul(carReflectionLevel);
}

const BODY_CENTRE = 'carBodyCentre';
const BODY_HALF = 'carBodyHalf';
/** The Kroner Ultra's body, where the car finishes were tuned; for meshes setCarBody hasn't seen. */
const KRONER_CENTRE = new Vector3(0, 0, 0.65);
const KRONER_HALF = new Vector3(2.5, 1, 0.7);

function bodyOf(key: string, fallback: Vector3) {
  return uniform(fallback.clone()).onObjectUpdate(({ object }) => {
    const value: unknown = object?.userData[key];
    return value instanceof Vector3 ? value : fallback;
  });
}

/** Per mesh, so one set of car finishes serves a saloon and a lorry on the same screen. */
const bodyCentre = bodyOf(BODY_CENTRE, KRONER_CENTRE);
const bodyHalf = bodyOf(BODY_HALF, KRONER_HALF);

/** A body so large the car finishes don't bend at all: a flat mirror, for buildings' chrome and glass. */
const FLAT_HALF = new Vector3(1e6, 1e6, 1e6);

/** Makes the car finishes a flat mirror on `object` (a building tile, not a car body). */
export function setFlatBody(object: Object3D): void {
  object.userData[BODY_HALF] = FLAT_HALF;
}

/**
 * Sets the body the car finishes bend their reflections about (see
 * carReflection) on every mesh of `asset`, from the bounds of `build`.
 * The body is an ellipsoid on the asset's origin in plan, a little below
 * half height, slightly longer and wider than the bounds and flatter than
 * them: the proportions tuned on the Kroner Ultra, whose bounds of 4.968 by
 * 1.962 by 1.485 m give half-sizes (2.5, 1, 0.7) about z 0.65.
 */
export function setCarBody(asset: Object3D, build: AssetBuild): void {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const mesh of build.parts.values()) {
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = p[i + k] ?? 0;
        min[k] = Math.min(min[k] ?? v, v);
        max[k] = Math.max(max[k] ?? v, v);
      }
    }
  }
  const [x0 = 0, y0 = 0, z0 = 0] = min;
  const [x1 = 0, y1 = 0, z1 = 0] = max;
  const height = z1 - z0;
  const centre = new Vector3(0, 0, z0 + (height * 0.65) / 1.485);
  const half = new Vector3(
    ((x1 - x0) * 2.5) / 4.968,
    ((y1 - y0) * 1) / 1.962,
    (height * 0.7) / 1.485,
  );
  asset.traverse((object) => {
    if (object instanceof Mesh) {
      object.userData[BODY_CENTRE] = centre;
      object.userData[BODY_HALF] = half;
    }
  });
}

/**
 * The car's facets are flat, so a true mirror shows one colour per face.
 * This bends each normal toward the body's outward direction, as if every
 * panel were gently crowned, so highlights roll across a face as the camera
 * turns. `crown` is how far: about 0.4 for paint, less for glass. The body
 * is the mesh's own, set by setCarBody.
 */
function carReflection(
  crown: number,
  f0: number,
  instanced = false,
): { reflected: Vec3Node; fresnel: Float } {
  // Instanced, positionLocal is already moved by the instance matrix; the bend then ignores the
  // car's own heading (shortcut: right cost, slightly wrong highlights, for measuring).
  const out = (instanced ? positionGeometry : positionLocal).sub(bodyCentre).div(bodyHalf);
  const bend = modelWorldMatrix.mul(vec4(out, 0)).xyz;
  const n = normalWorld.add(bend.mul(crown)).normalize();
  const toEye = cameraPosition.sub(positionWorld).normalize();
  const facing = n.dot(toEye).clamp(0, 1);
  return {
    reflected: reflect(toEye.negate(), n),
    fresnel: float(1)
      .sub(facing)
      .pow(5)
      .mul(1 - f0)
      .add(f0),
  };
}

/**
 * Car finishes for one hero vehicle: clearcoat paint, blue-black glazing and
 * chrome, each mirroring streetReflection through emission weighted by
 * Fresnel, so the reflection never washes into the diffuse colour.
 */
/**
 * A car paint's night look without the car finish (no coat, no reflection): the albedo, pulled
 * off the stage's violet sky, and the street light bounced onto the sides. Exactly the paint and
 * no glow by day (`carReflectionLevel` 1); for cars that can't afford carPaint, as the city's.
 */
export function nightPaint(paint: Vec3Node): { color: Vec3Node; emissive: Vec3Node } {
  const { albedo, glow } = paintAtNight(paint);
  return { color: albedo, emissive: glow };
}

function paintAtNight(paint: Vec3Node) {
  // 0 by day, 1 at night. At night the stage's blue sky and rim light reach the paint through
  // every term at once (diffuse, base and coat lobes, the reflection) and add up to a violet
  // wash; each is pulled toward burgundy, and the reflection kept to the grazing upper edges.
  const night = nightAmount();
  // Other paints: at night the blue sky turns pale paint violet, so the less saturated a paint,
  // the more it drinks blue; saturated paints keep their hue.
  // 1 on burgundy (dark, strongly red, as the Kroner's), whose tints the car paint was tuned
  // on; 0 keeps every other paint true. Exact, so a paint is one or the other.
  const burgundy = step(paint.g.mul(4), paint.r)
    .mul(step(paint.b.mul(2), paint.r))
    .mul(step(paint.r, 0.5));
  const top = max(max(paint.r, paint.g), paint.b);
  const spread = top.sub(min(min(paint.r, paint.g), paint.b)).div(max(top, 0.001));
  const pale = float(1)
    .sub(smoothstep(0.45, 0.8, spread))
    .mul(night);
  // Panels facing the sky drink blue on every paint (teal roofs turn saturated blue otherwise);
  // pale paints also lose red on the sides, which the orange street light warms.
  const skyward = normalWorld.y.clamp(0, 1);
  // Dark paints (not burgundy) go black under the night lights; lifted by their own colour and
  // given a cool sky sheen, so blue, green and black still tell apart.
  const dark = float(1)
    .sub(smoothstep(0.04, 0.2, top))
    .mul(night)
    .mul(float(1).sub(burgundy));
  const albedo = paint.mul(
    mix(
      mix(
        mix(vec3(1, 1, 1), vec3(1, 0.88, 0.55), skyward.mul(night)),
        mix(vec3(0.8, 0.9, 1), vec3(1, 0.88, 0.55), skyward),
        pale,
      ),
      mix(vec3(0.95, 0.62, 0.42), vec3(1, 0.35, 0.15), night),
      burgundy,
    ),
  );
  // Warm on burgundy and saturated paint, neutral on pale paint, which turns peach otherwise.
  const bounce = mix(
    mix(vec3(1, 0.75, 0.6), vec3(0.75, 0.85, 1), pale),
    vec3(1, 0.75, 0.6),
    burgundy,
  );
  // At night, warm street light bounced onto the sides, so the body reads mid-dark red.
  const glow = albedo
    .mul(bounce)
    .mul(float(1).sub(normalWorld.y.abs()).mul(0.7).add(0.3))
    .mul(night.mul(0.2).add(dark.mul(1.1)));
  return { night, burgundy, skyward, dark, albedo, glow };
}

/** The car finish's paint; `paint` and `instanced` for the city's per-car colours. */
export function carPaint(paint: Vec3Node = vertexColor(), instanced = false): AssetMaterial {
  const { reflected, fresnel } = carReflection(0.45, 0.04, instanced);
  const { night, burgundy, skyward, dark, albedo, glow } = paintAtNight(paint);
  const env = streetReflection(reflected);
  const material = new MeshPhysicalNodeMaterial();
  const nodes: MaterialNodes = {
    // Burgundy pigment drinks blue.
    color: albedo,
    emissive: env
      .mul(fresnel)
      .mul(mix(float(1), fresnel.mul(4).clamp(0, 1), night))
      .mul(0.85)
      .add(glow)
      .add(env.mul(dark.mul(0.08))),
    roughness: float(0.36),
    metalness: float(0),
  };
  material.colorNode = nodes.color;
  material.emissiveNode = nodes.emissive;
  material.roughnessNode = nodes.roughness;
  material.metalnessNode = nodes.metalness;
  // Red flake under the coat: the broad base lobe is tinted, only the coat's is neutral.
  material.specularColorNode = mix(
    vec3(1, 1, 1),
    mix(vec3(1, 0.3, 0.25), vec3(0.6, 0.08, 0.04), night),
    burgundy,
  );
  // The grazing edge of the base lobe stays white whatever its colour; dimmed at night.
  // Other paints: the blue sky and rim light glint off large skyward curves at night;
  // kept to a soft sheen there.
  const sheen = float(1).sub(skyward.mul(night).mul(float(1).sub(burgundy)).mul(0.8));
  material.specularIntensityNode = mix(float(1), float(0.25), night).mul(sheen);
  material.clearcoatNode = mix(float(0.75), float(0.08), night).mul(sheen);
  material.clearcoatRoughnessNode = mix(float(0.1), float(0.04), night);
  return { material, nodes };
}

function glassReflection(instanced: boolean): Vec3Node {
  const { reflected, fresnel } = carReflection(0.2, 0.1, instanced);
  return streetReflection(reflected, true)
    .mul(fresnel)
    .mul(vec3(1.1, 1.3, 1.65));
}

function carGlass(instanced: boolean): AssetMaterial {
  return standard({
    color: vec3(0.004, 0.006, 0.012),
    emissive: glassReflection(instanced),
    roughness: float(0.3),
    metalness: float(0),
  });
}

function chrome(instanced: boolean): AssetMaterial {
  return standard({
    color: vertexColor().mul(0.6),
    // Brighter at night than the dimmed reflection alone, so trim and wheels still catch light.
    emissive: streetReflection(carReflection(0.3, 1, instanced).reflected)
      .mul(vertexColor())
      .mul(mix(float(1.3), float(3.2), nightAmount())),
    roughness: float(0.12),
    metalness: float(1),
  });
}

/** Matte, clean black: no stains or grime. */
function tyre(): AssetMaterial {
  return standard({
    color: vertexColor().mul(0.7),
    emissive: vec3(0, 0, 0),
    roughness: float(0.95),
    metalness: float(0),
  });
}

/**
 * Makes one of each material. Share them across every asset on screen.
 * `automotive` swaps paint, metal, glass and rubber for the car finishes.
 */
export function createMaterials(options?: {
  automotive?: boolean;
  /** For instanced cars (the city's): see carReflection. */
  instanced?: boolean;
}): Record<MaterialName, AssetMaterial> {
  const car = options?.automotive === true;
  const instanced = options?.instanced === true;
  return {
    facade: facade(),
    roof: roof(),
    paving: paving(),
    stone: surface(0.85, 0, 1, WALL_ALBEDO),
    metal: car ? chrome(instanced) : surface(0.45, 0.7),
    paint: car ? carPaint() : surface(0.35, 0.25, 1),
    rubber: car ? tyre() : surface(0.9, 0),
    glass: car ? carGlass(instanced) : surface(0.05, 0.5),
    clear: clear(),
    glow: glow(),
    sign: sign(),
    cabin: cabin(),
  };
}
