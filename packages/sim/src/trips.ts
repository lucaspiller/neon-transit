import { DRIVEWAY_RETRY, seconds, segmentDistance } from './sim-shared.ts';
import { nextFloat } from '@neon-transit/core';
import { directWalkSeconds, journeyCosts, modeShares } from './choice.ts';
import { Activity, CitizenFlag, Mode, Phase } from './citizens.ts';
import { Space } from './parking.ts';
import type { StopState } from './transit.ts';
import { CAR_WALK, FACING_AWAY, PULL_OUT_LENGTH } from './tuning.ts';
import type { RoadNetwork } from './network.ts';
import type { Simulation } from './simulation.ts';
import type { Zones } from './zones.ts';

/** Per directed edge, metres into its lane each lot in front of it wants its driveway at (level with it). */
export function lotDriveways(zones: Zones, net: RoadNetwork): number[][] {
  const lanes = net.lanes;
  const want: number[][] = Array.from({ length: 2 * net.edgeCount }, () => []);
  for (let lot = 0; lot < zones.lotX.length; lot++) {
    const front = zones.frontState[lot] ?? -1;
    if (front < 0) {
      continue;
    }
    const d0 = front >> 1;
    const along = zones.frontAlong[lot] ?? 0;
    for (const d of [d0, d0 ^ 1]) {
      if (lanes.lanes(d) > 0) {
        want[d]?.push((d === d0 ? along : net.lengthOf(d0) - along) - (lanes.laneFromNode[d] ?? 0));
      }
    }
  }
  return want;
}

/** A citizen's day: when they wake, where they set off to, and how they reach the street, the car, the door and the zone. */
export class Trips {
  private readonly w: Simulation;

  constructor(w: Simulation) {
    this.w = w;
  }

  wake(c: number): void {
    const ctz = this.w.citizens;
    switch (ctz.phase[c] ?? Phase.at) {
      case Phase.at:
        this.startTrip(c);
        return;
      case Phase.doorOut:
        this.reachStreet(c);
        return;
      case Phase.doorIn:
        this.arrive(c);
        return;
      case Phase.wait:
        this.w.transit.giveUpWaiting(c);
        return;
    }
  }

  schedule(c: number, tick: number): void {
    const at = Math.max(tick, this.w.tickNow + 1);
    this.w.citizens.wake[c] = at;
    this.w.wakes.push(at, c);
  }

  startTrip(c: number): void {
    const ctz = this.w.citizens;
    const zones = this.w.zones;
    const origin = ctz.lot[c] ?? 0;
    const dest = ctz.dest[c] ?? 0;
    if (origin === dest) {
      // Nothing to do today: stay and plan again.
      ctz.activity[c] = ctz.purpose[c] ?? Activity.home;
      this.w.planner.plan(c, this.w.tickNow);
      this.schedule(c, ctz.wake[c] ?? 0);
      return;
    }
    const oz = zones.lotZone[origin] ?? 0;
    const dz = zones.lotZone[dest] ?? 0;
    this.w.stats.tripsStarted++;
    this.w.demandOut[oz] = (this.w.demandOut[oz] ?? 0) + 1;
    this.w.demandIn[dz] = (this.w.demandIn[dz] ?? 0) + 1;
    ctz.tripStart[c] = this.w.tickNow;
    ctz.legStart[c] = this.w.tickNow;
    ctz.flags[c] = 0;
    ctz.wait[c] = 0;
    ctz.hold[c] = 0;
    ctz.edge[c] = -1;
    const walkStreets =
      (zones.frontState[origin] ?? -1) >= 0 && (zones.frontState[dest] ?? -1) >= 0;
    if (oz === dz && !walkStreets) {
      ctz.mode[c] = Mode.walk;
      ctz.flags[c] = CitizenFlag.direct;
      ctz.phase[c] = Phase.doorIn;
      this.w.stats.walkTrips++;
      this.schedule(c, this.w.tickNow + seconds(directWalkSeconds(zones, origin, dest)));
      return;
    }
    if (oz === dz) {
      // In one zone: a walk, along the streets.
      ctz.mode[c] = Mode.walk;
      this.w.stats.walkTrips++;
    } else {
      const [, drive, bus] = modeShares(
        journeyCosts(this.w.routes, zones, origin, dest, this.w.walkCost, ctz.drives[c] === 1),
      );
      const pick = nextFloat(this.w.rng);
      ctz.mode[c] = pick < drive ? Mode.drive : pick < drive + bus ? Mode.bus : Mode.walk;
      if (ctz.mode[c] === Mode.drive) {
        this.w.stats.driveTrips++;
      } else if (ctz.mode[c] === Mode.walk) {
        this.w.stats.walkTrips++;
      }
    }
    ctz.phase[c] = Phase.doorOut;
    ctz.node[c] = zones.lotNode[origin] ?? 0;
    const drive = ctz.mode[c] === Mode.drive;
    const space = drive ? this.findCar(c) : -1;
    const out = drive && space < 0 ? this.drivewayOut(c) : -1;
    if (out >= 0) {
      // Out to a car brought round from the lot, at the kerb in front.
      this.w.stats.carsSpawned++;
      ctz.space[c] = 0;
      ctz.edge[c] = out;
      ctz.flags[c] = CitizenFlag.byCar | CitizenFlag.driveway;
      // A car of their own out of the lot: a look nobody parked has yet, as like as not.
      ctz.car[c] = this.newLook(c);
      this.schedule(c, this.w.tickNow + seconds(this.w.walkPaths.doorLegSeconds(c)));
      return;
    }
    if (space >= 0) {
      // Out to a car at the kerb nearby, parked or there for them.
      const p = this.w.parking;
      p.set(space, Space.claimed);
      ctz.space[c] = space + 1;
      ctz.edge[c] = p.edge[space] ?? 0;
      ctz.along[c] = p.along[space] ?? 0;
      ctz.flags[c] = CitizenFlag.byCar;
      this.schedule(c, this.w.tickNow + seconds(this.w.walkPaths.doorLegSeconds(c)));
      return;
    }
    // Out onto the pavement in front; drivers walk along it to their car at its end.
    const front = zones.frontState[origin] ?? -1;
    if (
      front >= 0 &&
      (!drive || this.w.network.drivable[this.w.network.head[front >> 1] ?? 0] === 1)
    ) {
      ctz.flags[c] = drive ? CitizenFlag.frontDoor | CitizenFlag.toCar : CitizenFlag.frontDoor;
      this.schedule(c, this.w.tickNow + seconds(this.w.walkPaths.doorLegSeconds(c)));
    } else {
      this.schedule(c, this.w.tickNow + seconds(zones.lotDoor[origin] ?? 0));
    }
  }

  reachStreet(c: number): void {
    const ctz = this.w.citizens;
    if (((ctz.flags[c] ?? 0) & CitizenFlag.byCar) !== 0) {
      // In the car at the kerb: it pulls out once there's a gap (see kerbStep).
      if (((ctz.flags[c] ?? 0) & CitizenFlag.driveway) !== 0) {
        const i = this.w.driving.drivewayAt(ctz.edge[c] ?? 0, ctz.along[c] ?? 0);
        if ((this.w.drivewayBusy[i] ?? 0) > 0) {
          // Someone else's car is coming out of the driveway: waits for it.
          this.schedule(c, this.w.tickNow + seconds(DRIVEWAY_RETRY));
          return;
        }
        this.w.drivewayBusy[i] = 1;
        ctz.driveway[c] = i + 1;
      }
      if ((ctz.space[c] ?? 0) > 0) {
        this.w.parking.set((ctz.space[c] ?? 0) - 1, Space.held);
        ctz.car[c] = this.w.parking.look[(ctz.space[c] ?? 0) - 1] ?? 0;
      }
      const lanes = this.w.network.lanes;
      const e = ctz.edge[c] ?? 0;
      const rank = Math.max(0, lanes.lanes(e) - 1);
      ctz.flags[c] = (ctz.flags[c] ?? 0) & CitizenFlag.driveway;
      ctz.phase[c] = Phase.drive;
      ctz.from[c] = -1;
      ctz.fromLane[c] = 0;
      ctz.speed[c] = 0;
      ctz.lane[c] = rank;
      ctz.laneTo[c] = rank;
      ctz.laneShift[c] = 0;
      ctz.park[c] = 1;
      ctz.goal[c] = 0;
      ctz.wait[c] = 0;
      return;
    }
    const oz = this.w.zones.lotZone[ctz.lot[c] ?? 0] ?? 0;
    ctz.edge[c] = -1;
    ctz.along[c] = 0;
    if (ctz.mode[c] === Mode.drive && ((ctz.flags[c] ?? 0) & CitizenFlag.toCar) === 0) {
      this.takeCar(c, oz);
      ctz.phase[c] = Phase.drive;
      return;
    }
    ctz.phase[c] = Phase.walk;
    if (((ctz.flags[c] ?? 0) & CitizenFlag.frontDoor) !== 0) {
      // On the pavement in front of the lot, heading for its node.
      // Where the door leg ended (see doorLeg).
      const start = this.w.walkPaths.setOffFront(c);
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.frontDoor;
      this.w.kerbEdge[c] = -1;
      this.w.walkPaths.setWalking(c, start.state, start.along);
    }
    if (ctz.mode[c] === Mode.bus && !this.w.transit.startWalkToStop(c)) {
      // The bus way went in a rebuild since the choice: walk it.
      ctz.mode[c] = Mode.walk;
      this.w.stats.walkTrips++;
    }
  }

  /** At the pavement in front of the destination: walk in to the door. */
  reachDoor(c: number): void {
    const ctz = this.w.citizens;
    this.w.pedestrians.holdCrossing(c, 0);
    // Keeps the edge and where they are on it, where the door leg is drawn from: along the
    // pavement to in front of the door (someone off a bus there may be past it), then in.
    ctz.phase[c] = Phase.doorIn;
    ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.frontDoor;
    ctz.legStart[c] = this.w.tickNow;
    this.schedule(c, this.w.tickNow + seconds(this.w.walkPaths.doorLegSeconds(c)));
  }

  /** Off the street at the first node in the destination zone: park if driving, then walk to the door. */
  reachZoneNode(c: number): void {
    const ctz = this.w.citizens;
    const dest = ctz.dest[c] ?? 0;
    if (ctz.phase[c] === Phase.drive) {
      this.letGoOfSpace(c);
      this.parkCar(c, this.w.zones.lotZone[dest] ?? 0);
      if ((this.w.zones.frontState[dest] ?? -1) >= 0) {
        // Parked: on foot along the pavements to the one in front of the door.
        ctz.phase[c] = Phase.walk;
        ctz.edge[c] = -1;
        ctz.along[c] = 0;
        ctz.side[c] = 1;
        this.w.kerbEdge[c] = -1;
        return;
      }
    }
    ctz.phase[c] = Phase.doorIn;
    ctz.edge[c] = -1;
    ctz.legStart[c] = this.w.tickNow;
    const door = this.w.zones.doorSeconds(ctz.node[c] ?? 0, dest, this.w.network);
    this.schedule(c, this.w.tickNow + seconds(door));
  }

  arrive(c: number): void {
    const ctz = this.w.citizens;
    if (((ctz.flags[c] ?? 0) & CitizenFlag.gaveUp) === 0) {
      this.w.stats.tripsDone++;
      this.w.stats.journeyTicks += this.w.tickNow - (ctz.tripStart[c] ?? this.w.tickNow);
    }
    ctz.lot[c] = ctz.dest[c] ?? 0;
    ctz.activity[c] = ctz.purpose[c] ?? Activity.home;
    ctz.phase[c] = Phase.at;
    ctz.flags[c] = 0;
    ctz.space[c] = 0;
    ctz.goal[c] = 0;
    ctz.park[c] = 0;
    ctz.aim[c] = 0;
    this.w.planner.plan(c, this.w.tickNow);
    this.schedule(c, ctz.wake[c] ?? 0);
  }

  /** Off-street (no space by the door to walk to): a parked car in the zone if there is one goes; otherwise one appears. */
  takeCar(c: number, zone: number): void {
    const p = this.w.parking;
    const ctz = this.w.citizens;
    for (const e of this.w.zones.kerbEdges[zone] ?? []) {
      for (let i = p.start[2 * e] ?? 0; i < (p.start[2 * e + 2] ?? 0); i++) {
        if (p.state[i] === Space.parked) {
          p.set(i, Space.empty);
          // Drives off in that car, so it looks the same moving.
          ctz.car[c] = p.look[i] ?? 0;
          return;
        }
      }
    }
    this.w.stats.carsSpawned++;
    ctz.car[c] = this.newLook(c);
  }

  /** A look for a car that wasn't parked anywhere: as like as not one nobody has yet. */
  private newLook(c: number): number {
    return (Math.imul(c + 1, 0x9e3779b1) ^ this.w.tickNow) & 0x7fffffff;
  }

  /** A free space in the zone if there is one; otherwise the car goes off-street and is gone. */
  parkCar(c: number, zone: number): void {
    if (!this.tryPark(c, zone, -1)) {
      this.w.stats.carsDespawned++;
    }
  }

  /** Takes a free kerb space on the given street, else anywhere in the zone. */
  tryPark(c: number, zone: number, street: number): boolean {
    const p = this.w.parking;
    const free = (e: number): boolean => {
      for (let i = p.start[2 * e] ?? 0; i < (p.start[2 * e + 2] ?? 0); i++) {
        if (p.state[i] === Space.empty) {
          p.set(i, Space.parked);
          p.look[i] = this.w.citizens.car[c] ?? 0;
          return true;
        }
      }
      return false;
    };
    if (street >= 0 && free(street)) {
      return true;
    }
    for (const e of this.w.zones.kerbEdges[zone] ?? []) {
      if (free(e)) {
        return true;
      }
    }
    return false;
  }

  /**
   * A car for citizen c setting off from their lot: the parked one nearest
   * their door within CAR_WALK (one facing away from where they're going
   * counts as further), else a free space nearest the door within CAR_WALK,
   * where one appears for them. Returns the space, -1 for none.
   */
  findCar(c: number): number {
    const ctz = this.w.citizens;
    const zones = this.w.zones;
    const net = this.w.network;
    const p = this.w.parking;
    const lot = ctz.lot[c] ?? 0;
    const lx = zones.lotX[lot] ?? 0;
    const ly = zones.lotY[lot] ?? 0;
    const dz = zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
    const after = this.w.routes.driveAfter;
    const base = dz * 2 * net.edgeCount;
    let car = -1;
    let carCost = CAR_WALK;
    let free = -1;
    let freeCost = CAR_WALK;
    // Only along the lot's own pavement: no one crosses the road to a car.
    const kerb = this.w.walkPaths.frontKerb(lot);
    p.near(lx, ly, CAR_WALK, (i) => {
      const state = p.state[i];
      if ((state !== Space.parked && state !== Space.empty) || (kerb >= 0 && p.edge[i] !== kerb)) {
        return;
      }
      const walk = Math.hypot((p.doorX[i] ?? 0) - lx, (p.doorY[i] ?? 0) - ly);
      if (state === Space.empty) {
        if (walk < freeCost) {
          free = i;
          freeCost = walk;
        }
        return;
      }
      const d = p.edge[i] ?? 0;
      // Facing away: on from the end it points at is longer than on from the other.
      const away = (after[base + d] ?? 0) > (after[base + (d ^ 1)] ?? 0);
      const cost = walk + (away ? FACING_AWAY : 0);
      if (cost < carCost) {
        car = i;
        carCost = cost;
      }
    });
    if (car >= 0) {
      return car;
    }
    if (free >= 0) {
      this.w.stats.carsSpawned++;
    }
    return free;
  }

  /** Per directed edge, metres into its lane each lot in front of it wants its driveway at (level with it). */
  lotDriveways(): number[][] {
    return lotDriveways(this.w.zones, this.w.network);
  }

  /**
   * No car or space within CAR_WALK of citizen c's lot: one comes out of the
   * lot's driveway (a gap in the parked cars) onto the street in front, the
   * way that heads for the destination. Returns the directed edge (`ctz.along` set), -1 for none.
   */
  drivewayOut(c: number): number {
    const ctz = this.w.citizens;
    const zones = this.w.zones;
    const net = this.w.network;
    const lot = ctz.lot[c] ?? 0;
    const front = zones.frontState[lot] ?? -1;
    if (front < 0) {
      return -1;
    }
    const d0 = front >> 1;
    const along0 = zones.frontAlong[lot] ?? 0;
    const base = (zones.lotZone[ctz.dest[c] ?? 0] ?? 0) * 2 * net.edgeCount;
    const after = this.w.routes.driveAfter;
    let best = -1;
    let bestCost = Infinity;
    for (const d of [d0, d0 ^ 1]) {
      const near =
        (d === d0 ? along0 : net.lengthOf(d0) - along0) - (net.lanes.laneFromNode[d] ?? 0);
      const i = this.w.parking.drivewayNear(d, near);
      const cost = after[base + d] ?? Infinity;
      if (i >= 0 && (best < 0 || cost < bestCost)) {
        best = d;
        bestCost = cost;
        ctz.along[c] = this.w.parking.driveway[i] ?? 0;
      }
    }
    return best;
  }

  /** Lets go of the space citizen c holds for their car (pulling in, or still in it at the kerb). */
  letGoOfSpace(c: number): void {
    const ctz = this.w.citizens;
    const space = (ctz.space[c] ?? 0) - 1;
    if (space >= 0 && this.w.parking.state[space] === Space.held) {
      // One parking never got there, one pulling out is on its way; one still at the kerb leaves the car where it is.
      const kerb = (ctz.goal[c] ?? 0) === 0 && (ctz.park[c] ?? 0) >= 1;
      this.w.parking.set(space, kerb ? Space.parked : Space.empty);
    }
    // Still pulling out of a driveway (see driveStep): it won't finish now, so the next car may come.
    const park = Math.min(ctz.park[c] ?? 0, 1);
    this.w.driving.leaveDriveway(
      c,
      ctz.edge[c] ?? 0,
      (ctz.along[c] ?? 0) - PULL_OUT_LENGTH * (1 - park),
    );
    ctz.space[c] = 0;
    ctz.goal[c] = 0;
    ctz.park[c] = 0;
  }

  /**
   * Someone off a bus at a stop: on the pavement there, headed for the
   * stop's node (where the route table has them walk on from), stepping out
   * of the door at tick `off`.
   */
  walkFrom(c: number, stop: StopState, off: number): void {
    const ctz = this.w.citizens;
    const net = this.w.network;
    const bus = ctz.bus[c] ?? -1;
    // The stop's node is the nearer end: back along 2e (to its tail) or on along it.
    const back = stop.t < 0.5;
    const d = 2 * stop.edge + (back ? 1 : 0);
    this.walkOn(c, net.head[d] ?? 0);
    ctz.edge[c] = d;
    ctz.along[c] = (back ? 1 - stop.t : stop.t) * net.lengthOf(d);
    ctz.side[c] = back ? -stop.side : stop.side;
    if (off > this.w.tickNow) {
      ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.alighting;
      ctz.bus[c] = bus;
      ctz.wake[c] = off;
    }
  }

  /** Someone leaving the bus network on foot from a street node, for their destination. */
  walkOn(c: number, node: number): void {
    const ctz = this.w.citizens;
    ctz.phase[c] = Phase.walk;
    ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.toStop;
    ctz.node[c] = node;
    ctz.edge[c] = -1;
    ctz.along[c] = 0;
    ctz.bus[c] = -1;
    ctz.wake[c] = -1;
  }

  nearestCarEdge(px: number, py: number): number {
    const net = this.w.network;
    let best = -1;
    let bestD = Infinity;
    for (let e = 0; e < net.edgeCount; e++) {
      if ((net.carSpeed[2 * e] ?? 0) === 0) {
        continue;
      }
      const a = net.tail[2 * e] ?? 0;
      const b = net.head[2 * e] ?? 0;
      const d = segmentDistance(px, py, net.x(a), net.y(a), net.x(b), net.y(b));
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  }
}
