import { describe, expect, it } from 'vitest';
import { clampInto, EDGE, GAP, placeNear, placeTip, placeUnder } from './place.ts';

const view = { w: 1600, h: 1000 };
const panel = { w: 320, h: 400 };

describe('placing panels', () => {
  it('opens to the right of the click, centred on it, clear of the thing', () => {
    expect(placeNear({ x: 600, y: 500 }, panel, view)).toEqual({ x: 600 + GAP, y: 300 });
  });

  it('flips to the left when the right has no room', () => {
    expect(placeNear({ x: 1400, y: 500 }, panel, view)).toEqual({ x: 1400 - GAP - 320, y: 300 });
  });

  it('keeps inside the window near its corners', () => {
    expect(placeNear({ x: 50, y: 20 }, panel, view)).toEqual({ x: 50 + GAP, y: EDGE });
    expect(placeNear({ x: 1590, y: 990 }, panel, view)).toEqual({
      x: 1590 - GAP - 320,
      y: 1000 - EDGE - 400,
    });
  });

  it('in a window too narrow for either side, takes the side that spills less', () => {
    const narrow = { w: 500, h: 1000 };
    expect(placeNear({ x: 200, y: 500 }, panel, narrow).x).toBe(500 - EDGE - 320);
  });

  it('clamps a dragged panel back in, keeping its header in view when too tall', () => {
    expect(clampInto({ x: -80, y: 900 }, panel, view)).toEqual({ x: EDGE, y: 1000 - EDGE - 400 });
    expect(clampInto({ x: 100, y: 300 }, { w: 320, h: 1200 }, view)).toEqual({ x: 100, y: EDGE });
  });
});

describe('placing popovers and tips', () => {
  const button = { x: 100, y: 200, w: 30, h: 30 };

  it('puts a confirm under its button, or above near the bottom', () => {
    expect(placeUnder(button, { w: 260, h: 90 }, view)).toEqual({ x: 100, y: 236 });
    expect(placeUnder({ ...button, y: 950 }, { w: 260, h: 90 }, view)).toEqual({ x: 100, y: 854 });
  });

  it('centres a tip above, or below at the top of the window', () => {
    expect(placeTip(button, { w: 100, h: 24 }, view)).toEqual({ x: 65, y: 168 });
    expect(placeTip({ ...button, y: 10 }, { w: 100, h: 24 }, view)).toEqual({ x: 65, y: 48 });
  });
});
