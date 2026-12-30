// yarn motion-clips [--population N] [--until HH:MM]
// Finds short clips of vehicles pulling in and out on the grid test map, for
// the movement viewer (packages/game/motion.html): cars at the kerb and in
// driveways, buses and trams leaving and entering their depots and calling
// at stops. Writes saves/motion.json (the map with a bus and a tram line, at
// 06:00) and saves/motion-clips.json (when and where each clip is).
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { formatClock, parseTimeOfDay, TICKS_PER_HOUR, TICKS_PER_SECOND } from '@neon-transit/core';
import type { Command } from '@neon-transit/sim';
import {
  decodeSave,
  encodeSave,
  Phase,
  Simulation,
  TEST_MAPS,
  testMapOptions,
  tuning,
} from '@neon-transit/sim';
import { parseInteger, runMain, UserError, withUsage, writeSave } from './common.ts';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync as readSource } from 'node:fs';

/** A hash of the sim's source (not its tests): clips made with other sim code may not show what they say. */
function simFingerprint(): string {
  const dir = fileURLToPath(new URL('../../sim/src/', import.meta.url));
  const hash = createHash('sha256');
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))
    .sort()) {
    hash.update(name).update(readSource(dir + name));
  }
  return hash.digest('hex').slice(0, 16);
}

const USAGE = 'yarn motion-clips [--population N] [--until HH:MM]';
const SAVES = fileURLToPath(new URL('../../../saves/', import.meta.url));
const SAVE_NAME = 'motion.json';
const START_HOUR = 6;
/** Examples kept of each kind, at different places. */
const PER_KIND = 2;
/** Metres apart two examples of a kind must be. */
const APART = 60;
/** Most other moving cars within NEAR metres of an example, so it isn't lost in a queue. */
const BUSY = 5;
const NEAR = 20;
/** A bus line along the avenue and the north street, its depot by the avenue. */
const BUS: Command[] = [
  { type: 'placeStop', x: 170, y: 250, side: 1 },
  { type: 'placeStop', x: 475, y: 100, side: -1 },
  { type: 'placeStop', x: 175, y: 100, side: -1 },
  { type: 'placeDepot', x: 157, y: 218 },
  { type: 'createLine', stops: [0, 1, 2] },
  { type: 'buyBuses', depot: 0, count: 6 },
  // Often at the morning peak, seldom after: spare buses go back to the depot at 10:00, out again at 16:00.
  { type: 'setLineHeadway', line: 0, headway: 90, periods: [90, 400, 400, 400] },
];
/** Tram loops both ways over the avenue, the boulevard and two streets, their depot by the boulevard. */
const TRAM: Command[] = [
  { type: 'linkTrack', from: { road: 5, lane: 2, t: 1 }, to: { road: 17, lane: 3, t: 0 } },
  { type: 'linkTrack', from: { road: 17, lane: 3, t: 1 }, to: { road: 9, lane: 0, t: 1 } },
  { type: 'linkTrack', from: { road: 9, lane: 0, t: 0 }, to: { road: 15, lane: 0, t: 1 } },
  { type: 'linkTrack', from: { road: 15, lane: 0, t: 0 }, to: { road: 5, lane: 2, t: 0 } },
  { type: 'placeStop', x: 475, y: 250, side: 1 },
  { type: 'placeStop', x: 475, y: 400, side: -1 },
  { type: 'placeDepot', x: 518, y: 307, mode: 'tram' },
  { type: 'createLine', stops: [3, 4], mode: 'tram' },
  { type: 'buyBuses', depot: 1, count: 3 },
  { type: 'setLineHeadway', line: 1, headway: 45, periods: [45, 400, 400, 400] },
  // The same loop the other way round, so trams turn right too: traffic keeps right, so that is the tight turn.
  { type: 'linkTrack', from: { road: 5, lane: 1, t: 0 }, to: { road: 15, lane: 1, t: 0 } },
  { type: 'linkTrack', from: { road: 15, lane: 1, t: 1 }, to: { road: 9, lane: 1, t: 0 } },
  { type: 'linkTrack', from: { road: 9, lane: 1, t: 1 }, to: { road: 17, lane: 2, t: 1 } },
  { type: 'linkTrack', from: { road: 17, lane: 2, t: 0 }, to: { road: 5, lane: 1, t: 1 } },
  { type: 'placeStop', x: 475, y: 250, side: -1 },
  { type: 'placeStop', x: 475, y: 400, side: 1 },
  { type: 'createLine', stops: [5, 6], mode: 'tram' },
  { type: 'buyBuses', depot: 1, count: 3 },
  { type: 'setLineHeadway', line: 2, headway: 45, periods: [45, 400, 400, 400] },
];
/** A bus or tram turning: its heading off by TURN radians from TURN_SECONDS before, at most once in TURN_AGAIN seconds. */
const TURN = (55 * Math.PI) / 180;
const TURN_SECONDS = 3;
const TURN_AGAIN = 12;
/** Seconds after crossing its yard a vehicle's turns don't count: that's swinging out of the depot, not a junction. */
const AFTER_YARD = 20;
/** Seconds after the save before anything counts, so every clip has its lead-in. */
const SETTLE = 15;

/**
 * Each kind of clip: what to call it, seconds shown before the moment it
 * starts, how long the clip runs, and for how many seconds from the moment
 * the camera keeps the vehicle in view (it may drive off after).
 */
const KINDS = {
  'car-kerb-in': { title: 'Car pulls in to a kerb space', lead: 8, seconds: 18, frame: 6 },
  'car-kerb-out': { title: 'Car pulls out of a kerb space', lead: 3, seconds: 12, frame: 3 },
  'car-driveway-in': { title: 'Car turns in to a driveway', lead: 8, seconds: 16, frame: 6 },
  'car-driveway-out': { title: 'Car comes out of a driveway', lead: 3, seconds: 12, frame: 3 },
  'bus-depot-out': { title: 'Bus pulls out of its depot', lead: 2, seconds: 20, frame: 10 },
  'bus-depot-in': { title: 'Bus pulls in to its depot', lead: 8, seconds: 20, frame: 10 },
  'bus-stop': { title: 'Bus calls at a stop', lead: 10, seconds: 30, frame: 2 },
  'tram-depot-out': { title: 'Tram pulls out of its depot', lead: 2, seconds: 24, frame: 10 },
  'tram-depot-in': { title: 'Tram pulls in to its depot', lead: 10, seconds: 24, frame: 10 },
  'tram-stop': { title: 'Tram calls at a stop', lead: 12, seconds: 30, frame: 2 },
  'bus-turn-right': { title: 'Bus turns right at a junction', lead: 6, seconds: 16, frame: 1 },
  'tram-turn-left': { title: 'Tram turns left at a junction', lead: 6, seconds: 20, frame: 1 },
  'tram-turn-right': { title: 'Tram turns right at a junction', lead: 6, seconds: 20, frame: 1 },
} as const;
type Kind = keyof typeof KINDS;

export interface MotionClip {
  readonly id: string;
  readonly kind: Kind;
  readonly title: string;
  /** Tick the clip starts at, and how long it runs, game seconds. */
  readonly tick: number;
  readonly seconds: number;
  /** Camera: centre and span, metres. */
  readonly x: number;
  readonly y: number;
  readonly span: number;
  /** What it follows: a citizen's car or a bus (by bus id). */
  readonly subject: string;
}

interface Watch {
  kind: Kind;
  at: number;
  subject: string;
  where: () => { x: number; y: number } | undefined;
  points: { x: number; y: number }[];
}

/** The sim's insides the finder reads: not part of its API. */
interface Inside {
  citizens: {
    count: number;
    phase: Uint8Array;
    park: Float32Array;
    space: Int32Array;
    flags: Int32Array;
  };
  transit: {
    buses: {
      count: number;
      id: Int32Array;
      yard: Int32Array;
      dwell: Int32Array;
      depot: Int32Array;
    };
    depots: { id: number; mode?: string }[];
  };
  placeCar(c: number): { x: number; y: number };
}

const DRIVEWAY = 1024;
/** Ticks a bus takes across its depot's yard (the sim's YARD_SECONDS). */
const YARD = tuning.YARD_SECONDS * TICKS_PER_SECOND;

runMain(async (args) => {
  const { values } = withUsage(USAGE, () =>
    parseArgs({
      args,
      options: {
        population: { type: 'string', default: '3000' },
        until: { type: 'string', default: '17:00' },
      },
    }),
  );
  const population = parseInteger('population', values.population, 0, 100_000);
  const until = parseTimeOfDay(values.until);
  if (until === undefined) {
    throw new UserError(`--until must be HH:MM, got "${values.until}"`);
  }

  const setup = new Simulation(TEST_MAPS.grid(), undefined, testMapOptions(population));
  setup.runUntil(Math.round(START_HOUR * TICKS_PER_HOUR));
  for (const command of [...BUS, ...TRAM]) {
    setup.enqueue({ tick: setup.tick, command });
  }
  setup.step();
  const saveTick = setup.tick;
  const save = { city: setup.city, sim: setup.snapshot() };
  const bytes = await writeSave(SAVES + SAVE_NAME, save);
  // Runs on from the save itself, as the game page will.
  const loaded = decodeSave(encodeSave(save));
  const sim = new Simulation(loaded.city, loaded.sim);
  process.stdout.write(`saved ${SAVE_NAME} at ${formatClock(saveTick)} (${String(bytes)} bytes)\n`);

  const inside = sim as unknown as Inside;
  const ctz = inside.citizens;
  const transit = inside.transit;
  const tram = (i: number): boolean =>
    transit.depots.find((d) => d.id === transit.buses.depot[i])?.mode === 'tram';
  /** Per bus id: its heading every half second, newest last, and when it last counted as turning. */
  const headings = new Map<number, number[]>();
  const turnedAt = new Map<number, number>();
  const yardAt = new Map<number, number>();
  const busAt = (id: number) => (): { x: number; y: number } | undefined => {
    const out = sim.output();
    for (let k = 0; k < out.busCount; k++) {
      if (out.busId[k] === id) {
        return { x: out.busX[k] ?? 0, y: out.busY[k] ?? 0 };
      }
    }
    return undefined;
  };
  const carAt = (c: number) => (): { x: number; y: number } | undefined =>
    ctz.phase[c] === Phase.drive ? inside.placeCar(c) : undefined;
  /** Other cars moving near a point. */
  const busy = (x: number, y: number, not: number): number => {
    let n = 0;
    for (let c = 0; c < ctz.count; c++) {
      if (c !== not && ctz.phase[c] === Phase.drive && (ctz.park[c] ?? 0) === 0) {
        const p = inside.placeCar(c);
        n += Math.hypot(p.x - x, p.y - y) < NEAR ? 1 : 0;
      }
    }
    return n;
  };

  const kept = new Map<Kind, Watch[]>();
  const watching: Watch[] = [];
  const done: Watch[] = [];
  const room = (kind: Kind, x: number, y: number): boolean => {
    const list = [...(kept.get(kind) ?? []), ...watching.filter((w) => w.kind === kind)];
    return (
      list.length < PER_KIND &&
      list.every((w) => {
        const p = w.points[0];
        return p === undefined || Math.hypot(p.x - x, p.y - y) > APART;
      })
    );
  };
  const watch = (kind: Kind, subject: string, where: Watch['where'], car = -1): void => {
    const p = where();
    if (sim.tick < saveTick + SETTLE * TICKS_PER_SECOND) {
      return;
    }
    if (p === undefined || !room(kind, p.x, p.y) || (car >= 0 && busy(p.x, p.y, car) > BUSY)) {
      return;
    }
    watching.push({ kind, at: sim.tick, subject, where, points: [p] });
  };

  let prevPark = Float32Array.from(ctz.park);
  let prevYard = Int32Array.from(transit.buses.yard);
  let prevDwell = Int32Array.from(transit.buses.dwell);
  const end = saveTick + Math.round(((until - START_HOUR + 24) % 24) * TICKS_PER_HOUR);
  const full = (): boolean =>
    (Object.keys(KINDS) as Kind[]).every((k) => (kept.get(k)?.length ?? 0) >= PER_KIND);
  while (sim.tick < end && !full()) {
    sim.step();
    for (let c = 0; c < ctz.count; c++) {
      if (ctz.phase[c] !== Phase.drive) {
        continue;
      }
      const was = prevPark[c] ?? 0;
      const park = ctz.park[c] ?? 0;
      // Pulling in: from the lane towards the kerb (one setting off starts in its space, at 1).
      if (was === 0 && park > 0 && park < 1) {
        watch(
          (ctz.space[c] ?? 0) > 0 ? 'car-kerb-in' : 'car-driveway-in',
          `car ${String(c)}`,
          carAt(c),
          c,
        );
      } else if (was >= 1 && park < 1 && park > 0) {
        const kind = ((ctz.flags[c] ?? 0) & DRIVEWAY) !== 0 ? 'car-driveway-out' : 'car-kerb-out';
        watch(kind, `car ${String(c)}`, carAt(c), c);
      }
    }
    const b = transit.buses;
    for (let i = 0; i < b.count; i++) {
      const id = b.id[i] ?? -1;
      const who = tram(i) ? 'tram' : 'bus';
      const yard = b.yard[i] ?? 0;
      const was = prevYard[i] ?? 0;
      // Once it sets off across the yard, after any wait for a gap in the traffic.
      if (was === YARD && yard === YARD - 1) {
        watch(`${who}-depot-out`, `${who} ${String(id)}`, busAt(id));
      } else if (was === -YARD && yard === 1 - YARD) {
        watch(`${who}-depot-in`, `${who} ${String(id)}`, busAt(id));
      } else if ((prevDwell[i] ?? 0) === 0 && (b.dwell[i] ?? 0) > 0 && yard === 0) {
        watch(`${who}-stop`, `${who} ${String(id)}`, busAt(id));
      }
    }
    // Turning at a junction: watched once its heading has swung far enough, the lead showing the way in.
    if (sim.tick % (TICKS_PER_SECOND / 2) === 0) {
      const out = sim.output();
      for (let k = 0; k < out.busCount; k++) {
        const id = out.busId[k] ?? -1;
        const i = b.id.indexOf(id);
        const list = headings.get(id) ?? [];
        list.push(out.busHeading[k] ?? 0);
        if (list.length > TURN_SECONDS * 2 + 1) {
          list.shift();
        }
        headings.set(id, list);
        const first = list[0] ?? 0;
        const last = list.at(-1) ?? 0;
        const swing = Math.atan2(Math.sin(last - first), Math.cos(last - first));
        const again = sim.tick - (turnedAt.get(id) ?? -Infinity) < TURN_AGAIN * TICKS_PER_SECOND;
        if (i >= 0 && (b.yard[i] ?? 0) !== 0) {
          yardAt.set(id, sim.tick);
        }
        const depot = sim.tick - (yardAt.get(id) ?? -Infinity) < AFTER_YARD * TICKS_PER_SECOND;
        if (i >= 0 && (b.yard[i] ?? 0) === 0 && Math.abs(swing) > TURN && !again && !depot) {
          turnedAt.set(id, sim.tick);
          const who = tram(i) ? 'tram' : 'bus';
          // Heading counter-clockwise from east: a left turn adds to it. Kinds not listed (a bus's left turn) aren't kept.
          const kind = `${who}-turn-${swing > 0 ? 'left' : 'right'}`;
          if (kind in KINDS) {
            watch(kind as Kind, `${who} ${String(id)}`, busAt(id));
          }
        }
      }
    }
    prevPark = Float32Array.from(ctz.park);
    prevYard = Int32Array.from(b.yard);
    prevDwell = Int32Array.from(b.dwell);
    // Follows each one through its clip, every half second, to frame it.
    for (let w = watching.length - 1; w >= 0; w--) {
      const one = watching[w];
      if (one === undefined) {
        continue;
      }
      const spec = KINDS[one.kind];
      const age = sim.tick - one.at;
      if (age % (TICKS_PER_SECOND / 2) === 0 && age <= spec.frame * TICKS_PER_SECOND) {
        const p = one.where();
        if (p !== undefined) {
          one.points.push(p);
        }
      }
      if (age >= (spec.seconds - spec.lead) * TICKS_PER_SECOND) {
        watching.splice(w, 1);
        const list = kept.get(one.kind) ?? [];
        if (list.length < PER_KIND) {
          list.push(one);
          kept.set(one.kind, list);
          done.push(one);
        }
      }
    }
  }

  const clips: MotionClip[] = [];
  for (const kind of Object.keys(KINDS) as Kind[]) {
    const spec = KINDS[kind];
    for (const [n, w] of (kept.get(kind) ?? []).entries()) {
      const xs = w.points.map((p) => p.x);
      const ys = w.points.map((p) => p.y);
      const x0 = Math.min(...xs);
      const x1 = Math.max(...xs);
      const y0 = Math.min(...ys);
      const y1 = Math.max(...ys);
      clips.push({
        id: `${kind}-${String(n + 1)}`,
        kind,
        title: spec.title,
        tick: w.at - spec.lead * TICKS_PER_SECOND,
        seconds: spec.seconds,
        x: Math.round((x0 + x1) / 2),
        y: Math.round((y0 + y1) / 2),
        span: Math.round(Math.min(Math.max(30, Math.max(x1 - x0, y1 - y0) + 20), 55)),
        subject: w.subject,
      });
    }
  }
  await writeFile(
    `${SAVES}motion-clips.json`,
    `${JSON.stringify({ save: SAVE_NAME, saveTick, sim: simFingerprint(), clips }, null, 2)}\n`,
  );
  for (const c of clips) {
    process.stdout.write(
      `${c.id.padEnd(20)} ${formatClock(c.tick)}  ${c.subject.padEnd(10)} at ${String(c.x)},${String(c.y)} span ${String(c.span)}\n`,
    );
  }
  const missing = (Object.keys(KINDS) as Kind[]).filter((k) => (kept.get(k)?.length ?? 0) === 0);
  if (missing.length > 0) {
    console.warn(`none found by ${values.until}: ${missing.join(', ')}`);
  }
});
