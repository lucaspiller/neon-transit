/**
 * Which panels are open and what a click does to them. Pure, so it's
 * tested without a page; panel.ts's Desk does the DOM side.
 *
 * Several panels can be open at once, one per thing. A click on the map
 * swaps the thing in the panel of its kind; opening from inside a panel
 * adds a new one beside it. Either way, a thing already open comes to the
 * front instead.
 */

export type PanelKind = 'line' | 'depot' | 'bus' | 'person' | 'building';

/** The thing a panel shows. */
export interface PanelRef {
  readonly kind: PanelKind;
  readonly id: number;
}

/** What the tools select: a line (and a stop on it), a depot, a bus (and its line) or a person. */
export interface Selected {
  readonly line?: number | undefined;
  readonly stop?: number | undefined;
  readonly depot?: number | undefined;
  readonly bus?: number | undefined;
  /** A citizen, by number. */
  readonly person?: number | undefined;
  /** A building, by its lot. */
  readonly building?: number | undefined;
}

export function sameRef(a: PanelRef | undefined, b: PanelRef | undefined): boolean {
  if (a === undefined || b === undefined) {
    return false;
  }
  return a.kind === b.kind && a.id === b.id;
}

/** The thing a selection opens a panel for: a person, a building, a bus over its line, a line over a depot. */
export function refOf(selection: Selected): PanelRef | undefined {
  if (selection.person !== undefined) {
    return { kind: 'person', id: selection.person };
  }
  if (selection.building !== undefined) {
    return { kind: 'building', id: selection.building };
  }
  if (selection.bus !== undefined) {
    return { kind: 'bus', id: selection.bus };
  }
  if (selection.line !== undefined) {
    return { kind: 'line', id: selection.line };
  }
  return selection.depot === undefined ? undefined : { kind: 'depot', id: selection.depot };
}

/** Whether `ref` was already part of `selection`, so a change to it is a step back, not a pick. */
export function inSelection(selection: Selected, ref: PanelRef): boolean {
  return selection[ref.kind] === ref.id;
}

/**
 * What opening `ref` does to the open panels (`open`, back to front):
 * bring one forward, put it in one in place of what that shows, or add one.
 */
export type Opening =
  | { readonly do: 'front'; readonly at: number }
  | { readonly do: 'replace'; readonly at: number }
  | { readonly do: 'add' };

/** `from` 'map' swaps the frontmost panel of its kind; 'panel' adds one beside. */
export function opening(open: readonly PanelRef[], ref: PanelRef, from: 'map' | 'panel'): Opening {
  const there = open.findIndex((r) => sameRef(r, ref));
  if (there >= 0) {
    return { do: 'front', at: there };
  }
  if (from === 'map') {
    const at = open.findLastIndex((r) => r.kind === ref.kind);
    if (at >= 0) {
      return { do: 'replace', at };
    }
  }
  return { do: 'add' };
}
