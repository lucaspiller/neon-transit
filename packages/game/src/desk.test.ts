import { describe, expect, it } from 'vitest';
import type { PanelRef } from './desk.ts';
import { inSelection, opening, refOf } from './desk.ts';

const line = (id: number): PanelRef => ({ kind: 'line', id });
const depot = (id: number): PanelRef => ({ kind: 'depot', id });
const bus = (id: number): PanelRef => ({ kind: 'bus', id });

describe('opening panels', () => {
  it('brings a thing already open to the front, from the map or a panel', () => {
    const open = [line(0), depot(1), bus(4)];
    expect(opening(open, depot(1), 'map')).toEqual({ do: 'front', at: 1 });
    expect(opening(open, depot(1), 'panel')).toEqual({ do: 'front', at: 1 });
  });

  it('from the map, swaps the frontmost panel of its kind', () => {
    const open = [line(0), depot(1), line(2)];
    expect(opening(open, line(5), 'map')).toEqual({ do: 'replace', at: 2 });
    expect(opening(open, bus(3), 'map')).toEqual({ do: 'add' });
  });

  it('from inside a panel, adds one and leaves the others open', () => {
    expect(opening([line(0), depot(1)], depot(2), 'panel')).toEqual({ do: 'add' });
  });
});

describe('what the tools picked', () => {
  it('opens a bus over its line, a line over a depot', () => {
    expect(refOf({ bus: 3, line: 0 })).toEqual(bus(3));
    expect(refOf({ stop: 2, line: 0 })).toEqual(line(0));
    expect(refOf({ depot: 1 })).toEqual(depot(1));
    expect(refOf({})).toBeUndefined();
  });

  it('tells a new pick from a step back, so a sold bus does not open its line', () => {
    expect(inSelection({ bus: 3, line: 0 }, line(0))).toBe(true);
    expect(inSelection({ line: 0 }, bus(3))).toBe(false);
  });
});
