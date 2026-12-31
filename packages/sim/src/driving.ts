import {
  AIM_CACHE_BYTES,
  AIM_REACH,
  CARS_NEAR_SLACK,
  MIN_BACK_IN,
  PASSED_GOAL,
  PULL_IN_BRAKE,
  seconds,
  segmentDistance,
} from './sim-shared.ts';
import type { AimSearch } from './sim-shared.ts';
import {
  PortableMath,
  SECONDS_PER_TICK,
  TICKS_PER_HOUR,
  TICKS_PER_SECOND,
} from '@neon-transit/core';
import { CitizenFlag, Phase } from './citizens.ts';
import { MinHeap } from './heap.ts';
import { Space } from './parking.ts';
import type { Connector } from './lanes.ts';
import { Held, MAX_AHEAD, PICK_LANE, SHORT_STREET, VehicleKind } from './traffic.ts';
import {
  CAR_BODY,
  CAR_WALK,
  CREEP_SPEED,
  DRIVE_MEMORY_HOURS,
  DRIVE_SAMPLE_WEIGHT,
  GIVE_UP_WAIT,
  PARK_NEAR,
  PARK_PAST,
  PARK_SEARCH,
  PARK_WAIT,
  PULL_OUT_LENGTH,
  PULL_SECONDS,
  REVERSE_SECONDS,
  SIT_SECONDS,
  STOPPED_SPEED,
  YARD_LOOK,
} from './tuning.ts';
import { firstDrive } from './router.ts';
import { walkState } from './walk-routes.ts';
import { DRIVEWAY_TURN, clampLane, smooth } from './sim-output.ts';
import type { Simulation } from './simulation.ts';

/** Citizens driving and parking: finding a way, joining traffic, looking for and pulling into a space, pulling out. */
export class Driving {
  private readonly w: Simulation;

  constructor(w: Simulation) {
    this.w = w;
  }

  /**
   * Per street aimed at, its search (see toAim), most recently used last;
   * for the route build `aimRoutes`.
   */
  readonly aimDist = new Map<number, AimSearch>();

  aimRoutes = -1;

  /** Per directed edge, how many drivers aim to park on it (see aimForSpace); counted afresh each tick it's needed. */
  aimers = new Int32Array(0);

  aimersTick = -1;

  /** Citizen c's way on from the end of directed edge e, through any streets too short to move over on, into the way* cache. */
  findWay(c: number, e: number): void {
    const net = this.w.network;
    const next = this.wayOn(c, e);
    let count = 0;
    let at = next;
    while (at >= 0 && count < MAX_AHEAD) {
      const after = this.wayOn(c, at);
      if (after < 0) {
        break;
      }
      this.w.plans.after[c * MAX_AHEAD + count++] = after;
      if (net.lanes.laneLength(after) >= SHORT_STREET) {
        break;
      }
      at = after;
    }
    this.w.plans.edge[c] = e;
    this.w.plans.dest[c] = this.w.citizens.dest[c] ?? 0;
    this.w.plans.routes[c] = this.w.routesBuilt;
    this.w.plans.next[c] = next;
    this.w.plans.count[c] = count;
    if (next >= 0) {
      this.w.plans.mask[c] = this.w.traffic.routeMasks(
        e,
        next,
        this.w.plans.after.subarray(c * MAX_AHEAD),
        count,
      );
      this.w.plans.want[c] = this.w.traffic.routeWant;
    } else {
      this.w.plans.mask[c] = 0;
      this.w.plans.want[c] = 0;
    }
  }

  /** Citizen c's car into traffic; returns its slot. */
  addCar(c: number): number {
    const ctz = this.w.citizens;
    const e = ctz.edge[c] ?? 0;
    const spec = this.w.traffic.spec;
    if (!this.w.plans.holds(c, e, ctz.dest[c] ?? 0, this.w.routesBuilt)) {
      this.findWay(c, e);
    }
    const next = this.w.plans.next[c] ?? -1;
    if ((ctz.goal[c] ?? 0) === 0 && (ctz.park[c] ?? 0) === 0 && ctz.looked[c] !== e + 1) {
      ctz.looked[c] = e + 1;
      this.lookForSpace(c, e, next < 0);
    }
    const goal = ctz.goal[c] ?? 0;
    spec.owner = c;
    spec.dest = this.driveZone(c);
    spec.kind = VehicleKind.car;
    spec.edge = e;
    spec.along = ctz.along[c] ?? 0;
    spec.speed = ctz.speed[c] ?? 0;
    spec.lane = ctz.lane[c] ?? -1;
    spec.laneTo = ctz.laneTo[c] ?? -1;
    spec.shift = ctz.laneShift[c] ?? 0;
    spec.from = ctz.from[c] ?? -1;
    spec.fromLane = ctz.fromLane[c] ?? 0;
    spec.body = CAR_BODY;
    spec.top = Infinity;
    spec.next = next;
    const count = this.w.plans.count[c] ?? 0;
    for (let k = 0; k < count; k++) {
      spec.after[k] = this.w.plans.after[c * MAX_AHEAD + k] ?? -1;
    }
    spec.afterCount = count;
    spec.nextLane = PICK_LANE;
    spec.connector = 0;
    spec.fromConnector = 0;
    spec.mask = this.w.plans.mask[c] ?? 0;
    spec.nextMask = this.w.plans.want[c] ?? 0;
    spec.stop = goal > 0 ? goal : Infinity;
    spec.waited = (ctz.wait[c] ?? 0) * SECONDS_PER_TICK;
    spec.reroute = true;
    spec.keepRight = goal > 0;
    spec.fixed = false;
    return this.w.traffic.add();
  }

  /**
   * The directed edge citizen c drives on after e. Routes go by the turns
   * cars can make, so they say to go back the way the car came only at a dead
   * end; aiming at a street in its zone (see routeOn) they can, and then it's
   * the best other way on, unless there's none.
   */
  wayOn(c: number, e: number): number {
    const net = this.w.network;
    const node = net.head[e] ?? 0;
    const aim = (this.w.citizens.aim[c] ?? 0) - 1;
    if (aim >= 0) {
      // Near the street it aims to park on: the quickest way onto it by the turns there are.
      const best = this.aimBest(this.toAim(aim), e, node);
      if (best >= 0) {
        return best;
      }
    }
    const way = this.routeOn(c, node, e);
    if (way !== (e ^ 1)) {
      return way;
    }
    const dz = this.driveZone(c);
    const driveTime = this.w.routeInputs.driveTime;
    const after = this.w.routes.driveAfter;
    const D = 2 * net.edgeCount;
    let best = way;
    let bestCost = Infinity;
    for (let i = net.outStart[node] ?? 0; i < (net.outStart[node + 1] ?? 0); i++) {
      const n = net.outEdges[i] ?? 0;
      if (n === way || (net.carSpeed[n] ?? 0) <= 0 || net.lanes.links(e, n).length === 0) {
        continue;
      }
      const head = net.head[n] ?? 0;
      const cost =
        (driveTime[n] ?? Infinity) +
        (this.w.zones.nodeZone[head] === dz ? 0 : (after[dz * D + n] ?? Infinity));
      if (cost < bestCost) {
        bestCost = cost;
        best = n;
      }
    }
    return best;
  }

  /**
   * The search for seconds onto street `aim` from each directed edge (see
   * aimBest), kept until routes are rebuilt. Heading at the street's end
   * node instead circles for good where its way in is a U-turn there, or
   * through a street of the next zone.
   */
  toAim(aim: number): AimSearch {
    const cache = this.aimDist;
    if (this.aimRoutes !== this.w.routesBuilt) {
      cache.clear();
      this.aimRoutes = this.w.routesBuilt;
    }
    const kept = cache.get(aim);
    if (kept !== undefined) {
      cache.delete(aim);
      cache.set(aim, kept);
      return kept;
    }
    const driveTime = this.w.routeInputs.driveTime;
    let search: AimSearch | undefined;
    if (cache.size >= Math.max(1, Math.floor(AIM_CACHE_BYTES / (8 * driveTime.length)))) {
      // The street aimed at least recently makes room, and its arrays are reused.
      for (const [oldest, reused] of cache) {
        cache.delete(oldest);
        search = reused;
        break;
      }
    }
    if (search?.dist.length !== driveTime.length) {
      search = { dist: new Float64Array(driveTime.length), heap: new MinHeap() };
    }
    search.dist.fill(Infinity);
    search.heap.clear();
    search.dist[aim] = 0;
    search.heap.push(0, aim);
    cache.set(aim, search);
    return search;
  }

  /**
   * The way out of `node` after e, by the turns there are, that is quickest
   * onto the street `search` is for, up to AIM_REACH; -1 when none gets there.
   * The search (Dijkstra) goes on only until the quickest of them is certain:
   * everything still to look at is slower. It settles in the same order, with
   * the same times, as one run to the end, so the answer is the same; ties go
   * to the first way out.
   */
  aimBest(search: AimSearch, e: number, node: number): number {
    const net = this.w.network;
    const driveTime = this.w.routeInputs.driveTime;
    const { dist, heap } = search;
    const first = net.outStart[node] ?? 0;
    const last = net.outStart[node + 1] ?? 0;
    for (;;) {
      let best = -1;
      let bestDist = Infinity;
      for (let i = first; i < last; i++) {
        const n = net.outEdges[i] ?? 0;
        if ((dist[n] ?? Infinity) < bestDist && net.lanes.links(e, n).length > 0) {
          best = n;
          bestDist = dist[n] ?? Infinity;
        }
      }
      // Strictly past it, so another way out can't still tie with it.
      if (heap.length === 0 || heap.peekKey() > bestDist) {
        return best;
      }
      const at = heap.peekKey();
      const m = heap.pop();
      if (at > (dist[m] ?? Infinity)) {
        continue;
      }
      const tail = net.tail[m] ?? 0;
      for (let i = net.inStart[tail] ?? 0; i < (net.inStart[tail + 1] ?? 0); i++) {
        const p = net.inEdges[i] ?? 0;
        const via = at + (driveTime[p] ?? Infinity);
        if (
          via < (dist[p] ?? Infinity) &&
          via <= AIM_REACH &&
          (net.carSpeed[p] ?? 0) > 0 &&
          net.lanes.links(p, m).length > 0
        ) {
          dist[p] = via;
          heap.push(via, p);
        }
      }
    }
  }

  /** The zone citizen c drives for: their destination's, or that of the street they aim to park on. */
  driveZone(c: number): number {
    const aim = (this.w.citizens.aim[c] ?? 0) - 1;
    const zones = this.w.zones;
    return aim >= 0
      ? (zones.nodeZone[this.w.network.tail[aim] ?? 0] ?? 0)
      : (zones.lotZone[this.w.citizens.dest[c] ?? 0] ?? 0);
  }

  /**
   * The directed edge citizen c drives on from node `at`, having come along
   * directed edge `via` (-1: starting there, so any way out), or -1 there
   * (their destination's zone) or with no way on. Aiming for a street to park
   * on (`aim`): onto it from its tail; in its zone, the way on nearest its tail.
   */
  routeOn(c: number, at: number, via = -1): number {
    const net = this.w.network;
    const aim = (this.w.citizens.aim[c] ?? 0) - 1;
    const dz = this.driveZone(c);
    if (aim >= 0) {
      const target = net.tail[aim] ?? 0;
      if (at === target) {
        return aim;
      }
      if (this.w.zones.nodeZone[at] === dz) {
        let best = -1;
        let bestDist = Infinity;
        for (let i = net.outStart[at] ?? 0; i < (net.outStart[at + 1] ?? 0); i++) {
          const n = net.outEdges[i] ?? 0;
          const head = net.head[n] ?? 0;
          const dist = Math.hypot(net.x(head) - net.x(target), net.y(head) - net.y(target));
          if ((net.carSpeed[n] ?? 0) > 0 && dist < bestDist) {
            best = n;
            bestDist = dist;
          }
        }
        return best;
      }
    } else if (this.w.zones.nodeZone[at] === dz) {
      return -1;
    }
    if (via >= 0) {
      return this.w.routes.nextAfter[dz * 2 * net.edgeCount + via] ?? -1;
    }
    return firstDrive(this.w.routes, net, dz, at);
  }

  driveStep(c: number): void {
    const ctz = this.w.citizens;
    const net = this.w.network;
    const e = ctz.edge[c] ?? -1;
    if (e < 0) {
      this.pullOut(c);
      return;
    }
    if ((ctz.goal[c] ?? 0) > 0 && (ctz.park[c] ?? 0) > 0 && (ctz.space[c] ?? 0) > 0) {
      this.parkStep(c, e);
      return;
    }
    if ((ctz.park[c] ?? 0) >= 1 && (ctz.goal[c] ?? 0) === 0) {
      this.kerbStep(c);
      return;
    }
    const slot = this.w.carSlot[c] ?? -1;
    if (slot < 0) {
      return;
    }
    const t = this.w.traffic;
    const to = t.outEdge[slot] ?? e;
    const before = ctz.along[c] ?? 0;
    ctz.along[c] = t.outAlong[slot] ?? 0;
    const speed = t.outSpeed[slot] ?? 0;
    ctz.speed[c] = speed;
    ctz.lane[c] = t.outLane[slot] ?? -1;
    ctz.laneTo[c] = t.outLaneTo[slot] ?? -1;
    ctz.laneShift[c] = t.outShift[slot] ?? 0;
    // Waiting at a red light isn't being stuck: it neither pushes in nor gives up for it.
    const waited =
      speed < CREEP_SPEED && t.outHeld[slot] !== Held.signal ? (ctz.wait[c] ?? 0) + 1 : 0;
    ctz.wait[c] = waited;
    const goal = ctz.goal[c] ?? 0;
    const park = ctz.park[c] ?? 0;
    if (goal > 0) {
      const at = ctz.along[c] ?? 0;
      const space = (ctz.space[c] ?? 0) - 1;
      const lanes = net.lanes;
      const kerbLane = Math.max(0, lanes.lanes(e) - 1);
      if (to !== e || at > goal + PASSED_GOAL) {
        // Past it after all (pushed on through a jam): looks again on the next street.
        this.w.trips.letGoOfSpace(c);
      } else if (at >= goal - PASSED_GOAL && speed < STOPPED_SPEED) {
        const inLane = (ctz.lane[c] ?? -1) === kerbLane && (ctz.laneTo[c] ?? -1) === kerbLane;
        if (space < 0) {
          // A driveway: turns off into it from the kerb lane, and is gone.
          if (inLane) {
            ctz.park[c] = park + SECONDS_PER_TICK / PULL_SECONDS;
            if ((ctz.park[c] ?? 0) >= 1) {
              this.pulledIn(c, e);
            }
            return;
          }
        } else {
          // Level with the car in front of the space: backs in once the lane behind is clear.
          const back = (this.w.parking.along[space] ?? 0) - CAR_BODY.back;
          if (inLane && t.laneClear(e, kerbLane, back, at - CAR_BODY.back, slot)) {
            ctz.park[c] = SECONDS_PER_TICK / REVERSE_SECONDS;
            ctz.speed[c] = 0;
            ctz.wait[c] = 0;
            return;
          }
          if (waited * SECONDS_PER_TICK >= PARK_WAIT) {
            this.w.trips.letGoOfSpace(c);
          }
        }
      }
    } else if (park > 0) {
      // Pulling out: over into the lane as it rolls on.
      ctz.park[c] =
        to === e
          ? Math.max(0, park - Math.max(0, (ctz.along[c] ?? 0) - before) / PULL_OUT_LENGTH)
          : 0;
      if ((ctz.park[c] ?? 0) === 0) {
        if ((ctz.space[c] ?? 0) > 0) {
          this.w.parking.set((ctz.space[c] ?? 0) - 1, Space.empty);
          ctz.space[c] = 0;
        }
        // Where it set off from: it moved over as it rolled PULL_OUT_LENGTH.
        this.leaveDriveway(c, e, before - PULL_OUT_LENGTH * (1 - park));
      }
    }
    if (to !== e) {
      // Through a junction.
      if ((ctz.from[c] ?? -1) >= 0) {
        // Came on at its start, so this was the whole street.
        this.leftEdge(e, ctz.edgeTick[c] ?? this.w.tickNow);
      }
      this.leaveEdge(e);
      this.w.load[to] = (this.w.load[to] ?? 0) + 1;
      ctz.edge[c] = to;
      ctz.edgeTick[c] = this.w.tickNow;
      ctz.from[c] = t.outFrom[slot] ?? e;
      ctz.fromLane[c] = t.outFromLane[slot] ?? 0;
      if (((ctz.flags[c] ?? 0) & CitizenFlag.ditching) !== 0) {
        this.giveUp(c, to, net.head[e] ?? 0);
      }
      return;
    }
    if ((ctz.along[c] ?? 0) >= this.w.crossings.gate(e, CAR_BODY)) {
      // The end of the street with nowhere on: there, or no way on from here.
      const at = net.head[e] ?? 0;
      if (this.routeOn(c, at, e) < 0) {
        const dz = this.w.zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
        if (this.w.zones.nodeZone[at] === dz) {
          // By the destination with nowhere to park yet: on to the nearest free space.
          this.aimForSpace(c, e);
        } else {
          this.giveUp(c, e, at, true);
        }
        return;
      }
    }
    if (waited * SECONDS_PER_TICK >= GIVE_UP_WAIT && waited % TICKS_PER_SECOND === 0) {
      // Nowhere to park and still stuck long after: gone anyway, so it can't hold the street for good.
      this.giveUp(c, e, net.head[e] ?? 0, waited * SECONDS_PER_TICK >= 2 * GIVE_UP_WAIT);
    }
  }

  /**
   * Driving along directed edge e towards citizen c's destination: picks a
   * free kerb space ahead on it to back into, the nearest the door within
   * PARK_NEAR (CAR_WALK on the last street of the way; any, once looking
   * further afield, see aimForSpace). With nowhere free left at all
   * (CitizenFlag.anyKerb), a driveway ahead instead.
   */
  lookForSpace(c: number, e: number, last: boolean): void {
    const ctz = this.w.citizens;
    const p = this.w.parking;
    const dest = ctz.dest[c] ?? 0;
    const lx = this.w.zones.lotX[dest] ?? 0;
    const ly = this.w.zones.lotY[dest] ?? 0;
    const v = ctz.speed[c] ?? 0;
    const ahead = (ctz.along[c] ?? 0) + (v * v) / (2 * PULL_IN_BRAKE) + CAR_BODY.front + 2;
    const reach = this.w.network.lanes.laneLength(e) - CAR_BODY.front - 0.5;
    const aim = (ctz.aim[c] ?? 0) - 1;
    let best = -1;
    let bestWalk = aim >= 0 ? Infinity : last ? CAR_WALK : PARK_NEAR;
    for (let i = p.start[e] ?? 0; i < (p.start[e + 1] ?? 0); i++) {
      // Room to stop past it and back in, short of the junction.
      if (
        p.state[i] !== Space.empty ||
        (p.along[i] ?? 0) + PARK_PAST < ahead ||
        (p.along[i] ?? 0) + MIN_BACK_IN > reach
      ) {
        continue;
      }
      const walk = Math.hypot((p.doorX[i] ?? 0) - lx, (p.doorY[i] ?? 0) - ly);
      if (walk < bestWalk) {
        best = i;
        bestWalk = walk;
      }
    }
    if (best >= 0) {
      p.set(best, Space.held);
      ctz.space[c] = best + 1;
      // Level with the car in front, but no further than it can get before the junction.
      ctz.goal[c] = Math.min((p.along[best] ?? 0) + PARK_PAST, reach);
      return;
    }
    if (((ctz.flags[c] ?? 0) & CitizenFlag.anyKerb) !== 0) {
      // Stops DRIVEWAY_TURN short of it, and rolls on that far turning in.
      const at = this.w.parking.drivewayAhead(e, ahead + DRIVEWAY_TURN);
      // Only one it can turn into short of the junction.
      if (at >= 0 && at <= reach) {
        ctz.space[c] = 0;
        ctz.goal[c] = at - DRIVEWAY_TURN;
      } else {
        this.aimForSpace(c, e);
      }
    } else if (aim === e) {
      // Taken meanwhile: the next nearest.
      this.aimForSpace(c, e);
    }
  }

  /**
   * Where a car stops to back into kerb space i, as lookForSpace has it:
   * PARK_PAST beyond it but short of the junction, and -1 with no room to
   * back in short of it: a goal the car can't reach would hold it and the
   * queue behind for good.
   */
  parkGoal(i: number): number {
    const at = this.w.parking.along[i] ?? 0;
    const reach =
      this.w.network.lanes.laneLength(this.w.parking.edge[i] ?? 0) - CAR_BODY.front - 0.5;
    return at + MIN_BACK_IN > reach ? -1 : Math.min(at + PARK_PAST, reach);
  }

  /**
   * Citizen c, driving on e, has found nowhere to park by the destination:
   * drives on to the street with the free space nearest it, within
   * PARK_SEARCH. With none, pulls off into a driveway on the next street.
   */
  aimForSpace(c: number, e: number): void {
    const ctz = this.w.citizens;
    const p = this.w.parking;
    const zones = this.w.zones;
    const net = this.w.network;
    const dest = ctz.dest[c] ?? 0;
    const lx = zones.lotX[dest] ?? 0;
    const ly = zones.lotY[dest] ?? 0;
    const aimers = this.countAimers();
    let best = -1;
    let bestWalk = PARK_SEARCH;
    p.near(lx, ly, PARK_SEARCH, (i) => {
      const d = p.edge[i] ?? 0;
      if (
        p.state[i] !== Space.empty ||
        d === e ||
        (zones.nodeZone[net.tail[d] ?? 0] ?? -1) < 0 ||
        this.parkGoal(i) < 0 ||
        (aimers[d] ?? 0) >= this.freeSpaces(d)
      ) {
        // A street with as many already on their way to it as it has spaces free is as good as full:
        // all heading for the one nearest left, most circle the block for good.
        return;
      }
      const walk = Math.hypot((p.doorX[i] ?? 0) - lx, (p.doorY[i] ?? 0) - ly);
      if (walk < bestWalk) {
        best = d;
        bestWalk = walk;
      }
    });
    if (best >= 0) {
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.anyKerb;
    } else {
      // Nowhere: any way on from the end of this street, and off it into a driveway there.
      ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.anyKerb;
      const at = net.head[e] ?? 0;
      for (let i = net.outStart[at] ?? 0; i < (net.outStart[at + 1] ?? 0); i++) {
        const n = net.outEdges[i] ?? 0;
        if (
          (net.carSpeed[n] ?? 0) > 0 &&
          net.lanes.links(e, n).length > 0 &&
          (best < 0 || n !== (e ^ 1))
        ) {
          best = n;
        }
      }
    }
    ctz.aim[c] = best + 1;
    aimers[best] = (aimers[best] ?? 0) + 1;
    this.w.plans.edge[c] = -1;
    ctz.looked[c] = 0;
  }

  /** Per directed edge, the drivers aiming to park on it now. */
  countAimers(): Int32Array {
    const ctz = this.w.citizens;
    if (this.aimersTick === this.w.tickNow) {
      return this.aimers;
    }
    if (this.aimers.length !== this.w.network.carSpeed.length) {
      this.aimers = new Int32Array(this.w.network.carSpeed.length);
    }
    const aimers = this.aimers.fill(0);
    for (let c = 0; c < ctz.count; c++) {
      const aim = (ctz.aim[c] ?? 0) - 1;
      if (aim >= 0 && ctz.phase[c] === Phase.drive) {
        aimers[aim] = (aimers[aim] ?? 0) + 1;
      }
    }
    this.aimersTick = this.w.tickNow;
    return aimers;
  }

  /** Empty kerb spaces on directed edge d a car can park in. */
  freeSpaces(d: number): number {
    const p = this.w.parking;
    let free = 0;
    for (let i = p.start[d] ?? 0; i < (p.start[d + 1] ?? 0); i++) {
      if (p.state[i] === Space.empty && this.parkGoal(i) >= 0) {
        free++;
      }
    }
    return free;
  }

  /** Citizen c's car is pulled in at its goal on e: left in its space (or gone up a driveway), and they walk to the door. */
  pulledIn(c: number, e: number): void {
    const ctz = this.w.citizens;
    const p = this.w.parking;
    const space = (ctz.space[c] ?? 0) - 1;
    this.leaveEdge(e);
    if (space >= 0) {
      p.set(space, Space.parked);
      p.look[space] = ctz.car[c] ?? 0;
    } else {
      this.w.stats.carsDespawned++;
    }
    const dest = ctz.dest[c] ?? 0;
    ctz.goal[c] = 0;
    ctz.park[c] = 0;
    ctz.aim[c] = 0;
    ctz.speed[c] = 0;
    ctz.wait[c] = 0;
    ctz.node[c] = this.w.network.head[e] ?? 0;
    const net = this.w.network;
    if ((this.w.zones.frontState[dest] ?? -1) >= 0 && (net.walkTime[e] ?? Infinity) !== Infinity) {
      // Out onto the pavement by the car, and along the pavements to the door.
      const along = space >= 0 ? (p.along[space] ?? 0) : (ctz.along[c] ?? 0) + DRIVEWAY_TURN;
      ctz.space[c] = 0;
      ctz.flags[c] = (ctz.flags[c] ?? 0) & ~(CitizenFlag.byCar | CitizenFlag.anyKerb);
      ctz.phase[c] = Phase.walk;
      this.w.kerbEdge[c] = -1;
      this.w.walkPaths.setOffOnPavement(
        c,
        walkState(e, 1),
        net.lanes.shareOf(e, along) * net.lengthOf(e),
      );
      return;
    }
    ctz.phase[c] = Phase.doorIn;
    ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.byCar;
    ctz.legStart[c] = this.w.tickNow;
    this.w.trips.schedule(c, this.w.tickNow + seconds(this.w.walkPaths.doorLegSeconds(c)));
  }

  /** Citizen c backing into their space on e (park 0 to 1), then sitting a moment in it (1 to 2) before getting out. */
  parkStep(c: number, e: number): void {
    const ctz = this.w.citizens;
    const park = ctz.park[c] ?? 0;
    const next = park + SECONDS_PER_TICK / (park < 1 ? REVERSE_SECONDS : SIT_SECONDS);
    ctz.park[c] = park < 1 ? Math.min(next, 1) : next;
    ctz.speed[c] = 0;
    const goal = ctz.goal[c] ?? 0;
    const at = this.w.parking.along[(ctz.space[c] ?? 0) - 1] ?? 0;
    const f = Math.min(ctz.park[c] ?? 0, 1);
    ctz.along[c] = goal - (goal - at) * smooth(f);
    if ((ctz.park[c] ?? 0) >= 2) {
      this.pulledIn(c, e);
    }
  }

  /** Driveway index at `along` metres into lane d (one of drivewayNear's). */
  drivewayAt(d: number, along: number): number {
    return Math.max(0, this.w.parking.drivewayNear(d, along));
  }

  /** Citizen c's car, which set off from `along` on e, is out of the driveway (or gone back in): the next may come. */
  leaveDriveway(c: number, e: number, along: number): void {
    const ctz = this.w.citizens;
    if (((ctz.flags[c] ?? 0) & CitizenFlag.driveway) === 0) {
      return;
    }
    ctz.flags[c] = (ctz.flags[c] ?? 0) & ~CitizenFlag.driveway;
    // The one it took: worked out again from where it is, it can come out the next one along.
    const i = (ctz.driveway[c] ?? 0) > 0 ? (ctz.driveway[c] ?? 0) - 1 : this.drivewayAt(e, along);
    ctz.driveway[c] = 0;
    this.w.drivewayBusy[i] = Math.max(0, (this.w.drivewayBusy[i] ?? 0) - 1);
  }

  /** Citizen c in their car at the kerb: sits a moment, then pulls out into the lane beside once there's a gap. */
  kerbStep(c: number): void {
    const ctz = this.w.citizens;
    const lanes = this.w.network.lanes;
    const e = ctz.edge[c] ?? 0;
    const rank = Math.max(0, lanes.lanes(e) - 1);
    const waited = (ctz.wait[c] ?? 0) + 1;
    if (waited * SECONDS_PER_TICK < SIT_SECONDS) {
      // Settling in, lights on.
      ctz.wait[c] = waited;
      return;
    }
    if (!this.w.traffic.pullOutAt(e, rank, ctz.along[c] ?? 0, CAR_BODY)) {
      ctz.wait[c] = waited;
      if (waited * SECONDS_PER_TICK >= GIVE_UP_WAIT && waited % TICKS_PER_SECOND === 0) {
        this.giveUp(c, -1, this.w.network.head[e] ?? 0);
      }
      return;
    }
    // Its space stays held till it's out in the lane (see driveStep).
    ctz.park[c] = 1 - 1e-3;
    ctz.wait[c] = 0;
    ctz.edgeTick[c] = this.w.tickNow;
    // A new trip: looks for a space along this street too, if it ends here.
    ctz.looked[c] = 0;
    this.w.load[e] = (this.w.load[e] ?? 0) + 1;
  }

  /** Citizen c starts driving from the kerb at their node, onto the first street of the way, once there's room. */
  pullOut(c: number): void {
    const ctz = this.w.citizens;
    const net = this.w.network;
    const at = ctz.node[c] ?? 0;
    const dz = this.w.zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
    if (this.w.zones.nodeZone[at] === dz) {
      ctz.node[c] = at;
      this.w.trips.reachZoneNode(c);
      return;
    }
    const next = this.routeOn(c, at);
    if (next < 0) {
      this.giveUp(c, -1, at, true);
      return;
    }
    const lanes = net.lanes;
    const lane = Math.max(0, lanes.lanes(next) - 1);
    if (!this.w.traffic.pullOut(next, lane, CAR_BODY)) {
      const waited = (ctz.wait[c] ?? 0) + 1;
      ctz.wait[c] = waited;
      if (waited * SECONDS_PER_TICK >= GIVE_UP_WAIT && waited % TICKS_PER_SECOND === 0) {
        this.giveUp(c, -1, at);
      }
      return;
    }
    this.w.load[next] = (this.w.load[next] ?? 0) + 1;
    ctz.edge[c] = next;
    ctz.edgeTick[c] = this.w.tickNow;
    ctz.from[c] = -1;
    ctz.fromLane[c] = 0;
    ctz.along[c] = 0;
    ctz.speed[c] = 0;
    ctz.lane[c] = lane;
    ctz.laneTo[c] = lane;
    ctz.laneShift[c] = 0;
    ctz.wait[c] = 0;
    ctz.looked[c] = 0;
  }

  /** The path citizen c's car takes through the junction onto the street it's on. */
  carConnector(c: number): Connector {
    const ctz = this.w.citizens;
    const lanes = this.w.network.lanes;
    const e = ctz.edge[c] ?? 0;
    return lanes.connectorByRank(
      ctz.from[c] ?? -1,
      ctz.fromLane[c] ?? 0,
      e,
      clampLane(ctz.lane[c] ?? -1, lanes.lanes(e)),
    );
  }

  /** A car that came onto directed edge d at tick `since` leaves it at its end: folds its time into d's average. */
  leftEdge(d: number, since: number): void {
    const took = (this.w.tickNow - since) * SECONDS_PER_TICK;
    const last = this.w.driveLeft[d] ?? -1;
    const keep =
      last < 0
        ? 0
        : (1 - DRIVE_SAMPLE_WEIGHT) *
          PortableMath.exp(-(this.w.tickNow - last) / (DRIVE_MEMORY_HOURS * TICKS_PER_HOUR));
    this.w.driveSeconds[d] = keep * (this.w.driveSeconds[d] ?? 0) + (1 - keep) * took;
    this.w.driveLeft[d] = this.w.tickNow;
  }

  leaveEdge(e: number): void {
    if (e >= 0) {
      this.w.load[e] = (this.w.load[e] ?? 0) - 1;
    }
  }

  /**
   * The jam valve: the driver pulls over where they are stuck (the car
   * joins the shared cars there) and goes into a building, finishing the
   * trip off the map; walking on from a jam would take game days. With no
   * kerb space at hand they keep driving and pull over at the first free
   * one. Returns whether the trip ended; `force` ends it regardless (no
   * route on), sending the car off-street.
   */
  giveUp(c: number, e: number, at: number, force = false): boolean {
    const ctz = this.w.citizens;
    if ((ctz.park[c] ?? 0) >= 1 && (ctz.goal[c] ?? 0) === 0) {
      // Still at the kerb: the car stays in its space (or goes back up the driveway).
      if (((ctz.flags[c] ?? 0) & CitizenFlag.driveway) !== 0) {
        this.leaveDriveway(c, ctz.edge[c] ?? 0, ctz.along[c] ?? 0);
        this.w.stats.carsDespawned++;
      }
      this.w.trips.letGoOfSpace(c);
      this.w.stats.gaveUp++;
      ctz.node[c] = at;
      ctz.edge[c] = -1;
      ctz.wait[c] = 0;
      ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.gaveUp;
      this.w.trips.arrive(c);
      return true;
    }
    this.w.trips.letGoOfSpace(c);
    if (!this.w.trips.tryPark(c, this.w.zones.nodeZone[at] ?? 0, e >= 0 ? e >> 1 : -1)) {
      if (!force) {
        ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.ditching;
        return false;
      }
      this.w.stats.carsDespawned++;
    }
    this.leaveEdge(e);
    this.w.stats.gaveUp++;
    ctz.node[c] = at;
    ctz.edge[c] = -1;
    ctz.wait[c] = 0;
    ctz.flags[c] = (ctz.flags[c] ?? 0) | CitizenFlag.gaveUp;
    this.w.trips.arrive(c);
    return true;
  }

  /** Whether a driving car's centre is, or within YARD_LOOK seconds will be, within r metres (plus its half length) of the stretch from (ax, ay) to (bx, by). */
  carsNear(ax: number, ay: number, bx: number, by: number, r: number): boolean {
    const ctz = this.w.citizens;
    const reach = r + CAR_BODY.front;
    const net = this.w.network;
    const lanes = net.lanes;
    for (let c = 0; c < ctz.count; c++) {
      if (ctz.phase[c] !== Phase.drive || (this.w.carSlot[c] ?? -1) < 0) {
        continue;
      }
      // A car at `along` on lane e, or on its way in through the junction at e's tail, is no
      // further than that along the lane from e's tail, nor than the rest of it from e's head,
      // give or take a junction and its lane: placing it is dear, so skip the ones too far off.
      const e = ctz.edge[c] ?? 0;
      const along = ctz.along[c] ?? 0;
      const slack = CARS_NEAR_SLACK + reach + (ctz.speed[c] ?? 0) * YARD_LOOK;
      const tail = net.tail[e] ?? 0;
      const head = net.head[e] ?? 0;
      if (
        segmentDistance(net.x(tail), net.y(tail), ax, ay, bx, by) > Math.abs(along) + slack ||
        segmentDistance(net.x(head), net.y(head), ax, ay, bx, by) >
          Math.abs(lanes.laneLength(e) - along) + slack
      ) {
        continue;
      }
      const place = this.w.view.placeCar(c);
      // Where it is, and where it will be over the next few seconds at its speed.
      const ahead = (ctz.speed[c] ?? 0) * YARD_LOOK;
      for (let k = 0; k <= 4; k++) {
        const x = place.x + (PortableMath.cos(place.heading) * ahead * k) / 4;
        const y = place.y + (PortableMath.sin(place.heading) * ahead * k) / 4;
        if (segmentDistance(x, y, ax, ay, bx, by) < reach) {
          return true;
        }
      }
    }
    return false;
  }
}
