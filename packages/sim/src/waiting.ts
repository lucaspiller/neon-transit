/**
 * Where people waiting are drawn: at a zebra's kerb or at a stop, each takes
 * a spot of their own in a loose crowd on the pavement, shifts their weight
 * now and then, and every so often steps over to another free spot (forward,
 * mostly, as the crowd thins). It is drawing only: nothing here feeds back
 * into the simulation, and none of it is saved (after a load, the crowd
 * sorts itself out again).
 */
import { PortableMath } from '@neon-transit/core';
import { WALK_SPEED } from './tuning.ts';

/** Metres between neighbours along the pavement, and from the middle of it to each row. */
const SPACING = 0.9;
const FRONT_ROW = 0.5;
const BACK_ROW = -0.5;
/** Metres off their spot someone stands, along the pavement and across it, so the rows aren't drilled. */
const LOOSE_ALONG = 0.1;
const LOOSE_ACROSS = 0.06;
/** Metres someone sways about their spot; seconds it takes. */
const SWAY = 0.1;
const SWAY_SECONDS = 0.9;
/** Seconds between someone's fidgets: from MIN, up to MIN + SPREAD. */
const FIDGET_MIN = 5;
const FIDGET_SPREAD = 9;
/** Chance a fidget is a few steps over to another free spot, and how far, metres. */
const STROLL_CHANCE = 0.3;
const STROLL_REACH = 2.5;
/** Metres a second they walk getting to (or off) a spot; seconds after which a last drawn spot is stale. */
const STEP_SPEED = 1.1;
/**
 * Metres a second someone off a bus or tram makes up the way from its door
 * to where the simulation has them (all at the stop), on top of walking:
 * quicker than stepping off a spot, as a tram's back door can be most of its
 * length from there, but not so quick they seem to run.
 */
const OFF_SPEED = 1.3;
/**
 * When where someone is headed lands further than this from where it was
 * going (metres, and metres a second since they were last drawn), as when
 * they go from their own line on the pavement to a door leg drawn down its
 * middle, they ease over from where they are instead of jumping with it.
 * The metres a second are for turning: a full turn about at a walk.
 */
const JUMP = 0.05;
const JUMP_SPEED = WALK_SPEED;
const STALE_SECONDS = 1.5;
/** Metres a second someone drawn here must be going to face the way they go: slower is swaying on the spot. */
const FACE_SPEED = 0.4;

/** Where someone is drawn, and the way they face going there (radians; NaN: the way the caller has them). */
export interface Drawn {
  x: number;
  y: number;
  heading: number;
}

/** Spots round a place: along the pavement (+ away from the junction at a kerb) and toward the road. */
interface Layout {
  readonly u: Float32Array;
  readonly w: Float32Array;
}

/** Spots in two staggered rows, in the order they fill: nearest first, `lean` costing metres toward -u more. */
function layout(reach: number, lean: number): Layout {
  const spots: { u: number; w: number; cost: number }[] = [];
  const steps = Math.ceil(reach / (SPACING / 2));
  for (let i = -steps; i <= steps; i++) {
    const u = (i * SPACING) / 2;
    const front = i % 2 === 0;
    spots.push({
      u,
      w: front ? FRONT_ROW : BACK_ROW,
      cost: (u >= 0 ? u : -u * lean) + (front ? 0 : 0.3),
    });
  }
  spots.sort((a, b) => a.cost - b.cost || a.u - b.u);
  return { u: Float32Array.from(spots, (s) => s.u), w: Float32Array.from(spots, (s) => s.w) };
}

/** At a kerb: across the zebra's width, then back along the pavement away from the junction. */
const KERB = layout(20, 2.5);
/** At a stop: either way along the kerb. */
const STOP = layout(30, 1);

/** A place someone waits: its spot 0, the way along the pavement and toward the road (unit), and how far spots may go. */
export interface WaitPlace {
  x: number;
  y: number;
  ux: number;
  uy: number;
  wx: number;
  wy: number;
  /** Metres along u spots may reach, either way. */
  uMin: number;
  uMax: number;
}

/** Keys of places: kerbs are 2 × crossing (see walkways.ts), stops 2 × stop id + 1. */
export const kerbKey = (over: number): number => 2 * over;
export const stopKey = (stop: number): number => 2 * stop + 1;

/** A number in [0, 1) from a and b. */
export function hash(a: number, b: number): number {
  let h = Math.imul(a ^ 0x2c1b3c6d, 0x297a2d39) ^ Math.imul(b + 0x6b43a9b5, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 0x100000000;
}

/** Metres a walker's own line is from the drawn one, away from the road: from MIN up to MIN + SPREAD. */
const LINE_MIN = -0.05;
const LINE_SPREAD = 0.55;
/** Metres a walker drifts off their line and back; seconds it takes, from MIN up to MIN + SPREAD. */
const DRIFT = 0.12;
const DRIFT_MIN = 20;
const DRIFT_SPREAD = 25;

/**
 * Metres away from the road walker c walks, off the line their path is
 * drawn on, `now` seconds: a line of their own that drifts slowly from side
 * to side. Drawing only, like the rest of this file.
 */
export function walkLine(c: number, now: number): number {
  const period = DRIFT_MIN + hash(c, 11) * DRIFT_SPREAD;
  const drift = Math.sin(2 * Math.PI * (now / period + hash(c, 12)));
  return LINE_MIN + hash(c, 10) * LINE_SPREAD + drift * DRIFT;
}

export class WaitSpots {
  /** Per citizen: the place they wait at (-1 for none), their spot, and fidget count last seen. */
  private key = new Int32Array(0);
  private spot = new Int16Array(0);
  private fidget = new Int32Array(0);
  /** Per citizen: where they were last drawn, and when (seconds). */
  private lastX = new Float32Array(0);
  private lastY = new Float32Array(0);
  private lastT = new Float64Array(0);
  /** Per citizen: metres off where they're headed when they started over to it, and when. */
  private offX = new Float32Array(0);
  private offY = new Float32Array(0);
  private offT = new Float64Array(0);
  /** Per citizen: the way they go first when they set off (unit; 0, 0 for straight there). */
  private offUX = new Float32Array(0);
  private offUY = new Float32Array(0);
  /** Per citizen: metres a second they make up the way from where they set off. */
  private offV = new Float32Array(0);
  /** Per citizen waiting at a stop: the way toward the road there (unit; 0, 0 at a kerb or not waiting). */
  private acrossX = new Float32Array(0);
  private acrossY = new Float32Array(0);
  /** Per citizen: where they were last headed, and how fast that was moving (metres a second). */
  private toX = new Float32Array(0);
  private toY = new Float32Array(0);
  private toVX = new Float32Array(0);
  private toVY = new Float32Array(0);
  /** Per place: who is on each spot (-1 none). */
  private readonly taken = new Map<number, Int32Array>();

  /** Makes room for `count` citizens. */
  fit(count: number): void {
    if (this.key.length >= count) {
      return;
    }
    const n = Math.max(count, Math.ceil(this.key.length * 1.5));
    const grow = <T extends Int32Array | Int16Array | Float32Array | Float64Array>(
      a: T,
      make: (n: number) => T,
    ): T => {
      const b = make(n);
      b.set(a);
      return b;
    };
    const from = this.key.length;
    this.key = grow(this.key, (k) => new Int32Array(k));
    this.key.fill(-1, from);
    this.spot = grow(this.spot, (k) => new Int16Array(k));
    this.fidget = grow(this.fidget, (k) => new Int32Array(k));
    this.lastX = grow(this.lastX, (k) => new Float32Array(k));
    this.lastY = grow(this.lastY, (k) => new Float32Array(k));
    this.lastT = grow(this.lastT, (k) => new Float64Array(k));
    this.lastT.fill(-Infinity, from);
    this.offX = grow(this.offX, (k) => new Float32Array(k));
    this.offY = grow(this.offY, (k) => new Float32Array(k));
    this.offT = grow(this.offT, (k) => new Float64Array(k));
    this.offUX = grow(this.offUX, (k) => new Float32Array(k));
    this.offUY = grow(this.offUY, (k) => new Float32Array(k));
    this.offV = grow(this.offV, (k) => new Float32Array(k));
    this.acrossX = grow(this.acrossX, (k) => new Float32Array(k));
    this.acrossY = grow(this.acrossY, (k) => new Float32Array(k));
    this.toX = grow(this.toX, (k) => new Float32Array(k));
    this.toY = grow(this.toY, (k) => new Float32Array(k));
    this.toVX = grow(this.toVX, (k) => new Float32Array(k));
    this.toVY = grow(this.toVY, (k) => new Float32Array(k));
  }

  /**
   * Where citizen c waiting at `place` (key `key`) is drawn at `now`
   * (seconds): kerb or stop spots by `kerb`.
   */
  place(c: number, key: number, place: WaitPlace, kerb: boolean, now: number): Drawn {
    const spots = kerb ? KERB : STOP;
    this.acrossX[c] = kerb ? 0 : place.wx;
    this.acrossY[c] = kerb ? 0 : place.wy;
    const fits = (s: number): boolean => {
      const u = spots.u[s] ?? 0;
      return u >= place.uMin && u <= place.uMax;
    };
    const at = (s: number): { x: number; y: number } => {
      const u = (spots.u[s] ?? 0) + (hash(c, 8) - 0.5) * 2 * LOOSE_ALONG;
      const w = (spots.w[s] ?? 0) + (hash(c, 9) - 0.5) * 2 * LOOSE_ACROSS;
      return { x: place.x + place.ux * u + place.wx * w, y: place.y + place.uy * u + place.wy * w };
    };
    const period = FIDGET_MIN + hash(c, 1) * FIDGET_SPREAD;
    const fidget = Math.floor(now / period + hash(c, 2));
    if (this.key[c] !== key) {
      this.release(c);
      this.key[c] = key;
      this.fidget[c] = fidget;
      this.take(c, key, spots, fits, now, at, -1);
      // Just come up: over to their spot at a walk (it may be some way down the street).
      this.offV[c] = WALK_SPEED;
    } else if (this.fidget[c] !== fidget) {
      this.fidget[c] = fidget;
      if (hash(c, 3 * fidget) < STROLL_CHANCE) {
        this.take(c, key, spots, fits, now, at, this.spot[c] ?? 0);
      }
    }
    const s = this.spot[c] ?? 0;
    const home = s >= 0 ? at(s) : { x: place.x, y: place.y };
    if (s < 0) {
      // More waiting than there are spots: somewhere in the crowd, by who they are.
      const u = place.uMin + hash(c, 4) * (place.uMax - place.uMin);
      const w = BACK_ROW + hash(c, 5) * (FRONT_ROW - BACK_ROW);
      home.x += place.ux * u + place.wx * w;
      home.y += place.uy * u + place.wy * w;
    }
    // Swaying from one point near the spot to the next, a moment into each fidget.
    const into = now - (fidget - hash(c, 2)) * period;
    const ease = smooth(Math.min(into / SWAY_SECONDS, 1));
    const sway = (n: number, axis: number): number => (hash(c, 7 * n + axis) - 0.5) * 2 * SWAY;
    const dx = sway(fidget - 1, 5) + (sway(fidget, 5) - sway(fidget - 1, 5)) * ease;
    const dy = sway(fidget - 1, 6) + (sway(fidget, 6) - sway(fidget - 1, 6)) * ease;
    return this.drawn(c, home.x + dx, home.y + dy, now, place.ux, place.uy, true);
  }

  /**
   * Citizen c, not waiting, drawn at (x, y): stepping off their spot onto
   * there if they've just left it, by `blend`. Facing the way the caller
   * has them, unless they're still making their way over from somewhere.
   */
  walking(c: number, x: number, y: number, now: number, blend: boolean): Drawn {
    if ((this.key[c] ?? -1) >= 0) {
      this.release(c);
      if (blend) {
        this.startOff(c, now);
        // Off a stop they go straight over the street first, if their way on is across it (as
        // when they give up and walk on from the junction), not slantwise down its lanes.
        this.offUX[c] = this.acrossX[c] ?? 0;
        this.offUY[c] = this.acrossY[c] ?? 0;
      }
    }
    if (!blend) {
      this.offT[c] = -Infinity;
      this.lastT[c] = -Infinity;
      return { x, y, heading: Number.NaN };
    }
    return this.drawn(c, x, y, now, this.offUX[c] ?? 0, this.offUY[c] ?? 0, false);
  }

  /** Where c was last drawn, unless it was too long ago to go on from. */
  last(c: number, now: number): { x: number; y: number } | undefined {
    return now - (this.lastT[c] ?? -Infinity) > STALE_SECONDS
      ? undefined
      : { x: this.lastX[c] ?? 0, y: this.lastY[c] ?? 0 };
  }

  /**
   * Citizen c steps down at (x, y), off a bus: they walk on (or over to a
   * spot) from there, first out the way (ox, oy), away from the bus to the
   * pavement, and only then along it.
   */
  stepOff(c: number, x: number, y: number, now: number, ox: number, oy: number): void {
    this.release(c);
    this.lastX[c] = x;
    this.lastY[c] = y;
    this.lastT[c] = now;
    this.startOff(c, now);
    this.offUX[c] = ox;
    this.offUY[c] = oy;
    this.offV[c] = OFF_SPEED;
  }

  /** Lets go of c's spot. */
  private release(c: number): void {
    const key = this.key[c] ?? -1;
    if (key >= 0) {
      const list = this.taken.get(key);
      const s = this.spot[c] ?? -1;
      if (list !== undefined && s >= 0 && list[s] === c) {
        list[s] = -1;
      }
      this.key[c] = -1;
    }
  }

  /**
   * Gives c (at key's place) a spot: the first free one; or, from spot
   * `from`, a free one near it, one ahead of it if there is.
   */
  private take(
    c: number,
    key: number,
    spots: Layout,
    fits: (s: number) => boolean,
    now: number,
    at: (s: number) => { x: number; y: number },
    from: number,
  ): void {
    let list = this.taken.get(key);
    if (list === undefined) {
      list = new Int32Array(spots.u.length).fill(-1);
      this.taken.set(key, list);
    }
    let pick = -1;
    if (from < 0) {
      for (let s = 0; s < list.length && pick < 0; s++) {
        if (list[s] === -1 && fits(s)) {
          pick = s;
        }
      }
    } else {
      const here = at(from);
      const near: number[] = [];
      for (let s = 0; s < list.length; s++) {
        if (list[s] !== -1 || !fits(s)) {
          continue;
        }
        const p = at(s);
        if (Math.hypot(p.x - here.x, p.y - here.y) <= STROLL_REACH) {
          if (s < from) {
            // Forward, into a gap.
            pick = s;
            break;
          }
          near.push(s);
        }
      }
      if (pick < 0 && near.length > 0) {
        pick = near[Math.floor(hash(c, this.fidget[c] ?? 0) * near.length)] ?? -1;
      }
      if (pick < 0) {
        return;
      }
      list[from] = -1;
    }
    if (pick >= 0) {
      list[pick] = c;
    }
    this.spot[c] = pick;
    this.startOff(c, now);
  }

  /** From where c was last drawn, they walk over to where they're now headed. */
  private startOff(c: number, now: number): void {
    // Stored as the point itself, made an offset by `drawn` once it knows where they're headed.
    if (now - (this.lastT[c] ?? -Infinity) > STALE_SECONDS) {
      this.offT[c] = -Infinity;
      return;
    }
    this.offX[c] = this.lastX[c] ?? 0;
    this.offY[c] = this.lastY[c] ?? 0;
    this.offT[c] = Number.NaN;
    this.offUX[c] = 0;
    this.offUY[c] = 0;
    this.offV[c] = STEP_SPEED;
  }

  /**
   * Where c is drawn, headed for (x, y): there, or on the way there from
   * where they set off. With a way along the pavement (ux, uy), they go
   * along it first and step across into their row last, so as not to walk
   * through the crowd's front row. They face the way they're drawn going
   * (fast enough not to be swaying) when `waiting`, or while they make their
   * way over: off a spot along the kerb, they cross the zebra slantwise,
   * not sideways facing straight over.
   */
  private drawn(
    c: number,
    x: number,
    y: number,
    now: number,
    ux: number,
    uy: number,
    waiting: boolean,
  ): Drawn {
    let t0 = this.offT[c] ?? -Infinity;
    const since = now - (this.lastT[c] ?? -Infinity);
    const fresh = since <= STALE_SECONDS && since > 0;
    // Where they'd be headed now had it gone on as it was going.
    const missX = x - (this.toX[c] ?? 0) - (this.toVX[c] ?? 0) * since;
    const missY = y - (this.toY[c] ?? 0) - (this.toVY[c] ?? 0) * since;
    const jumped = fresh && Math.hypot(missX, missY) > JUMP + since * JUMP_SPEED;
    this.toVX[c] = fresh ? (x - (this.toX[c] ?? 0)) / since : 0;
    this.toVY[c] = fresh ? (y - (this.toY[c] ?? 0)) / since : 0;
    if (jumped && !Number.isNaN(t0)) {
      // Where they're headed jumped: on from where they are, not with it.
      if (t0 === -Infinity) {
        this.offUX[c] = 0;
        this.offUY[c] = 0;
        this.offV[c] = STEP_SPEED;
      }
      this.offX[c] = this.lastX[c] ?? 0;
      this.offY[c] = this.lastY[c] ?? 0;
      t0 = Number.NaN;
    }
    const movedX = fresh && !jumped ? x - (this.toX[c] ?? x) : 0;
    const movedY = fresh && !jumped ? y - (this.toY[c] ?? y) : 0;
    this.toX[c] = x;
    this.toY[c] = y;
    if (Number.isNaN(t0)) {
      // Just set off: from the point stored, as an offset from here.
      this.offX[c] = (this.offX[c] ?? 0) - x;
      this.offY[c] = (this.offY[c] ?? 0) - y;
      t0 = now;
      this.offT[c] = now;
    }
    let px = x;
    let py = y;
    if (t0 !== -Infinity) {
      let ox = this.offX[c] ?? 0;
      let oy = this.offY[c] ?? 0;
      // Split into along (u) and across (v = (-uy, ux)); with no way along, it's all along.
      const straight = ux === 0 && uy === 0;
      if (
        !waiting &&
        !straight &&
        Math.abs(ox * ux + oy * uy) > (now - t0) * (this.offV[c] ?? STEP_SPEED)
      ) {
        // Still stepping out the way (off a bus or tram to the pavement): not carried along the
        // street by where they're headed meanwhile, or they'd walk down the lanes. How far out
        // they are doesn't depend on how far behind, so only the way along changes.
        const along = -movedX * uy + movedY * ux;
        ox += uy * along;
        oy -= ux * along;
        this.offX[c] = ox;
        this.offY[c] = oy;
      }
      const metres = Math.hypot(ox, oy);
      const au = straight ? ox / Math.max(metres, 1e-9) : ux;
      const av = straight ? oy / Math.max(metres, 1e-9) : uy;
      const ou = straight ? metres : ox * au + oy * av;
      const ov = straight ? 0 : -ox * uy + oy * ux;
      const left = Math.abs(ou) + Math.abs(ov) - (now - t0) * (this.offV[c] ?? STEP_SPEED);
      if (left > 0) {
        const cu = left > Math.abs(ov) ? Math.sign(ou) * (left - Math.abs(ov)) : 0;
        const cv = left > Math.abs(ov) ? ov : Math.sign(ov) * left;
        px += au * cu - uy * cv;
        py += av * cu + ux * cv;
      } else {
        this.offT[c] = -Infinity;
      }
    }
    let heading = Number.NaN;
    if (fresh && (waiting || px !== x || py !== y)) {
      const vx = px - (this.lastX[c] ?? 0);
      const vy = py - (this.lastY[c] ?? 0);
      if (vx * vx + vy * vy > (FACE_SPEED * since) ** 2) {
        heading = PortableMath.atan2(vy, vx);
      }
    }
    this.lastX[c] = px;
    this.lastY[c] = py;
    this.lastT[c] = now;
    return { x: px, y: py, heading };
  }
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}
