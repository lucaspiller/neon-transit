// yarn motion-clips [--population N] [--until HH:MM]
// Finds short clips of vehicles pulling in and out on the grid test map, for
// the movement viewer (packages/game/motion.html): cars at the kerb and in
// driveways, buses and trams leaving and entering their depots and calling
// at stops, and people on foot: out of and in to buildings, along the
// pavement, over crossings, waiting at stops and getting on and off. Writes
// saves/motion.json (the map with a bus and a tram line, at 06:00),
// saves/motion-foot.json (the same with another bus line, for the clips on
// foot) and saves/motion-clips.json (when and where each clip is).
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { formatClock, parseTimeOfDay, TICKS_PER_HOUR, TICKS_PER_SECOND } from '@neon-transit/core';
import type { Command, SimOptions } from '@neon-transit/sim';
import {
  AgentKind,
  CitizenFlag,
  decodeSave,
  encodeSave,
  GRID_FOOT_LINES,
  GRID_LINES,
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
/** The same, with walking costing what it does in a real city and GRID_FOOT_LINES: more walk and ride, for the clips on foot. */
const FOOT_SAVE_NAME = 'motion-foot.json';
const START_HOUR = 6;
/** Examples kept of each kind, at different places. */
const PER_KIND = 2;
/** Metres apart two examples of a kind must be. */
const APART = 60;
/** Most other moving cars within NEAR metres of an example, so it isn't lost in a queue. */
const BUSY = 5;
const NEAR = 20;
/** Fewest people waiting at a stop, and getting on or off at a call, worth a clip of them. */
const CROWD = 4;
const RIDERS = 12;
/** Fewest others within NEAR_FOOT metres of someone walking for a busy pavement. */
const BUSY_PAVEMENT = 3;
const NEAR_FOOT = 12;
/** Metres from a bus's or tram's middle to the kerb side its doors open on, where a clip of people getting on and off looks. */
const KERB_SIDE = 3;
/** Seconds between looks for busy pavements and crowds at stops. */
const LOOK_EVERY = 5;
/** The grid's tram loop the other way round, so trams turn right too: traffic keeps right, so that is the tight turn. */
const REVERSE_TRAM: Command[] = [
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
  'foot-door-out': {
    title: 'Someone comes out of a building',
    lead: 2,
    seconds: 14,
    frame: 10,
    foot: true,
  },
  'foot-door-in': {
    title: 'Someone goes in to a building',
    lead: 10,
    seconds: 14,
    frame: 0,
    foot: true,
  },
  'foot-pavement': {
    title: 'People walking along the pavement',
    lead: 0,
    seconds: 16,
    frame: 8,
    foot: true,
  },
  'foot-crossing': {
    title: 'Someone waits at a crossing and crosses',
    lead: 2,
    seconds: 16,
    frame: 12,
    foot: true,
  },
  'foot-stop-wait': {
    title: 'People waiting at a stop',
    lead: 0,
    seconds: 20,
    frame: 0,
    foot: true,
    span: 28,
  },
  'foot-bus-off': {
    title: 'People get off a bus',
    lead: 2,
    seconds: 24,
    frame: 0,
    foot: true,
    span: 28,
  },
  'foot-bus-on': {
    title: 'People get on a bus',
    lead: 4,
    seconds: 30,
    frame: 0,
    foot: true,
    span: 28,
  },
  'foot-tram-off': {
    title: 'People get off a tram',
    lead: 2,
    seconds: 24,
    frame: 0,
    foot: true,
    span: 42,
  },
  'foot-tram-on': {
    title: 'People get on a tram',
    lead: 4,
    seconds: 30,
    frame: 0,
    foot: true,
    span: 42,
  },
} as const satisfies Record<
  string,
  { title: string; lead: number; seconds: number; frame: number; foot?: boolean; span?: number }
>;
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
  /** What it follows: a citizen's car, a bus (by bus id), someone on foot or a stop. */
  readonly subject: string;
  /** The save it plays in, when not the clips file's own. */
  readonly save?: string;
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
    bus: Int32Array;
    wake: Int32Array;
    stop: Int32Array;
    crossing: Int32Array;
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

/**
 * Saves the grid map with its bus and tram lines at START_HOUR as `saveName`,
 * runs on from it till `until` and finds the clips of the kinds on foot
 * (`foot`) or the others.
 */
async function find(
  saveName: string,
  options: SimOptions,
  foot: boolean,
  until: number,
): Promise<{ saveTick: number; clips: MotionClip[]; missing: Kind[] }> {
  const wanted = (Object.keys(KINDS) as Kind[]).filter((k) => 'foot' in KINDS[k] === foot);
  const setup = new Simulation(TEST_MAPS.grid(), undefined, options);
  setup.runUntil(Math.round(START_HOUR * TICKS_PER_HOUR));
  for (const command of foot ? GRID_FOOT_LINES : [...GRID_LINES, ...REVERSE_TRAM]) {
    setup.enqueue({ tick: setup.tick, command });
  }
  setup.step();
  for (const notice of setup.output().notices) {
    console.warn(`${saveName}: ${JSON.stringify(notice)}`);
  }
  const saveTick = setup.tick;
  const save = { city: setup.city, sim: setup.snapshot() };
  const bytes = await writeSave(SAVES + saveName, save);
  // Runs on from the save itself, as the game page will.
  const loaded = decodeSave(encodeSave(save));
  const sim = new Simulation(loaded.city, loaded.sim);
  process.stdout.write(`saved ${saveName} at ${formatClock(saveTick)} (${String(bytes)} bytes)\n`);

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
  /** Beside a bus's or tram's doors: its middle (a tram's is between its cars), moved over to the kerb side where people get on and off. */
  const doorsAt = (id: number) => (): { x: number; y: number } | undefined => {
    const out = output();
    for (let k = 0; k < out.busCount; k++) {
      if (out.busId[k] !== id) {
        continue;
      }
      let x = out.busX[k] ?? 0;
      let y = out.busY[k] ?? 0;
      if (out.busTram[k] === 1) {
        x = 0;
        y = 0;
        for (let car = 0; car < tuning.TRAM_CARS; car++) {
          x += (out.tramCars[4 * (k * tuning.TRAM_CARS + car)] ?? 0) / tuning.TRAM_CARS;
          y += (out.tramCars[4 * (k * tuning.TRAM_CARS + car) + 1] ?? 0) / tuning.TRAM_CARS;
        }
      }
      const heading = out.busHeading[k] ?? 0;
      return { x: x + Math.sin(heading) * KERB_SIDE, y: y - Math.cos(heading) * KERB_SIDE };
    }
    return undefined;
  };
  // The latest drawing, for where people on foot are: made at most once a tick.
  let drawn = sim.output();
  let drawnTick = sim.tick;
  const output = (): typeof drawn => {
    if (drawnTick !== sim.tick) {
      drawn = sim.output(drawn);
      drawnTick = sim.tick;
    }
    return drawn;
  };
  const footAt = (c: number) => (): { x: number; y: number } | undefined => {
    const out = output();
    for (let i = 0; i < out.agentCount; i++) {
      const kind = out.agentKind[i];
      if (out.agentId[i] === c && (kind === AgentKind.walker || kind === AgentKind.waiting)) {
        return { x: out.agentX[i] ?? 0, y: out.agentY[i] ?? 0 };
      }
    }
    return undefined;
  };
  const stopAt = (stop: number) => (): { x: number; y: number } | undefined =>
    output().transit.stops.find((st) => st.id === stop);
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
    if (!wanted.includes(kind)) {
      return;
    }
    const p = where();
    if (sim.tick < saveTick + SETTLE * TICKS_PER_SECOND) {
      return;
    }
    if (p === undefined || !room(kind, p.x, p.y) || (car >= 0 && busy(p.x, p.y, car) > BUSY)) {
      return;
    }
    watching.push({ kind, at: sim.tick, subject, where, points: [p] });
  };

  let prevPhase = Uint8Array.from(ctz.phase);
  let prevCrossing = Int32Array.from(ctz.crossing);
  let prevPark = Float32Array.from(ctz.park);
  let prevYard = Int32Array.from(transit.buses.yard);
  let prevDwell = Int32Array.from(transit.buses.dwell);
  const end = saveTick + Math.round(((until - START_HOUR + 24) % 24) * TICKS_PER_HOUR);
  const full = (): boolean => wanted.every((k) => (kept.get(k)?.length ?? 0) >= PER_KIND);
  while (sim.tick < end && !full()) {
    sim.step();
    for (let c = 0; c < ctz.count; c++) {
      const phase = ctz.phase[c];
      const was = prevPhase[c];
      if (phase === Phase.doorOut && was === Phase.at) {
        watch('foot-door-out', `walker ${String(c)}`, footAt(c));
      } else if (phase === Phase.doorIn && was !== Phase.doorIn) {
        watch('foot-door-in', `walker ${String(c)}`, footAt(c));
      } else if (
        phase === Phase.walk &&
        (prevCrossing[c] ?? 0) === 0 &&
        (ctz.crossing[c] ?? 0) !== 0
      ) {
        watch('foot-crossing', `walker ${String(c)}`, footAt(c));
      }
    }
    if ((sim.tick - saveTick) % (LOOK_EVERY * TICKS_PER_SECOND) === 0) {
      // A pavement busy with walkers, and a crowd waiting at a stop.
      const out = output();
      const waiting = new Map<number, number>();
      for (let i = 0; i < out.agentCount; i++) {
        const c = out.agentId[i] ?? -1;
        if (out.agentKind[i] === AgentKind.waiting && ctz.phase[c] === Phase.wait) {
          const stop = ctz.stop[c] ?? -1;
          waiting.set(stop, (waiting.get(stop) ?? 0) + 1);
        } else if (out.agentKind[i] === AgentKind.walker && ctz.phase[c] === Phase.walk) {
          const x = out.agentX[i] ?? 0;
          const y = out.agentY[i] ?? 0;
          let near = 0;
          for (let j = 0; j < out.agentCount; j++) {
            if (j !== i && out.agentKind[j] === AgentKind.walker) {
              near +=
                Math.hypot((out.agentX[j] ?? 0) - x, (out.agentY[j] ?? 0) - y) < NEAR_FOOT ? 1 : 0;
            }
          }
          if (near >= BUSY_PAVEMENT) {
            watch('foot-pavement', `walker ${String(c)}`, footAt(c));
          }
        }
      }
      for (const [stop, n] of waiting) {
        if (n >= CROWD) {
          watch('foot-stop-wait', `stop ${String(stop)}`, stopAt(stop));
        }
      }
    }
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
        // Those through its doors at this call: getting on, and getting off.
        let on = 0;
        let off = 0;
        for (let c = 0; c < ctz.count; c++) {
          if (ctz.bus[c] === id && (ctz.wake[c] ?? 0) > sim.tick) {
            on += ctz.phase[c] === Phase.ride ? 1 : 0;
            off += ((ctz.flags[c] ?? 0) & CitizenFlag.alighting) !== 0 ? 1 : 0;
          }
        }
        if (off >= RIDERS) {
          watch(`foot-${who}-off`, `${who} ${String(id)}`, doorsAt(id));
        }
        if (on >= RIDERS) {
          watch(`foot-${who}-on`, `${who} ${String(id)}`, doorsAt(id));
        }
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
    prevPhase = Uint8Array.from(ctz.phase);
    prevCrossing = Int32Array.from(ctz.crossing);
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
  for (const kind of wanted) {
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
        // People on foot are small: closer in.
        span: Math.round(
          'foot' in spec
            ? Math.max(
                'span' in spec ? spec.span : 18,
                Math.min(Math.max(x1 - x0, y1 - y0) + 12, 35),
              )
            : Math.min(Math.max(30, Math.max(x1 - x0, y1 - y0) + 20), 55),
        ),
        subject: w.subject,
        ...(foot ? { save: saveName } : {}),
      });
    }
  }
  return { saveTick, clips, missing: wanted.filter((k) => (kept.get(k)?.length ?? 0) === 0) };
}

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

  const vehicles = await find(SAVE_NAME, testMapOptions(population), false, until);
  const onFoot = await find(FOOT_SAVE_NAME, { population }, true, until);
  const clips = [...vehicles.clips, ...onFoot.clips];
  const saveTick = vehicles.saveTick;
  await writeFile(
    `${SAVES}motion-clips.json`,
    `${JSON.stringify({ save: SAVE_NAME, saveTick, sim: simFingerprint(), clips }, null, 2)}\n`,
  );
  for (const c of clips) {
    process.stdout.write(
      `${c.id.padEnd(20)} ${formatClock(c.tick)}  ${c.subject.padEnd(10)} at ${String(c.x)},${String(c.y)} span ${String(c.span)}\n`,
    );
  }
  const missing = [...vehicles.missing, ...onFoot.missing];
  if (missing.length > 0) {
    console.warn(`none found by ${values.until}: ${missing.join(', ')}`);
  }
});
