import type { City } from '@neon-transit/core';
import { cityRoads } from '@neon-transit/core';
import type { DepotJunction } from './depot-junction.ts';
import type { TrackPick } from './commands.ts';
import { joinTram, planTramLink, trackConnection } from '@neon-transit/roadlab/tram.ts';
import type { TramLane, TramLink } from '@neon-transit/roadlab/network.ts';
import { travelDirection, types } from '@neon-transit/roadlab/network.ts';
import type { TrackState } from './tram-track.ts';
import { TramTrack, railPaths, roadTypes, trackSignals } from './tram-track.ts';
import { TRACK_COST_PER_METRE, TRACK_RESALE } from './tuning.ts';
import type { Connector } from './lanes.ts';
import { railKey } from './lanes.ts';
import type { BusNetwork } from './bus-network.ts';

/** Tram track: what can be laid, and laying, linking and removing it. */
export class TransitTrack {
  private readonly w: BusNetwork;

  constructor(w: BusNetwork) {
    this.w = w;
  }

  /** The city's Road Lab network with the track laid so far. */
  private trackGraph() {
    const { network, layout } = cityRoads(this.w.host.city);
    const graph = {
      ...network,
      tramLanes: [...this.w.track.lanes],
      tramLinks: [...this.w.track.links],
    };
    return { graph, layout };
  }

  /** The path through the junction from `from` onto d (lane offsets leave and enter) a tram takes: along the rails, where there are any. */
  tramConnector(from: number, leave: number, d: number, enter: number): Connector {
    return (
      this.w.rails.get(railKey(from, leave, d, enter)) ??
      this.w.host.network.lanes.connector(from, leave, d, enter)
    );
  }

  /** The path vehicle i takes through the junction from `from` onto d: a tram's along its rails. */
  through(i: number, from: number, leave: number, d: number, enter: number): Connector {
    return this.w.garages.isTram(i)
      ? this.tramConnector(from, leave, d, enter)
      : this.w.host.network.lanes.connector(from, leave, d, enter);
  }

  /** Whether street edge e can take track: one vehicles drive, with that lane. */
  trackable(road: number, lane: number): string | undefined {
    const net = this.w.host.network;
    if (road < 0 || road >= net.edgeCount) {
      return 'No street there for track';
    }
    if ((net.carSpeed[2 * road] ?? 0) === 0 && (net.carSpeed[2 * road + 1] ?? 0) === 0) {
      return "Track can't go on that street";
    }
    const type = roadTypes(net)(road);
    if (!Number.isInteger(lane) || lane < 0 || lane >= types[type].lanes) {
      return 'No lane there for track';
    }
    return undefined;
  }

  setTrack(track: TrackState): void {
    this.w.track = track;
    this.w.tram = new TramTrack(this.w.host.network, track);
    this.w.rails = railPaths(this.w.host.city, this.w.track);
    this.w.signals = trackSignals(this.w.host.city, this.w.track);
    this.w.meets.clear();
    this.w.commands.replanAll();
    this.w.commands.changed();
  }

  laneCost(road: number, lane: number): number {
    const k = this.w.tram.find(road, lane);
    const d = k >= 0 ? (this.w.tram.directed[k] ?? 2 * road) : 2 * road;
    return Math.round(this.w.host.network.lanes.laneLength(d) * TRACK_COST_PER_METRE);
  }

  layTrack(road: number, lane: number): boolean {
    const why = this.trackable(road, lane);
    if (why !== undefined) {
      return this.w.commands.refuse(why);
    }
    if (this.w.tram.find(road, lane) >= 0) {
      return this.w.commands.refuse('Track is already laid there');
    }
    const net = this.w.host.network;
    const cost = Math.round(net.lanes.laneLength(2 * road) * TRACK_COST_PER_METRE);
    if (!this.w.commands.spend(cost)) {
      return false;
    }
    this.setTrack({ ...this.w.track, lanes: [...this.w.track.lanes, { road, lane }] });
    return true;
  }

  linkTrack(from: TrackPick, to: TrackPick): boolean {
    for (const end of [from, to]) {
      const why = this.trackable(end.road, end.lane);
      if (why !== undefined) {
        return this.w.commands.refuse(why);
      }
    }
    const { graph, layout } = this.trackGraph();
    let link;
    try {
      link = planTramLink(graph, layout, from, to);
    } catch (error) {
      return this.w.commands.refuse(
        error instanceof Error ? error.message : "Those tracks can't be linked",
      );
    }
    const next = joinTram(graph, link);
    if (next.tramLinks.length === graph.tramLinks.length) {
      return this.w.commands.refuse('Those tracks are already linked');
    }
    const added = next.tramLanes.filter((l) => this.w.tram.find(l.road, l.lane) < 0);
    let cost = 0;
    for (const l of added) {
      cost += Math.round(this.w.host.network.lanes.laneLength(2 * l.road) * TRACK_COST_PER_METRE);
    }
    const rows = trackConnection(graph, layout, link).rows;
    cost += Math.round((rows.at(-1)?.s ?? 0) * TRACK_COST_PER_METRE);
    if (!this.w.commands.spend(cost)) {
      return false;
    }
    this.setTrack({ lanes: next.tramLanes, links: next.tramLinks });
    return true;
  }

  removeTrack(road: number, lane: number): boolean {
    const k = this.w.tram.find(road, lane);
    if (k < 0) {
      return this.w.commands.refuse('No track there');
    }
    const on = (edges: Int32Array, track: Int16Array | undefined): boolean =>
      track !== undefined && edges.some((d, i) => d >> 1 === road && track[i] === lane);
    if (this.w.lines.some((l) => on(l.path.edges, l.path.track))) {
      return this.w.commands.refuse('A tram line runs on this track');
    }
    if ([...this.w.trips.values()].some((t) => on(t.edges, t.track))) {
      return this.w.commands.refuse('A tram is driving on this track');
    }
    if (
      this.w.depots.some(
        (d) =>
          d.mode === 'tram' &&
          d.road === road &&
          this.w.tram.on(2 * road).length + this.w.tram.on(2 * road + 1).length <= 1,
      )
    ) {
      return this.w.commands.refuse('A tram depot needs this track');
    }
    const refund = this.laneCost(road, lane) * TRACK_RESALE;
    this.w.moneyNow += refund;
    this.w.statsNow.capitalSpent -= refund;
    const touches = (p: { road: number; lane: number | null }): boolean =>
      p.road === road && p.lane === lane;
    this.setTrack({
      lanes: this.w.track.lanes.filter((l) => !touches(l)),
      links: this.w.track.links.filter((l) => !touches(l.a) && !touches(l.b)),
    });
    return true;
  }
}

/**
 * The track with a tram depot's road laid on both lanes and linked to the street's at its
 * junction, as far as Road Lab allows, in the city `city` (the old track has the street's
 * track on its split edge only: it carries on over the rest). Undefined when the road
 * can't be linked both into and out of the depot.
 */
export function depotTrack(
  city: City,
  track: TrackState,
  edit: DepotJunction,
): TrackState | undefined {
  const { network, layout } = cityRoads(city);
  const lanes: TramLane[] = [...track.lanes];
  const add = (road: number, lane: number): void => {
    if (!lanes.some((l) => l.road === road && l.lane === lane)) {
      lanes.push({ road, lane });
    }
  };
  for (const l of track.lanes) {
    if (l.road === edit.split) {
      add(edit.rest, l.lane);
    }
  }
  const type = network.roads[edit.road]?.type;
  if (type === undefined) {
    return undefined;
  }
  let graph = { ...network, tramLanes: lanes, tramLinks: [...track.links] };
  const linked: boolean[] = [false, false];
  for (let lane = 0; lane < types[type].lanes; lane++) {
    const into = travelDirection(type, lane) > 0;
    for (const street of lanes.filter((l) => l.road === edit.split || l.road === edit.rest)) {
      const forward = travelDirection(network.roads[street.road]?.type ?? type, street.lane) > 0;
      // A street lane arrives at the junction going forward on the first piece, or backward on the rest.
      const arrives = forward === (street.road === edit.split);
      if (arrives !== into) {
        continue;
      }
      const at = { road: street.road, lane: street.lane, t: forward ? 1 : 0 };
      const there = { road: edit.road, lane, t: 0 };
      const [from, to] = into ? [at, there] : [there, at];
      let link: TramLink;
      try {
        link = planTramLink(graph, layout, from, to);
      } catch {
        continue;
      }
      const next = joinTram(graph, link);
      if (next.tramLinks.length > graph.tramLinks.length) {
        graph = next;
        linked[into ? 0 : 1] = true;
      }
    }
  }
  return linked.every((l) => l) ? { lanes: graph.tramLanes, links: graph.tramLinks } : undefined;
}
