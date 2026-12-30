/**
 * Where people getting on and off buses and trams are drawn. Getting on,
 * they walk from their spot in the crowd to the door nearest them, wait
 * their turn just outside it and step in when the simulation has them
 * through it. Getting off, they step out of a door and walk off from there.
 * Drawing only, like waiting.ts: nothing here feeds back into the
 * simulation, and none of it is saved.
 */
import type { BusOutput } from './bus-network.ts';
import { DWELL_PER_PASSENGER, TRAM_CARS } from './tuning.ts';
import { hash } from './waiting.ts';

/** Half the drawn bus's and tram's width, metres (render-3d's BUS_WIDTH and TRAM_WIDTH). */
const BUS_HALF_WIDTH = 2.55 / 2;
const TRAM_HALF_WIDTH = 2.65 / 2;
/** A bus's doors, metres ahead of its middle: the drawn bus (render-3d's, seed 11) has two. A tram has one in the middle of each car. */
const BUS_DOOR_AHEAD = [4.4, -0.6] as const;
/** Metres out from the side: a door's step, and from it the front of the crowd waiting to get on. */
const STEP_OUT = 0.3;
const QUEUE_OUT = 1;
/** How the crowd at a door spreads: metres further out by the square root of how many are ahead, and radians either side of straight out. */
const CROWD = 0.6;
const FAN = 1.1;
/** Seconds stepping up through the door. */
const STEP_IN = 0.5;
/** Metres further a door seems for each person already headed to it: enough to send a crowd standing by one door down to the others. */
const QUEUE_METRES = 2;
/** Metres a second they walk up to the door, unless they must hurry to be on before it shuts. */
const WALK = 1.3;

/** A door: its step, and the way out from the side (unit). */
export interface Door {
  x: number;
  y: number;
  ox: number;
  oy: number;
}

export interface Drawn {
  x: number;
  y: number;
  heading: number;
}

export class Doorways {
  /** Per bus id on the street this frame: its doors. */
  private readonly doors = new Map<number, Door[]>();
  /** Per bus id: how many have stepped off it, to share them out between the doors. */
  private readonly turns = new Map<number, number>();
  /** Per bus id: how many have headed for each of its doors to get on. */
  private readonly queues = new Map<number, number[]>();
  /** Per citizen: the bus they were last seen on or getting on (-1 none), its door and where and when they set off to it. */
  private bus = new Int32Array(0);
  private door = new Int8Array(0);
  private fromX = new Float32Array(0);
  private fromY = new Float32Array(0);
  private fromT = new Float64Array(0);

  /** Makes room for `count` citizens, and takes where the buses are this frame. */
  frame(count: number, out: BusOutput): void {
    if (this.bus.length < count) {
      const n = Math.max(count, Math.ceil(this.bus.length * 1.5));
      const from = this.bus.length;
      const grow = <T extends Int32Array | Int8Array | Float32Array | Float64Array>(
        a: T,
        make: (n: number) => T,
      ): T => {
        const b = make(n);
        b.set(a);
        return b;
      };
      this.bus = grow(this.bus, (k) => new Int32Array(k));
      this.bus.fill(-1, from);
      this.door = grow(this.door, (k) => new Int8Array(k));
      this.fromX = grow(this.fromX, (k) => new Float32Array(k));
      this.fromY = grow(this.fromY, (k) => new Float32Array(k));
      this.fromT = grow(this.fromT, (k) => new Float64Array(k));
    }
    this.doors.clear();
    for (let k = 0; k < out.busCount; k++) {
      if ((out.busDwelling[k] ?? 0) === 0) {
        continue;
      }
      const doors: Door[] = [];
      const door = (x: number, y: number, heading: number, half: number, ahead: number): void => {
        const ax = Math.cos(heading);
        const ay = Math.sin(heading);
        // Doors are on the right: (ay, -ax).
        doors.push({
          x: x + ax * ahead + ay * (half + STEP_OUT),
          y: y + ay * ahead - ax * (half + STEP_OUT),
          ox: ay,
          oy: -ax,
        });
      };
      if ((out.busTram[k] ?? 0) === 1) {
        for (let car = 0; car < TRAM_CARS; car++) {
          const o = 4 * (k * TRAM_CARS + car);
          const t = out.tramCars;
          door(t[o] ?? 0, t[o + 1] ?? 0, t[o + 3] ?? 0, TRAM_HALF_WIDTH, 0);
        }
      } else {
        for (const ahead of BUS_DOOR_AHEAD) {
          door(out.busX[k] ?? 0, out.busY[k] ?? 0, out.busHeading[k] ?? 0, BUS_HALF_WIDTH, ahead);
        }
      }
      this.doors.set(out.busId[k] ?? -1, doors);
    }
    for (const id of this.turns.keys()) {
      if (!this.doors.has(id)) {
        this.turns.delete(id);
      }
    }
    for (const id of this.queues.keys()) {
      if (!this.doors.has(id)) {
        this.queues.delete(id);
      }
    }
  }

  /** Citizen c is on bus `bus`, out of sight. */
  aboard(c: number, bus: number): void {
    this.bus[c] = bus;
  }

  /** Citizen c isn't on or by a bus. */
  clear(c: number): void {
    this.bus[c] = -1;
  }

  /**
   * Citizen c, just off the bus they were on: the step of the door they
   * come out of (the next in turn) and the way out from the side, or
   * undefined when they weren't on one that is standing at a stop.
   */
  off(c: number): Door | undefined {
    const bus = this.bus[c] ?? -1;
    if (bus < 0) {
      return undefined;
    }
    this.bus[c] = -1;
    const doors = this.doors.get(bus);
    if (doors === undefined) {
      return undefined;
    }
    const turn = this.turns.get(bus) ?? 0;
    this.turns.set(bus, turn + 1);
    const door = doors[turn % doors.length];
    return door;
  }

  /**
   * Citizen c getting on bus `bus`, through its door at `enter` (seconds),
   * at `now`: from where they stood (`from`, when known), to just outside
   * the door nearest them, and up through it. Undefined once they're on,
   * or when the bus isn't standing at a stop.
   */
  boarding(
    c: number,
    bus: number,
    enter: number,
    now: number,
    from: { x: number; y: number } | undefined,
  ): Drawn | undefined {
    const doors = this.doors.get(bus);
    if (doors === undefined || now >= enter) {
      this.bus[c] = bus;
      return undefined;
    }
    if (this.bus[c] !== bus) {
      // Just got on: off to the door nearest them.
      this.bus[c] = bus;
      // The nearest door, counting the people already headed for each as a little further.
      const queued = this.queues.get(bus) ?? doors.map(() => 0);
      this.queues.set(bus, queued);
      let pick = 0;
      let best = Infinity;
      doors.forEach((d, i) => {
        const metres =
          (from === undefined ? 0 : Math.hypot(d.x - from.x, d.y - from.y)) +
          (queued[i] ?? 0) * QUEUE_METRES;
        if (metres < best) {
          best = metres;
          pick = i;
        }
      });
      queued[pick] = (queued[pick] ?? 0) + 1;
      const door = doors[pick];
      this.door[c] = pick;
      this.fromX[c] = from?.x ?? (door === undefined ? 0 : door.x + door.ox * QUEUE_OUT);
      this.fromY[c] = from?.y ?? (door === undefined ? 0 : door.y + door.oy * QUEUE_OUT);
      this.fromT[c] = now;
    }
    const door = doors[this.door[c] ?? 0] ?? doors[0];
    if (door === undefined) {
      return undefined;
    }
    // Their place in the crowd at the door: further out the more are still to go in ahead of them,
    // fanned round it, so the crowd closes up on the door as it goes in.
    const ahead = Math.max(0, enter - STEP_IN - now) / (DWELL_PER_PASSENGER * doors.length);
    const out = QUEUE_OUT + CROWD * Math.sqrt(ahead);
    const angle = (hash(c, 30) - 0.5) * 2 * FAN;
    const ux = door.ox * Math.cos(angle) - door.oy * Math.sin(angle);
    const uy = door.oy * Math.cos(angle) + door.ox * Math.sin(angle);
    const qx = door.x + ux * out;
    const qy = door.y + uy * out;
    const sx = this.fromX[c] ?? qx;
    const sy = this.fromY[c] ?? qy;
    const t0 = this.fromT[c] ?? now;
    const stepIn = enter - STEP_IN;
    const metres = Math.hypot(qx - sx, qy - sy);
    const there = Math.min(t0 + metres / WALK, stepIn);
    if (now < there && there > t0) {
      const f = (now - t0) / (there - t0);
      return {
        x: sx + (qx - sx) * f,
        y: sy + (qy - sy) * f,
        heading: Math.atan2(qy - sy, qx - sx),
      };
    }
    const facing = Math.atan2(-door.oy, -door.ox);
    if (now < stepIn) {
      return { x: qx, y: qy, heading: facing };
    }
    const f = Math.min((now - stepIn) / STEP_IN, 1);
    return { x: qx + (door.x - qx) * f, y: qy + (door.y - qy) * f, heading: facing };
  }
}
