import type { Node } from 'three/webgpu';
import {
  abs,
  float,
  floor,
  fract,
  hash,
  max,
  min,
  mix,
  select,
  smoothstep,
  vec2,
  vec3,
} from 'three/tsl';

/**
 * What a window shows on the facade shader: glazing bars, a room behind lit
 * glass (a ceiling light's falloff, a floor, curtains as cloth with folds,
 * a standing lamp) and a soft sky reflection in dark glass. All arithmetic
 * on the pane's own coordinates, so it costs no geometry.
 */

type Float = Node<'float'>;
type Vec3Node = Node<'vec3'>;

const num = (v: Float | number): Float => (typeof v === 'number' ? float(v) : v);

/** 1 below `limit`, 0 above, over a centimetre. */
function inside(v: Float, limit: Float | number): Float {
  const l = num(limit);
  return float(1).sub(smoothstep(l.sub(0.006), l.add(0.006), v));
}

/** 1 above `limit`, 0 below. */
function above(v: Float, limit: Float | number): Float {
  const l = num(limit);
  return smoothstep(l.sub(0.006), l.add(0.006), v);
}

/** Curtain cloth as light passes through it, linear: cream, rose, sage, dusk blue. */
const CLOTH = [
  vec3(1, 0.86, 0.62),
  vec3(0.95, 0.42, 0.4),
  vec3(0.5, 0.75, 0.52),
  vec3(0.45, 0.55, 0.9),
] as const;

export interface Pane {
  /** 0 to 1 across the pane, and up it from the sill. */
  readonly across: Float;
  readonly up: Float;
  /** The pane's size in metres. */
  readonly wide: Float;
  readonly tall: Float;
  /** Metres a pixel covers: detail past what it can show is left out. */
  readonly px: Float;
  /** This window's roll, 0 to 1; every choice below takes its own digits of it. */
  readonly roll: Float;
  /** 1 for a hall's window (a depot's): no curtains, no lamp. */
  readonly bare?: Float;
}

/** A fresh 0 to 1 from a window's roll, for each `k`. */
const digit = (roll: Float, k: number): Float => fract(roll.mul(k));

/** Glazing bars: 1 on a bar. A cross (two over two), a sash's meeting rail or three panes across. */
export function glazingBars(pane: Pane): Float {
  const { across, up, wide, tall, px, roll } = pane;
  const mx = across.sub(0.5).mul(wide);
  const my = up.sub(0.5).mul(tall);
  const half = 0.018;
  const aa = max(px.mul(0.7), 0.002);
  const bar = (v: Float, at: Float | number): Float =>
    float(1).sub(smoothstep(aa.negate().add(half), aa.add(half), abs(v.sub(num(at)))));
  const kind = floor(digit(roll, 3.7).mul(3));
  const cross = max(bar(mx, 0), bar(my, 0));
  const rail = bar(my, tall.mul(0.12));
  const three = max(max(bar(mx, wide.mul(-0.17)), bar(mx, wide.mul(0.17))), bar(my, tall.mul(0.1)));
  const bars = select(kind.lessThan(0.5), cross, select(kind.lessThan(1.5), rail, three));
  // From far off a bar is under a pixel and only shimmers.
  return bars.mul(float(1).sub(smoothstep(0.03, 0.07, px)));
}

/** A standing lamp near a side of the pane: how much is shade (1) and how much pole and base (1). */
function lamp(pane: Pane): { shade: Float; stand: Float } {
  const { across, up, wide, tall, roll } = pane;
  const side = select(digit(roll, 13.7).lessThan(0.5), float(0.82), float(0.18));
  const mx = abs(across.sub(side).mul(wide));
  const my = up.mul(tall);
  const bottom = tall.mul(0.45);
  const shadeH = 0.28;
  const shade = inside(mx, float(0.13).sub(my.sub(bottom).mul(0.14 / shadeH)))
    .mul(above(my, bottom))
    .mul(inside(my, bottom.add(shadeH)));
  const pole = inside(mx, 0.014).mul(above(my, 0.04)).mul(inside(my, bottom));
  const foot = inside(mx, 0.1).mul(inside(my, 0.05));
  return { shade, stand: max(pole, foot) };
}

/** Curtains at the sides, tied back at the waist: a mask 0 to 1, the folds' shading and the cloth's colour. */
function curtains(pane: Pane): { mask: Float; fold: Float; tint: Vec3Node } {
  const { across, up, wide, roll } = pane;
  const width = digit(roll, 11.3).mul(0.07).add(0.13);
  const waist = up.sub(0.4).div(0.14);
  const pinch = float(1).sub(float(0.55).mul(waist.mul(waist).negate().exp()));
  const sway = up.mul(13).add(digit(roll, 5.9).mul(6)).sin().mul(0.012);
  const edge = width.mul(pinch).add(sway);
  const side = (v: Float): Float => float(1).sub(smoothstep(edge.sub(0.01), edge.add(0.01), v));
  const pelmet = smoothstep(0.92, 0.94, up);
  const bare = pane.bare ?? float(0);
  const mask = max(max(side(across), side(float(1).sub(across))), pelmet).mul(float(1).sub(bare));
  const fold = across.mul(wide).mul(36).add(digit(roll, 9.1).mul(9)).sin().mul(0.2).add(0.8);
  const pick = floor(digit(roll, 7.9).mul(4));
  const tint = select(
    pick.lessThan(0.5),
    CLOTH[0],
    select(pick.lessThan(1.5), CLOTH[1], select(pick.lessThan(2.5), CLOTH[2], CLOTH[3])),
  );
  return { mask, fold, tint };
}

/**
 * The light of a lit pane: `warm` lights a room whose centre is brightest,
 * falling off from a ceiling light, with a darker floor, a curtain at each
 * side in about half and (near enough to read, `seen`) a lamp. About as
 * bright as a flat fill on average, and never brighter than 1.15 times it.
 */
export function litRoom(pane: Pane, warm: Vec3Node, seen: Float): Vec3Node {
  const { across, up, wide, tall, roll } = pane;
  const lampX = digit(roll, 17.3).mul(0.4).add(0.3);
  const toLamp = vec2(across.sub(lampX).mul(wide).mul(0.8), up.sub(1.05).mul(tall).mul(0.8));
  const falloff = float(1).div(float(1).add(toLamp.dot(toLamp).mul(0.9)));
  const floorLine = smoothstep(0.2, 0.26, up);
  const corner = float(1).sub(smoothstep(0, 0.16, min(across, float(1).sub(across))));
  const room = float(0.5)
    .add(falloff.mul(0.65))
    .mul(mix(float(0.72), float(1), floorLine))
    .mul(float(1).sub(corner.mul(0.18)));
  const { mask, fold, tint } = curtains(pane);
  const hung = select(digit(roll, 5.3).lessThan(0.5), float(1), float(0));
  const cloth = warm.mul(tint).mul(fold).mul(0.5);
  const lit = mix(warm.mul(room), cloth, mask.mul(hung));
  const { shade, stand } = lamp(pane);
  const standing = select(digit(roll, 3.1).lessThan(0.3), seen, float(0)).mul(
    float(1).sub(pane.bare ?? float(0)),
  );
  const withLamp = mix(lit, warm.mul(1.2), shade.mul(standing));
  return withLamp.mul(float(1).sub(stand.mul(standing).mul(0.92)));
}

/**
 * Dark glass: a sky reflection, faint at night and pale by day, darker
 * toward the sill, with a soft diagonal streak, and a blind or curtains
 * drawn in about half.
 */
export function darkGlass(pane: Pane, night: Float): Vec3Node {
  const { across, up, roll } = pane;
  const high = smoothstep(0, 1, up);
  const sky = mix(vec3(0.011, 0.013, 0.021), vec3(0.06, 0.082, 0.125), high);
  const dayLook = mix(vec3(0.07, 0.09, 0.12), vec3(0.3, 0.4, 0.5), high);
  const level = mix(dayLook, sky, night);
  const streakAt = across.sub(up.mul(0.55)).sub(digit(roll, 2.3).mul(0.5).add(0.15));
  const streak = float(1)
    .sub(smoothstep(0.02, 0.1, abs(streakAt)))
    .mul(0.35);
  const { mask, fold, tint } = curtains(pane);
  const drawn = select(digit(roll, 5.3).lessThan(0.5), float(0), float(1)).mul(mask);
  const cloth = tint.mul(fold).mul(mix(float(0.05), float(0.012), night));
  return mix(level.mul(float(1).add(streak)), cloth, drawn);
}

/** A hall's panes are about this wide and tall, metres: many small lights in a steel grid. */
const HALL_PANE = [0.55, 0.6] as const;
/** The steel bar between hall panes is this wide, metres. */
const HALL_BAR = 0.05;

/**
 * A hall's window (a depot's) as its own small panes, a steel grid between them. Each pane is
 * a shade of its own; dark ones share the window's sky gradient (pale above, dark at the sill)
 * and the lit ones are a warm hall: `litWindow` (0 or 1) lights most of a window's panes, and
 * a few in a dark one stay lit. `bars` is 1 on steel; from far off it settles to the grid's
 * average so the bars never shimmer.
 */
export function hallGlass(
  pane: Pane,
  warm: Vec3Node,
  litWindow: Float,
  night: Float,
): { emissive: Vec3Node; bars: Float } {
  const { across, up, wide, tall, px, roll } = pane;
  const nx = wide.div(HALL_PANE[0]).add(0.5).floor().max(1);
  const ny = tall.div(HALL_PANE[1]).add(0.5).floor().max(1);
  const [gx, gy] = [across.mul(nx), up.mul(ny)];
  const [cx, cy] = [floor(gx).min(nx.sub(1)), floor(gy).min(ny.sub(1))];
  const one = hash(cx.mul(7.31).add(cy.mul(131.7)).add(roll.mul(53.1)));
  const two = hash(cx.mul(3.17).add(cy.mul(41.3)).add(roll.mul(97.7)));
  // Metres to the nearest side of its pane.
  const edge = min(
    min(fract(gx), float(1).sub(fract(gx))).mul(wide.div(nx)),
    min(fract(gy), float(1).sub(fract(gy))).mul(tall.div(ny)),
  );
  const aa = max(px.mul(0.7), 0.002);
  const steel = float(1).sub(smoothstep(aa.negate().add(HALL_BAR / 2), aa.add(HALL_BAR / 2), edge));
  const far = smoothstep(0.05, 0.12, px);
  const bars = mix(steel, float(0.2), far);
  const share = mix(float(0.04), float(0.32), litWindow).mul(mix(float(0.5), float(1), night));
  const on = float(1).sub(smoothstep(share.sub(0.02), share.add(0.02), two));
  const glass = darkGlass({ ...pane, bare: float(1) }, night).mul(one.mul(0.5).add(0.75));
  // By day a lit hall is only a pale glow behind the glass.
  const room = warm.mul(one.mul(0.4).add(0.8)).mul(mix(float(0.25), float(1), night));
  return { emissive: mix(glass, room, on), bars };
}
