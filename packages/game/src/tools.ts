import type { Command, DepotView, LineView, RouteStop, TransitView } from '@neon-transit/sim';
import { insertAt } from './panels.ts';

/**
 * The player's tools. Pure: clicks and keys in, sim commands and what to
 * draw out. The page wires it to the canvases and the HUD.
 *
 * - select: click a bus, a line, a stop or a depot to look at it. While
 *   adding stops to a line (addStops), a click on a stop or a street puts
 *   that stop into the line where it makes the smallest detour.
 * - stop: click a street to put a stop there; shift-click a stop to remove it.
 * - line: click stops (or streets, which places one) in order; the last
 *   again, the first again or Enter finishes it. Buses call at the stops in
 *   order and come back round to the first, so stops for the way back go on
 *   the other kerb. Backspace takes the last stop off, Escape drops it.
 * - close: click a street to close it to cars, shift-click to open it.
 * - depot: click to turn the eligible lot nearest the click into a depot
 *   (the sim picks it, see depotSite); click a depot to look at it,
 *   shift-click one to close it. Armed by pickDepot, a click on a depot
 *   makes it a line's home instead.
 */
export type ToolName = 'select' | 'stop' | 'line' | 'close' | 'depot';
export const TOOL_NAMES: readonly ToolName[] = ['select', 'stop', 'line', 'close', 'depot'];

/** A click on the ground: where, and the street point it snaps to (and which kerb), if any. */
export interface ToolHit {
  readonly x: number;
  readonly y: number;
  readonly street: {
    readonly edge: number;
    /** 0 at the street's from node, 1 at its to node. */
    readonly t: number;
    readonly x: number;
    readonly y: number;
    readonly side: 1 | -1;
  } | null;
}

/** A stop for the route planner, with a key that's the same while it is (for caching legs). */
export type KeyedStop = RouteStop & { readonly key: string };

/** A stop of the line being drawn: placed, or asked for and not placed yet. */
type DraftStop =
  | { readonly stop: number }
  | {
      readonly x: number;
      readonly y: number;
      readonly edge: number;
      readonly t: number;
      readonly side: 1 | -1;
    };

export interface Selection {
  readonly line?: number | undefined;
  readonly stop?: number | undefined;
  readonly depot?: number | undefined;
  /** A bus, by id; the line or depot it was opened from stays selected under it. */
  readonly bus?: number | undefined;
}

/** A bus on the road, for picking. */
export interface BusSpot {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  /** -1 with none. */
  readonly line: number;
}

/** How near, metres, a new stop has to be to where it was asked for to count as it. */
const PENDING_MATCH = 30;
/** Outputs a placed stop may take to show before the draft gives up on it. */
const PENDING_OUTPUTS = 3;
/** A click this near a depot's lot centre, metres, is on it (lots are tens of metres across). */
const DEPOT_RADIUS = 25;
/** A click this near a bus, metres, is on it (a bus is 12 m long). */
const BUS_RADIUS = 9;

export class Tools {
  tool: ToolName = 'select';
  selection: Selection = {};
  private draftStops: DraftStop[] = [];
  private pendingAge = 0;
  /** A line asked for; selected once the sim has made it. */
  private madeLine: readonly number[] | undefined;
  /** Depot ids there were when one was asked for; the new one is selected once it shows. */
  private madeDepot: ReadonlySet<number> | undefined;
  private madeDepotAge = 0;
  /** The line addStops is adding to. */
  inserting: number | undefined;
  /** The line pickDepot is choosing a depot for. */
  pickingFor: number | undefined;
  /** A stop placed to add to the `inserting` line, waiting for the sim to make it. */
  private pendingInsert: { x: number; y: number; side: 1 | -1; age: number } | undefined;
  private queued: Command[] = [];
  private buses: readonly BusSpot[] = [];
  private view: TransitView = {
    version: -1,
    stops: [],
    lines: [],
    depots: [],
    track: { lanes: [], links: [] },
    profile: [1, 1, 1, 1],
    period: 1,
    nextLineColour: 0xffffff,
  };

  setTool(tool: ToolName): void {
    this.tool = tool;
    this.draftStops = [];
    this.inserting = undefined;
    this.pendingInsert = undefined;
    this.pickingFor = undefined;
    if (tool !== 'select') {
      this.selection = {};
    }
  }

  /** Starts adding stops to a line: clicks put stops into it until Escape. */
  addStops(line: number): void {
    this.setTool('select');
    this.selection = { line };
    this.inserting = line;
  }

  /** Arms the Depot tool to pick a home depot for a line. */
  pickDepot(line: number): void {
    this.setTool('depot');
    this.pickingFor = line;
  }

  /** Buses on the road now, for clicks; `fleet` is every bus id, parked or not. */
  setBuses(buses: readonly BusSpot[], fleet?: ReadonlySet<number>): void {
    this.buses = buses;
    if (this.selection.bus !== undefined) {
      const known = fleet ?? new Set(buses.map((b) => b.id));
      if (!known.has(this.selection.bus)) {
        this.selection = { ...this.selection, bus: undefined };
      }
    }
  }

  /** Commands worked out between clicks (a stop added once the sim made it); taken once. */
  drain(): Command[] {
    const out = this.queued;
    this.queued = [];
    return out;
  }

  /** Clicks at `hit`; `radius` is how many metres count as on a stop or line at this zoom. */
  click(hit: ToolHit, shift: boolean, radius: number): Command[] {
    const near = this.stopNear(hit, radius);
    const nearKerb = this.buildNear(hit, radius);
    switch (this.tool) {
      case 'select': {
        if (this.inserting !== undefined) {
          return this.insertClick(hit, nearKerb);
        }
        const depot = this.depotNear(hit, radius);
        const bus = this.busNear(hit, radius);
        if (bus !== undefined) {
          const line = this.view.lines.find((l) => l.id === bus.line)?.id;
          this.selection = { bus: bus.id, line };
        } else if (near !== undefined) {
          const lines = this.view.lines.filter((l) => l.stops.includes(near));
          this.selection = { stop: near, line: lines[0]?.id };
        } else if (depot !== undefined) {
          this.selection = { depot: depot.id };
        } else {
          this.selection = { line: this.lineNear(hit, radius)?.id };
        }
        return [];
      }
      case 'depot': {
        const depot = this.depotNear(hit, radius);
        if (this.pickingFor !== undefined) {
          if (depot === undefined) {
            return [];
          }
          const line = this.pickingFor;
          this.setTool('select');
          this.selection = { line };
          return [{ type: 'setLineDepot', line, depot: depot.id }];
        }
        if (shift) {
          return depot === undefined ? [] : [{ type: 'removeDepot', depot: depot.id }];
        }
        if (depot !== undefined) {
          this.selection = { depot: depot.id };
          return [];
        }
        this.madeDepot = new Set(this.view.depots.map((d) => d.id));
        this.madeDepotAge = 0;
        return [{ type: 'placeDepot', x: hit.x, y: hit.y }];
      }
      case 'stop':
        if (shift) {
          return near === undefined ? [] : [{ type: 'removeStop', stop: near }];
        }
        if (hit.street === null || nearKerb !== undefined) {
          return [];
        }
        return [{ type: 'placeStop', x: hit.street.x, y: hit.street.y, side: hit.street.side }];
      case 'close': {
        const { x, y } = hit.street ?? hit;
        return [{ type: 'closeStreet', x, y, closed: !shift }];
      }
      case 'line':
        return this.lineClick(hit, nearKerb);
    }
  }

  key(key: string): Command[] {
    if (key === 'Escape' && (this.inserting !== undefined || this.pickingFor !== undefined)) {
      const line = this.inserting ?? this.pickingFor;
      this.setTool('select');
      this.selection = { line };
      return [];
    }
    if (this.tool !== 'line') {
      if (key === 'Escape') {
        // Steps back: from a bus to what it was opened from, then to nothing.
        this.selection =
          this.selection.bus !== undefined ? { ...this.selection, bus: undefined } : {};
      }
      return [];
    }
    switch (key) {
      case 'Enter':
        return this.finish();
      case 'Backspace':
        this.draftStops.pop();
        return [];
      case 'Escape':
        this.draftStops = [];
        return [];
      default:
        return [];
    }
  }

  /** The sim's network changed (or another output came): match up what was waiting on it. */
  update(view: TransitView): void {
    this.view = view;
    const ids = new Set(view.stops.map((s) => s.id));
    this.draftStops = this.draftStops.flatMap((d): DraftStop[] => {
      if ('stop' in d) {
        return ids.has(d.stop) ? [d] : [];
      }
      const found = this.stopNear(d, PENDING_MATCH, d.side);
      return [found === undefined ? d : { stop: found }];
    });
    if (this.draftStops.every((d) => 'stop' in d)) {
      this.pendingAge = 0;
    } else if (++this.pendingAge > PENDING_OUTPUTS) {
      // The sim refused it (its notice says why).
      this.draftStops = this.draftStops.filter((d) => 'stop' in d);
      this.pendingAge = 0;
    }
    if (this.madeLine !== undefined) {
      const stops = this.madeLine.join();
      const made = view.lines.findLast((l) => l.stops.join() === stops);
      if (made !== undefined) {
        this.selection = { line: made.id };
        this.madeLine = undefined;
      }
    }
    if (this.madeDepot !== undefined) {
      const known = this.madeDepot;
      const made = view.depots.find((d) => !known.has(d.id));
      if (made !== undefined) {
        this.selection = { depot: made.id };
        this.madeDepot = undefined;
      } else if (++this.madeDepotAge > PENDING_OUTPUTS) {
        // Refused: no eligible lot there, or not enough money.
        this.madeDepot = undefined;
      }
    }
    if (this.pendingInsert !== undefined) {
      const p = this.pendingInsert;
      const found = this.stopNear(p, PENDING_MATCH, p.side);
      if (found !== undefined) {
        this.pendingInsert = undefined;
        this.queued.push(...this.insert(found));
      } else if (++p.age > PENDING_OUTPUTS) {
        this.pendingInsert = undefined;
      }
    }
    if (this.inserting !== undefined && !view.lines.some((l) => l.id === this.inserting)) {
      this.inserting = undefined;
    }
    const { line, stop, depot, bus } = this.selection;
    this.selection = {
      line: view.lines.some((l) => l.id === line) ? line : undefined,
      stop: stop !== undefined && ids.has(stop) ? stop : undefined,
      depot: view.depots.some((d) => d.id === depot) ? depot : undefined,
      bus,
    };
  }

  /** The line being drawn, for the map, or undefined. */
  draft(): { points: { x: number; y: number }[]; colour: number } | undefined {
    if (this.tool !== 'line' || this.draftStops.length === 0) {
      return undefined;
    }
    const points = this.draftStops.map((d) => {
      if ('stop' in d) {
        const stop = this.view.stops.find((s) => s.id === d.stop);
        return { x: stop?.x ?? 0, y: stop?.y ?? 0 };
      }
      return { x: d.x, y: d.y };
    });
    return { points, colour: this.view.nextLineColour };
  }

  /**
   * The line being drawn as stops for the planner: those so far, and the
   * one a click at `hover` would add (an existing stop or a new one on the
   * street), if any. Undefined outside the line tool or with no stops yet.
   */
  routeStops(
    hover: ToolHit | undefined,
    radius: number,
  ): { stops: KeyedStop[]; hover: KeyedStop | undefined } | undefined {
    if (this.tool !== 'line' || this.draftStops.length === 0) {
      return undefined;
    }
    const keyed = (d: DraftStop): KeyedStop | undefined => {
      if ('stop' in d) {
        const s = this.view.stops.find((v) => v.id === d.stop);
        return s === undefined
          ? undefined
          : { key: `s${String(s.id)}`, edge: s.edge, t: s.t, side: s.side };
      }
      return {
        key: `p${String(d.edge)}:${d.t.toFixed(3)}:${String(d.side)}`,
        edge: d.edge,
        t: d.t,
        side: d.side,
      };
    };
    const stops = this.draftStops.flatMap((d) => keyed(d) ?? []);
    let next: KeyedStop | undefined;
    if (hover !== undefined) {
      const near = this.buildNear(hover, radius);
      if (near !== undefined) {
        // Finishing on the last or first stop adds nothing.
        const ids = this.draftStops.flatMap((d) => ('stop' in d ? [d.stop] : []));
        next = near === ids.at(-1) || near === ids[0] ? undefined : keyed({ stop: near });
      } else if (hover.street !== null) {
        next = keyed(hover.street);
      }
    }
    return { stops, hover: next };
  }

  selectedLine(): LineView | undefined {
    return this.view.lines.find((l) => l.id === this.selection.line);
  }

  selectedDepot(): DepotView | undefined {
    return this.view.depots.find((d) => d.id === this.selection.depot);
  }

  /** Lots already depots, for depotSite's hover preview. */
  depotLots(): Set<number> {
    return new Set(this.view.depots.map((d) => d.lot));
  }

  /** The depot a click at `p` is on, by its lot centre. */
  depotNear(p: { x: number; y: number }, radius: number): DepotView | undefined {
    let best: DepotView | undefined;
    let bestD = Math.max(radius, DEPOT_RADIUS);
    for (const d of this.view.depots) {
      const dist = Math.hypot(d.x - p.x, d.y - p.y);
      if (dist <= bestD) {
        best = d;
        bestD = dist;
      }
    }
    return best;
  }

  /** The bus nearest a click, by where it was last drawn. */
  busNear(
    p: { x: number; y: number },
    radius: number,
  ): { id: number; line: number | undefined } | undefined {
    let best: BusSpot | undefined;
    let bestD = Math.min(Math.max(radius * 0.6, BUS_RADIUS), 20);
    for (const b of this.buses) {
      const d = Math.hypot(b.x - p.x, b.y - p.y);
      if (d <= bestD) {
        best = b;
        bestD = d;
      }
    }
    return best === undefined
      ? undefined
      : { id: best.id, line: best.line >= 0 ? best.line : undefined };
  }

  /** While adding stops: an existing stop goes in now, a new one once the sim has made it. */
  private insertClick(hit: ToolHit, near: number | undefined): Command[] {
    if (near !== undefined) {
      return this.insert(near);
    }
    if (hit.street === null) {
      return [];
    }
    const { x, y, side } = hit.street;
    this.pendingInsert = { x, y, side, age: 0 };
    return [{ type: 'placeStop', x, y, side }];
  }

  /** Puts a stop into the line being added to, where it's the smallest detour. */
  private insert(stop: number): Command[] {
    const line = this.view.lines.find((l) => l.id === this.inserting);
    if (line === undefined || line.stops.includes(stop)) {
      return [];
    }
    const at = (id: number) => this.view.stops.find((s) => s.id === id);
    const target = at(stop);
    if (target === undefined) {
      return [];
    }
    const k = insertAt(line.stops, target, at);
    const stops = [...line.stops.slice(0, k), stop, ...line.stops.slice(k)];
    return [{ type: 'editLine', line: line.id, stops }];
  }

  private lineClick(hit: ToolHit, near: number | undefined): Command[] {
    const placed = this.draftStops.flatMap((d) => ('stop' in d ? [d.stop] : []));
    if (near !== undefined) {
      if (near === placed.at(-1) || (near === placed[0] && this.draftStops.length >= 3)) {
        return this.finish();
      }
      this.draftStops.push({ stop: near });
      return [];
    }
    if (hit.street === null) {
      return [];
    }
    this.draftStops.push(hit.street);
    return [{ type: 'placeStop', x: hit.street.x, y: hit.street.y, side: hit.street.side }];
  }

  private finish(): Command[] {
    const stops = this.draftStops.flatMap((d) => ('stop' in d ? [d.stop] : []));
    if (stops.length < 2) {
      return [];
    }
    this.draftStops = [];
    this.madeLine = stops;
    this.tool = 'select';
    return [{ type: 'createLine', stops }];
  }

  /** The stop a building click at `hit` is on: not the one across the street, which is for the other way. */
  private buildNear(hit: ToolHit, radius: number): number | undefined {
    const near = this.stopNear(hit, radius);
    const across = this.view.stops.find((s) => s.id === near);
    return across !== undefined &&
      across.edge === hit.street?.edge &&
      across.side !== hit.street.side
      ? undefined
      : near;
  }

  /**
   * The stop nearest p within radius: by where its pole stands on the kerb,
   * or, given a side, by its centre-line point among stops on that side
   * (what a placeStop asked for matches).
   */
  private stopNear(p: { x: number; y: number }, radius: number, side?: 1 | -1): number | undefined {
    let best: number | undefined;
    let bestD = radius;
    for (const s of this.view.stops) {
      if (side !== undefined && s.side !== side) {
        continue;
      }
      const d =
        side === undefined
          ? Math.hypot(s.kerbX - p.x, s.kerbY - p.y)
          : Math.hypot(s.x - p.x, s.y - p.y);
      if (d <= bestD) {
        best = s.id;
        bestD = d;
      }
    }
    return best;
  }

  private lineNear(p: { x: number; y: number }, radius: number): LineView | undefined {
    let best: LineView | undefined;
    let bestD = radius;
    for (const line of this.view.lines) {
      const q = line.points;
      for (let i = 0; i + 5 < q.length; i += 3) {
        const d = segmentDistance(p, q[i] ?? 0, q[i + 1] ?? 0, q[i + 3] ?? 0, q[i + 4] ?? 0);
        if (d <= bestD) {
          best = line;
          bestD = d;
        }
      }
    }
    return best;
  }
}

function segmentDistance(
  p: { x: number; y: number },
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.min(Math.max(((p.x - ax) * dx + (p.y - ay) * dy) / len2, 0), 1);
  return Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy));
}
