import './style.css';
import { trackDirection } from '@neon-transit/sim';
import type { ToolName } from './tools.ts';
import { state, tools } from './game-state.ts';

export const TOOL_HINTS: Readonly<Record<ToolName, string>> = {
  select: 'Click a line or stop to see it · V switches map and city',
  stop: 'Click a street to put a stop on it (300) · shift-click a stop to remove it',
  line: 'Click stops in order · Enter or the last again to finish; buses come back round · Esc drops it',
  close: 'Click a street to close it to cars, shift-click to open it',
  depot: 'Click a big lot on a main street to make it a depot · shift-click a depot to close it',
  track: 'Track · lay: click a lane to lay track along it, one way · shift-click takes it up',
};

/** The Track tool's hint, step by step as in Road Lab. */
export function trackHint(): string {
  if (tools.trackMode === 'lay') {
    return TOOL_HINTS.track;
  }
  const start = tools.trackStart;
  if (start === undefined) {
    return 'Track · link, step 1 of 2: click a lane where it runs into a junction';
  }
  const way =
    state.currentCity === undefined ? 1 : trackDirection(state.currentCity, start.road, start.lane);
  return `Track · link, step 2 of 2: click the lane to turn onto (from street ${String(start.road)}, ${way > 0 ? 'with' : 'against'} it) · Esc drops it`;
}

/** The Line and Depot tools' hint for trams. */
export const TRAM_HINTS: Partial<Record<ToolName, string>> = {
  line: 'Tram line: click stops in order on laid track · trams only take linked track · Enter finishes',
  depot: 'Tram depot: click a big lot on a street with track · trams leave and come back by track',
};
