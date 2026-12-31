import type { Node } from 'three/webgpu';
import { DataTexture, FloatType, NearestFilter, RGBAFormat, Vector4 } from 'three/webgpu';
import {
  clamp,
  cross,
  dot,
  float,
  Fn,
  fwidth,
  If,
  int,
  ivec2,
  length,
  Loop,
  max,
  min,
  mix,
  mx_noise_float,
  mx_noise_vec3,
  normalize,
  normalWorld,
  positionWorld,
  pow,
  reflect,
  select,
  smoothstep,
  textureLoad,
  uniform,
  uniformArray,
  vec2,
  vec3,
  cameraPosition,
  interleavedGradientNoise,
  screenCoordinate,
} from 'three/tsl';
import { anyLampOn, lampOn } from './lamp-switch.ts';

/**
 * Wet roads reflecting what's lit beside them: shop signs, street lamps and
 * nearby cars' head and tail lights, as streaks that slide over the road as
 * the camera moves while the light pools (the light map) stay put.
 *
 * No extra render: each wet road fragment reflects the eye ray about a
 * normal and evaluates a stretched glossy lobe (anisotropic GGX,
 * widened along the view) towards the nearest point of each source's
 * rectangle. Static sources are binned by world cell, the strongest
 * CELL_SLOTS per cell; moving ones come in a small uniform list picked
 * nearest the camera each frame. Reflections see through walls, so reach is
 * short and sources only shine out of their front.
 */

type Float = Node<'float'>;
type Vec3Node = Node<'vec3'>;

/** A light the wet road reflects, city space (z up), metres. */
export interface ReflectSource {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Outward unit normal: the side it shines from. */
  readonly normal: readonly [number, number, number];
  /** Half the rectangle's size across (horizontal) and up its face. */
  readonly halfWidth: number;
  readonly halfHeight: number;
  /** Linear RGB times strength (candela-ish, as LightSpec's colour × intensity). */
  readonly color: readonly [number, number, number];
  /** Metres from the source past which its reflection is gone. */
  readonly reach: number;
}

/** World cell for the static shortlist, metres. */
export const CELL_SIZE = 16;
/** A face counts as sideways, and so shines only in front of it, when this much of its normal is horizontal. */
const SIDEWAYS = 0.5;
/** Metres behind a face's plane that a cell still counts as in front (its tilt, and the lobe's width). */
const FRONT_SLACK = 1.5;
/** Slices of the compass the shortlist spreads over, and how many of its slots each is sure of. */
const SECTORS = 8;
const PER_SECTOR = 2;
/** How far, metres, the cell a pixel reads its shortlist from may lie off its own place. */
const CELL_BLEND = 10;
/** Static sources per cell. */
export const CELL_SLOTS = 16;
/** Sources texture width. */
const SOURCE_ROW = 1024;
/** Cars whose lights the road reflects, nearest where the camera looks; each has a head and a tail source. */
export const MOVING_CARS = 32;

/** The water film: Fresnel at normal incidence, and an artistic gain over physics. */
const F0 = 0.02;
const GAIN = 6.5;
/** Linear light where highlights start to roll off. */
const ROLL_OFF = 3;
/**
 * A source whose lobe, as seen from its middle, is this far down in widths squared (so about
 * 1 / LOBE_CUT² of its peak) is skipped.
 */
const LOBE_CUT = 10;
/** The glossy lobe's least width across the view. */
const ACROSS_MIN = 0.07;
/** How much longer the glossy lobe runs along the view than across it. */
const STRETCH = 2.5;
/**
 * Metres a pixel covers past which reflections fade out and stop being
 * computed at all (district and overview heights).
 */
const FAR_FROM = 0.5;
const FAR_TO = 1.1;
/**
 * Streaks: rays per radian about the camera (broad, and fine up close), breaks per metre along
 * them, what a gap still reflects, and their mean.
 */
const STREAK_ACROSS = 45;
const STREAK_FINE = 140;
const STREAK_ALONG = 0.11;
const STREAK_GAP = 0.08;
const STREAK_MEAN = 0.5;
/** How much a drier patch of the film still reflects. */
const PATCH_LOW = 0.2;

/** Luminance of a linear colour. */
function luminance(c: readonly [number, number, number]): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** 1 within half the reach of a source, on the ground, smoothly to 0 at its reach: as the shader fades. */
export function reachFade(d: number, reach: number): number {
  const u = Math.min(1, Math.max(0, (reach - d) / (reach * 0.5)));
  return u * u * (3 - 2 * u);
}

export interface SourceCells {
  /** Cells per side over the city. */
  readonly side: number;
  /** Per cell, CELL_SLOTS source indices plus one (0 empty), row by row from the south. */
  readonly slots: Float32Array;
}

/**
 * Whether a source that shines sideways (a sign or a window, not a lamp head) can reach any of
 * cell (i, j): a face sends nothing to what lies behind it, so a cell wholly behind its plane
 * keeps its shortlist for the sources that do show there.
 */
export function shinesOnto(s: ReflectSource, i: number, j: number): boolean {
  const [nx, ny] = s.normal;
  if (Math.hypot(nx, ny) < SIDEWAYS) {
    return true;
  }
  for (const cx of [i * CELL_SIZE, (i + 1) * CELL_SIZE]) {
    for (const cy of [j * CELL_SIZE, (j + 1) * CELL_SIZE]) {
      if ((cx - s.x) * nx + (cy - s.y) * ny > -FRONT_SLACK) {
        return true;
      }
    }
  }
  return false;
}

interface Ranked {
  readonly index: number;
  readonly score: number;
  /** Which of SECTORS slices of the compass the source lies in, seen from the cell's middle. */
  readonly sector: number;
}

/**
 * The CELL_SLOTS to keep of a cell's candidates, best first. Every compass sector keeps its best
 * PER_SECTOR before any sector keeps more: a reflection comes from whatever lies the way the eye
 * is looking, so a dense block on one side must not crowd out the shopfronts on the other, which
 * would leave the road there black up to the cell's edge.
 */
function shortlist(list: readonly Ranked[]): Ranked[] {
  if (list.length <= CELL_SLOTS) {
    return [...list];
  }
  const taken = new Array<number>(SECTORS).fill(0);
  const kept: Ranked[] = [];
  const rest: Ranked[] = [];
  for (const entry of list) {
    if ((taken[entry.sector] ?? 0) < PER_SECTOR) {
      taken[entry.sector] = (taken[entry.sector] ?? 0) + 1;
      kept.push(entry);
    } else {
      rest.push(entry);
    }
  }
  kept.push(...rest.slice(0, CELL_SLOTS - kept.length));
  return kept.slice(0, CELL_SLOTS).sort((a, b) => b.score - a.score || a.index - b.index);
}

/**
 * For each CELL_SIZE cell over a city `size` metres across, the CELL_SLOTS
 * sources that would reflect brightest somewhere in it: each source within
 * reach of the cell, ranked by strength at the cell's nearest point; ties go
 * to the lower index, so the list doesn't change between runs.
 */
export function binSources(sources: readonly ReflectSource[], size: number): SourceCells {
  const side = Math.max(1, Math.ceil(size / CELL_SIZE));
  const ranked: Ranked[][] = Array.from({ length: side * side }, () => []);
  sources.forEach((s, index) => {
    const strength = luminance(s.color);
    if (strength <= 0) {
      return;
    }
    const i0 = Math.max(0, Math.floor((s.x - s.reach) / CELL_SIZE));
    const i1 = Math.min(side - 1, Math.floor((s.x + s.reach) / CELL_SIZE));
    const j0 = Math.max(0, Math.floor((s.y - s.reach) / CELL_SIZE));
    const j1 = Math.min(side - 1, Math.floor((s.y + s.reach) / CELL_SIZE));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        // Nearest point of the cell to the source, on the ground.
        const nx = Math.min(Math.max(s.x, i * CELL_SIZE), (i + 1) * CELL_SIZE);
        const ny = Math.min(Math.max(s.y, j * CELL_SIZE), (j + 1) * CELL_SIZE);
        const d = Math.hypot(s.x - nx, s.y - ny);
        if (d >= s.reach || !shinesOnto(s, i, j)) {
          continue;
        }
        // Brightness falls with distance, but a high sign's reflection lands far out: rank by reach.
        const drop = Math.max(d * d + (s.reach * s.reach) / 16, 1);
        const around = Math.atan2(s.y - (j + 0.5) * CELL_SIZE, s.x - (i + 0.5) * CELL_SIZE);
        ranked[j * side + i]?.push({
          index,
          score: (strength * reachFade(d, s.reach)) / drop,
          sector: Math.floor(((around / (2 * Math.PI) + 1) % 1) * SECTORS),
        });
      }
    }
  });
  const slots = new Float32Array(side * side * CELL_SLOTS);
  ranked.forEach((list, cell) => {
    list.sort((a, b) => b.score - a.score || a.index - b.index);
    const kept = shortlist(list);
    for (let k = 0; k < kept.length; k++) {
      slots[cell * CELL_SLOTS + k] = (kept[k]?.index ?? -1) + 1;
    }
  });
  return { side, slots };
}

/** Three space (y up, north -z) of a city-space vector. */
function three(x: number, y: number, z: number): [number, number, number] {
  return [x, z, -y];
}

function floatTexture(data: Float32Array, width: number, height: number): DataTexture {
  const t = new DataTexture(data, width, height, RGBAFormat, FloatType);
  t.magFilter = NearestFilter;
  t.minFilter = NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** Car lights as reflected: per car, where and which way, from the agent layer each frame. */
export class MovingHighlights {
  /** Per car, two vec4s: (x, y, z three space, cos heading) and (sin heading, brake, weight, length). */
  readonly cars = uniformArray(
    Array.from({ length: MOVING_CARS * 2 }, () => new Vector4()),
    'vec4',
  );
  readonly count = uniform(0, 'int');
  /** 0 turns moving highlights off. */
  readonly on = uniform(1);
  private picked: {
    d: number;
    x: number;
    y: number;
    z: number;
    h: number;
    brake: number;
    length: number;
  }[] = [];
  private eye: readonly [number, number, number] = [0, 0, 0];
  private gathering = false;

  /**
   * Where the camera looks on the ground, city space, set by CarLights each render: cars are
   * picked nearest it, so the list holds what's on screen rather than what's under the camera.
   */
  focus: readonly [number, number, number] | undefined;

  /** Starts a frame's list; `eye` city space, used when there's no focus yet. */
  begin(eye: readonly [number, number, number]): void {
    this.eye = this.focus ?? eye;
    this.picked = [];
    this.gathering = this.on.value > 0;
  }

  /** A moving car, city space, heading in radians from east; keeps it if among the nearest. */
  offer(x: number, y: number, z: number, heading: number, brake: boolean, length = 4.4): void {
    if (!this.gathering) {
      return;
    }
    const d = Math.hypot(x - this.eye[0], y - this.eye[1], z - this.eye[2]);
    const list = this.picked;
    if (list.length > MOVING_CARS && d >= (list.at(-1)?.d ?? Infinity)) {
      return;
    }
    let at = list.length;
    while (at > 0 && (list[at - 1]?.d ?? 0) > d) {
      at--;
    }
    list.splice(at, 0, { d, x, y, z, h: heading, brake: brake ? 1 : 0, length });
    // One past the list, to fade the furthest out before it's swapped.
    if (list.length > MOVING_CARS + 1) {
      list.pop();
    }
  }

  /** Writes the list to the shader. */
  end(): void {
    const list = this.picked;
    const n = Math.min(MOVING_CARS, list.length);
    const cut = list.length > MOVING_CARS ? (list[MOVING_CARS]?.d ?? Infinity) : Infinity;
    const values = this.cars.array as Vector4[];
    for (let k = 0; k < n; k++) {
      const c = list[k];
      if (c === undefined) {
        continue;
      }
      const [x, y, z] = three(c.x, c.y, c.z);
      // The furthest picked fade to nothing as they near the next one out.
      const weight = Number.isFinite(cut)
        ? Math.min(1, Math.max(0, (cut - c.d) / (0.15 * cut)))
        : 1;
      values[k * 2]?.set(x, y, z, Math.cos(c.h));
      values[k * 2 + 1]?.set(Math.sin(c.h), c.brake, weight, c.length);
    }
    this.count.value = this.on.value > 0 ? n : 0;
  }
}

/** The controls and lookups a wet road material reads. */
export class WetRoads {
  /** 0 dry, 1 soaked. */
  readonly wetness = uniform(1);
  /** 0 turns the reflected highlights off (static and moving), leaving puddles and pools. */
  readonly reflect = uniform(1);
  /** 0 by day: lamps and signs are off. */
  readonly night = uniform(1);
  readonly moving: MovingHighlights;
  private readonly side = uniform(1);
  private readonly citySize = uniform(1);
  private readonly cellTexture = floatTexture(new Float32Array(4), 1, 1);
  private readonly sourceA = floatTexture(new Float32Array(4), 1, 1);
  private readonly sourceB = floatTexture(new Float32Array(4), 1, 1);
  private readonly sourceC = floatTexture(new Float32Array(4), 1, 1);
  /** Static sources set, for stats. */
  sources = 0;

  constructor(moving = new MovingHighlights()) {
    this.moving = moving;
  }

  /** Sets the static sources for a city `size` metres across. */
  setSources(sources: readonly ReflectSource[], size: number): void {
    const { side, slots } = binSources(sources, size);
    this.side.value = side;
    this.citySize.value = size;
    this.sources = sources.length;
    const rows = Math.max(1, Math.ceil(sources.length / SOURCE_ROW));
    const width = Math.min(SOURCE_ROW, Math.max(1, sources.length));
    const a = new Float32Array(width * rows * 4);
    const b = new Float32Array(width * rows * 4);
    const c = new Float32Array(width * rows * 4);
    sources.forEach((s, k) => {
      const [x, y, z] = three(s.x, s.y, s.z);
      const [nx, ny, nz] = three(...s.normal);
      a.set([x, y, z, s.reach], k * 4);
      b.set([nx, ny, nz, s.halfWidth], k * 4);
      c.set([s.color[0], s.color[1], s.color[2], s.halfHeight], k * 4);
    });
    replace(this.cellTexture, slots, side * (CELL_SLOTS / 4), side);
    replace(this.sourceA, a, width, rows);
    replace(this.sourceB, b, width, rows);
    replace(this.sourceC, c, width, rows);
  }

  /**
   * Rewrites the colour of static sources `first` to `first + rgb.length / 3 - 1` in place, from
   * `rgb` (linear RGB times strength, three floats per source, as `ReflectSource.color`), for
   * lights that change colour while the city stands, such as traffic signals. Everything else a
   * source's texel holds (its half height) and every other source stay as they were, and the
   * sources are not binned again, so a source keeps its place in its cells' shortlists: ranking
   * by its first colour is not redone. Marks the texture for upload once.
   *
   * Throws a RangeError when `rgb` isn't whole triples or the range isn't within the static
   * sources last set (nothing is written then).
   */
  recolor(first: number, rgb: Float32Array): void {
    const count = rgb.length / 3;
    if (
      !Number.isInteger(count) ||
      !Number.isInteger(first) ||
      first < 0 ||
      first + count > this.sources
    ) {
      throw new RangeError(
        `recolor(${String(first)}, ${String(rgb.length)} floats) is outside the ${String(this.sources)} static sources`,
      );
    }
    const data = this.sourceC.image.data as Float32Array;
    for (let k = 0; k < count; k++) {
      data.set(rgb.subarray(k * 3, k * 3 + 3), (first + k) * 4);
    }
    this.sourceC.needsUpdate = true;
  }

  /**
   * The wet surface at this fragment: puddles (1 standing water), the
   * normal (three space) and the pixel's footprint in metres.
   */
  surface(): { puddles: Float; cover: Float; normal: Vec3Node; footprint: Float } {
    const w = this.wetness;
    const p = positionWorld;
    const noise = mx_noise_vec3(vec3(p.x.mul(0.09), p.z.mul(0.09), 2.2));
    // At full wetness the same puddles as before; drier, only their deepest middles.
    const lo = float(0.15).add(float(1).sub(w).mul(0.6));
    const puddles = smoothstep(lo, lo.add(0.4), noise.x).mul(smoothstep(0, 0.1, w));
    const footprint = length(fwidth(p));
    // No ripple normals: any tilt fine enough to matter draws every highlight as contour
    // lines (woodgrain). The streaks in highlights() break reflections up instead.
    const up = normalize(normalWorld);
    const normal = select(up.y.lessThan(0), up.negate(), up);
    // The film isn't even: drier patches break a streak into pieces.
    const cover = max(mix(float(PATCH_LOW), float(1), smoothstep(-0.25, 0.25, noise.y)), puddles);
    return { puddles, cover, normal, footprint };
  }

  /**
   * Light reflected towards the eye at this fragment, linear HDR, for a
   * surface of `roughness` with `normal` and `wet` water on it (0 to 1).
   * `off` above 0 (the detail tint) skips it.
   */
  highlights(
    normal: Vec3Node,
    roughness: Float,
    wet: Float,
    footprint: Float,
    off: Float,
  ): Vec3Node {
    const cellTexture = this.cellTexture;
    const sourceA = this.sourceA;
    const sourceB = this.sourceB;
    const sourceC = this.sourceC;
    const side = this.side;
    const moving = this.moving;
    const reflectOn = this.reflect;
    const night = this.night;
    const fn = Fn(() => {
      const total = vec3(0, 0, 0).toVar();
      const near = float(1).sub(smoothstep(FAR_FROM, FAR_TO, footprint));
      // Street lamps switch by neighbourhood (lamp-switch.ts); signs and cars fade with the night.
      const day = float(1).sub(night);
      const weight = near
        .mul(wet)
        .mul(reflectOn)
        .mul(max(night, anyLampOn(day)))
        .mul(float(1).sub(off));
      If(weight.greaterThan(0.002), () => {
        const X = positionWorld;
        const V = normalize(cameraPosition.sub(X));
        const N = normal;
        const R = reflect(V.negate(), N);
        // Along the view on the surface, and across it.
        const along = V.sub(N.mul(dot(V, N)));
        const T = normalize(along.add(vec3(1e-4, 0, 0)));
        const B = cross(N, T);
        const alpha = max(roughness.mul(roughness), 0.002);
        // Not so tight across that the mesh's faceting shows.
        const ab = max(alpha, ACROSS_MIN);
        // Past what a pixel can hold the streaks fade to their mean, so they never shimmer.
        // Rain-pocked water breaks every reflection into streaks running towards the eye, dark
        // asphalt between them. Drawn as rays out from the ground under the camera: such a ray
        // always looks vertical on screen, so a reflection reads as streaks hanging under its
        // light, never as a fan, and the rays keep about the same width on screen near and far.
        const fromEye = X.xz.sub(cameraPosition.xz);
        const out = max(length(fromEye), 1e-3);
        const ray = fromEye.div(out);
        // A pixel's width as an angle about the camera: past what it can hold, the streaks fade
        // to their mean so they never shimmer.
        const pixelAngle = footprint.div(out);
        const fineBlur = smoothstep(0.15, 0.5, pixelAngle.mul(STREAK_FINE));
        const coarseBlur = smoothstep(0.15, 0.5, pixelAngle.mul(STREAK_ACROSS));
        const bar = (noise: Float): Float =>
          mix(float(STREAK_GAP), float(1), smoothstep(-0.2, 0.4, noise));
        // Noise is dear: where a pixel is too wide for a layer, it is its mean and costs none.
        const coarse = float(STREAK_MEAN).toVar();
        If(coarseBlur.lessThan(1), () => {
          const v = bar(mx_noise_float(vec3(ray.mul(STREAK_ACROSS), out.mul(STREAK_ALONG))));
          coarse.assign(mix(v, float(STREAK_MEAN), coarseBlur));
        });
        const fine = float(STREAK_MEAN).toVar();
        If(fineBlur.lessThan(1), () => {
          const v = bar(
            mx_noise_float(vec3(ray.mul(STREAK_FINE), out.mul(STREAK_ALONG * 2).add(17))),
          );
          fine.assign(mix(v, float(STREAK_MEAN), fineBlur));
        });
        const bars = coarse.mul(fine);
        const at = ab.mul(STRETCH);

        /** One rectangular source: centre C, outward normal S, half sizes, colour per metre². */
        const shine = (
          C: Vec3Node,
          S: Vec3Node,
          hw: Float,
          hh: Float,
          color: Vec3Node,
          reach: Float,
          focus: Float,
          // Lobe length along the view and width across it.
          lobeAlong: Float,
          lobeAcross: Float,
        ): Vec3Node => {
          const toC = C.sub(X);
          // Fades over the outer half of its reach, measured on the ground.
          const fade = smoothstep(reach, reach.mul(0.5), length(toC.xz));
          // The full lobe is dear and most sources are nowhere near it: one cheap look from the
          // source's middle first. The rectangle blurs that look by what it subtends.
          const far = max(length(toC), 0.5);
          const toward = toC.div(far);
          const slack = length(vec2(hw, hh)).div(far);
          const Hc = normalize(toward.add(V));
          const off = max(dot(Hc, B).abs().sub(slack), 0).div(lobeAcross);
          const offT = max(dot(Hc, T).abs().sub(slack), 0).div(lobeAlong);
          const front = dot(S, toward.negate()).greaterThan(slack.negate());
          const shone = vec3(0, 0, 0).toVar();
          If(
            fade
              .greaterThan(0)
              .and(front)
              .and(off.mul(off).add(offT.mul(offT)).lessThan(LOBE_CUT)),
            () => {
              // Where the reflected ray crosses the source's plane, clamped onto its rectangle.
              const facing = dot(R, S);
              const t = dot(toC, S).div(min(facing, -1e-3));
              const hit = select(facing.lessThan(-1e-3).and(t.greaterThan(0)), X.add(R.mul(t)), C);
              const across = normalize(vec3(S.z.negate(), 0, S.x).add(vec3(1e-4, 0, 0)));
              const up = cross(S, across);
              const local = hit.sub(C);
              const pu = clamp(dot(local, across), hw.negate(), hw);
              const pv = clamp(dot(local, up), hh.negate(), hh);
              const P = C.add(across.mul(pu)).add(up.mul(pv));
              const Lv = P.sub(X);
              const dist = max(length(Lv), 0.5);
              const L = Lv.div(dist);
              const NoL = max(dot(N, L), 0);
              // Only out of its front, sharper for headlamps.
              const emit = pow(clamp(dot(S, L.negate()), 0, 1), focus);
              const H = normalize(L.add(V));
              const ht = dot(H, T).div(lobeAlong);
              const hb = dot(H, B).div(lobeAcross);
              const hn = dot(H, N);
              const k = ht.mul(ht).add(hb.mul(hb)).add(hn.mul(hn));
              const lobe = float(1).div(lobeAlong.mul(lobeAcross).mul(Math.PI).mul(k.mul(k)));
              // The rectangle widens the lobe: keep its energy (Karis' representative point).
              const size = hw.add(hh).div(dist.mul(2));
              const norm = lobeAlong
                .mul(lobeAcross)
                .div(lobeAlong.add(size).mul(lobeAcross.add(size)));
              const VoH = clamp(dot(V, H), 0, 1);
              const F = float(F0).add(float(1 - F0).mul(pow(float(1).sub(VoH), 5)));
              const LoH = max(dot(L, H), 0.1);
              const vis = float(0.25).div(LoH.mul(LoH));
              shone.assign(
                color
                  .mul(lobe.mul(norm).mul(F).mul(vis).mul(NoL).mul(emit).mul(fade).mul(bars))
                  .div(dist.mul(dist)),
              );
            },
          );
          return shone;
        };

        // Static sources, this cell's shortlist.
        // Looked up a little off the pixel's own place, a different way for each pixel: where one
        // cell's shortlist gives way to the next, the two mix as grain over CELL_BLEND metres
        // instead of meeting in a hard line along the cell's edge.
        const shake = vec2(
          interleavedGradientNoise(screenCoordinate),
          interleavedGradientNoise(screenCoordinate.add(vec2(47, 113))),
        )
          .sub(0.5)
          .mul(CELL_BLEND);
        const cx = int(clamp(X.x.add(shake.x).div(CELL_SIZE), 0, side.sub(1)));
        const cy = int(clamp(X.z.negate().add(shake.y).div(CELL_SIZE), 0, side.sub(1)));
        const cell = cx.mul(CELL_SLOTS / 4);
        const slot = (index: Float): void => {
          If(index.greaterThan(0.5), () => {
            const k = int(index).sub(1);
            const at2 = ivec2(k.mod(SOURCE_ROW), k.div(SOURCE_ROW));
            const a = textureLoad(sourceA, at2);
            const b = textureLoad(sourceB, at2);
            const c = textureLoad(sourceC, at2);
            If(length(a.xz.sub(X.xz)).lessThan(a.w), () => {
              // Lamp heads shine straight down; everything else (signs, signals) faces sideways.
              const shown = select(b.y.lessThan(-0.9), lampOn(day, a.x, a.z), night);
              total.addAssign(
                shine(a.xyz, b.xyz, b.w, c.w, c.rgb, a.w, float(1), at, ab).mul(shown),
              );
            });
          });
        };
        for (let k = 0; k < CELL_SLOTS / 4; k++) {
          const slots = textureLoad(cellTexture, ivec2(cell.add(k), cy));
          slot(slots.x);
          slot(slots.y);
          slot(slots.z);
          slot(slots.w);
        }

        // Moving: each car's head and tail lamps, reflected like any other light: small faces at
        // their real height, shining forward or back. A grazing eye sees each as a long streak
        // towards it; a high one a short glow at its mirror point, mostly under the car's own
        // body, with only a little peeking out ahead of the heads and behind the tails. Never a
        // plume down the screen. From high up a shorter lobe than the static sources': a car's
        // lamps sit under a metre up, so the street lamps' long one would still run them out from
        // under it. Near the road a longer, narrower one than theirs: thin streaks towards the
        // eye that fade along their length, not a round pool at the bumper.
        const low = smoothstep(CAR_LOW_FROM, CAR_LOW_TO, V.y);
        const carAlong = ab.mul(mix(float(CAR_STRETCH_LOW), float(CAR_STRETCH), low));
        const carAcross = ab.mul(mix(float(CAR_ACROSS_LOW), float(1), low));
        const cars = vec3(0, 0, 0).toVar();
        Loop(moving.count, ({ i }) => {
          const p = moving.cars.element(i.mul(2)) as unknown as Node<'vec4'>;
          const q = moving.cars.element(i.mul(2).add(1)) as unknown as Node<'vec4'>;
          const centre = p.xz;
          If(length(X.xz.sub(centre)).lessThan(CAR_REACH), () => {
            const fwd = vec2(p.w, q.x.negate());
            const side = vec2(fwd.y.negate(), fwd.x).mul(LAMP_APART / 2);
            const half = fwd.mul(q.w.mul(0.5));
            const lamp = (
              at: Node<'vec2'>,
              height: number,
              out: Node<'vec2'>,
              color: Vec3Node,
              focus: number,
            ): Vec3Node =>
              shine(
                vec3(at.x, p.y.add(height), at.y),
                normalize(vec3(out.x, -LAMP_DIP, out.y)),
                float(LAMP_HALF_WIDTH),
                float(LAMP_HALF_HEIGHT),
                color,
                float(CAR_REACH),
                float(focus),
                carAlong,
                carAcross,
              );
            const back = centre.sub(half);
            const front = centre.add(half);
            const red = vec3(...TAIL).mul(float(1).add(q.y.mul(BRAKE_GAIN - 1)));
            const white = vec3(...HEAD);
            const rear = fwd.negate();
            const lit = lamp(back.add(side), TAIL_HEIGHT, rear, red, TAIL_FOCUS)
              .add(lamp(back.sub(side), TAIL_HEIGHT, rear, red, TAIL_FOCUS))
              .add(lamp(front.add(side), HEAD_HEIGHT, fwd, white, HEAD_FOCUS))
              .add(lamp(front.sub(side), HEAD_HEIGHT, fwd, white, HEAD_FOCUS));
            cars.addAssign(lit.mul(q.z));
          });
        });
        total.addAssign(cars.mul(moving.on).mul(night));
        // Rolls off rather than clipping, so a lamp right below the eye doesn't flood the bloom.
        const lit = total.mul(weight.mul(GAIN));
        const peak = max(max(lit.x, lit.y), lit.z);
        total.assign(lit.div(peak.div(ROLL_OFF).add(1)));
      });
      return total;
    });
    return fn();
  }

  dispose(): void {
    this.cellTexture.dispose();
    this.sourceA.dispose();
    this.sourceB.dispose();
    this.sourceC.dispose();
  }
}

/** How far from a car its lamps' reflections can reach, metres. */
const CAR_REACH = 21;
/**
 * How much longer a car lamp's glossy lobe runs along the view than across it (as STRETCH),
 * from high up and from near the road, and how much narrower than a street lamp's it is near
 * the road. Between them by the view's elevation, sine from CAR_LOW_FROM to CAR_LOW_TO.
 */
const CAR_STRETCH = 2.5;
const CAR_STRETCH_LOW = 22;
const CAR_ACROSS_LOW = 0.35;
const CAR_LOW_FROM = 0.25;
const CAR_LOW_TO = 0.6;
/** Lamps apart; each lamp's half width and height; their height above the road, metres. */
const LAMP_APART = 1.3;
const LAMP_HALF_WIDTH = 0.14;
const LAMP_HALF_HEIGHT = 0.07;
const HEAD_HEIGHT = 0.65;
const TAIL_HEIGHT = 0.8;
/** How far the lamps aim down, and how tight their beams are (higher, tighter). */
const LAMP_DIP = 0.12;
const HEAD_FOCUS = 4;
const TAIL_FOCUS = 1.5;
/** Tail and head lamps' brightness per square metre, linear HDR, as the static sources'. */
const TAIL: readonly [number, number, number] = [90, 3, 1.5];
const HEAD: readonly [number, number, number] = [20, 20, 23];
const BRAKE_GAIN = 1.8;

function replace(texture: DataTexture, data: Float32Array, width: number, height: number): void {
  // WebGPU can't write a texture of another size into the old one: let it make a new one.
  const was = texture.image as { width: number; height: number };
  if (was.width !== width || was.height !== height) {
    texture.dispose();
  }
  texture.image = { data, width, height };
  texture.needsUpdate = true;
}

/** For tests: luminance as binSources ranks it. */
export const sourceStrength = (s: ReflectSource): number => luminance(s.color);
