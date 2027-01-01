import './style.css';
import { trackDirection } from '@neon-transit/sim';
import type { ToolName } from './tools.ts';
import { state, tools } from './game-state.ts';

export const TOOL_HINTS: Readonly<Record<ToolName, string>> = {
  select: 'Click a line or stop to see it · V switches map and city',
  stop: 'Click a street to put a stop on it (300) · shift-click a stop to remove it',
  line: 'Click stops in order · Enter or the last again to finish; buses come back round · Esc drops it',
  depot: 'Click a big lot on a main street to make it a depot · shift-click a depot to close it',
  track:
    'Track: click a lane to lay it, one way; the next lane links on through the junction · click laid track to pick it · shift-click takes it up',
};

/** What a Track tool click under the cursor would do, set as it moves (see showTrackGhost). */
export const trackHover: { text: string | undefined } = { text: undefined };

/** The Track tool's hint: what a click under the cursor does, else what's picked, if anything. */
export function trackHint(): string {
  if (trackHover.text !== undefined) {
    return trackHover.text;
  }
  const start = tools.trackStart;
  if (start === undefined) {
    return TOOL_HINTS.track;
  }
  const way =
    state.currentCity === undefined ? 1 : trackDirection(state.currentCity, start.road, start.lane);
  return `Track · street ${String(start.road)} (${way > 0 ? 'with' : 'against'} it) picked: click a lane across its junction to lay and link it · Esc lets go`;
}

/** The Line and Depot tools' hint for trams. */
export const TRAM_HINTS: Partial<Record<ToolName, string>> = {
  line: 'Tram line: click stops in order on laid track · trams only take linked track · Enter finishes',
  depot:
    "Tram depot: click a big lot on a street · it lays the street's track if there's none · trams leave and come back by track",
};
