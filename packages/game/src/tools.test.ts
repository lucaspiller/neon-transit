import type { DepotView, LineView, StopView, TransitView } from '@neon-transit/sim';
import { describe, expect, test } from 'vitest';
import type { ToolHit } from './tools.ts';
import { Tools } from './tools.ts';

/** A stop on the right kerb of an eastbound street: its pole 6 m south of the centre line. */
function stop(id: number, x: number, side: 1 | -1 = 1): StopView {
  return {
    id,
    x,
    y: 0,
    z: 0,
    edge: id,
    t: 0.5,
    side,
    dir: 2 * id,
    kerbX: x,
    kerbY: -6 * side,
    buildOut: null,
  };
}

function line(id: number, stops: number[]): LineView {
  return {
    id,
    colour: 0xff00ff,
    mode: 'bus',
    stops,
    fare: 2,
    buses: 0,
    needs: 0,
    depot: -1,
    baseHeadway: 180,
    periods: null,
    targetHeadway: 180,
    headway: Infinity,
    roundTrip: Infinity,
    condition: 1,
    points: Float32Array.of(0, 0, 0, 500, 0, 0),
    edges: new Int32Array(0),
    lanes: new Float32Array(0),
    peakNeeds: 0,
    length: 0,
    visits: [],
    depotTimes: [],
  };
}

function depot(id: number, x: number, y: number): DepotView {
  return {
    id,
    lot: 100 + id,
    lots: [100 + id, 200 + id],
    shed: { x, y, dx: 0, dy: 1, width: 30, depth: 20 },
    mode: 'bus',
    x,
    y,
    z: 0,
    road: 0,
    gateX: x,
    gateY: y - 20,
    endX: x,
    endY: y - 10,
    spaces: 20,
    buses: 0,
    inDepot: 0,
    spares: 0,
    lines: [],
  };
}

function network(
  stops: StopView[],
  lines: LineView[] = [],
  version = 1,
  depots: DepotView[] = [],
): TransitView {
  return {
    version,
    stops,
    track: { lanes: [], links: [] },
    lines,
    depots,
    profile: [1, 1.5, 2, 3],
    period: 0,
    nextLineColour: 0x00ffff,
  };
}

/** A click at (x, y) by street `edge`: south of the street (y < 0) is its right kerb. */
const at = (x: number, y = -6, edge = -1): ToolHit => ({
  x,
  y,
  street: { edge, t: 0.5, x, y: 0, side: y > 0 ? -1 : 1 },
});

describe('the line tool', () => {
  test('clicks on stops in order, then the last again, make a line', () => {
    const tools = new Tools();
    tools.update(network([stop(0, 0), stop(1, 200), stop(2, 400)]));
    tools.setTool('line');
    expect(tools.click(at(2), false, 10)).toEqual([]);
    expect(tools.click(at(198), false, 10)).toEqual([]);
    expect(tools.click(at(401), false, 10)).toEqual([]);
    expect(tools.draft()?.points).toHaveLength(3);
    expect(tools.click(at(400), false, 10)).toEqual([{ type: 'createLine', stops: [0, 1, 2] }]);
    // Selected once the sim has made it.
    tools.update(network([stop(0, 0), stop(1, 200), stop(2, 400)], [line(5, [0, 1, 2])], 2));
    expect(tools.selection.line).toBe(5);
  });

  test('clicking the first stop again finishes it too', () => {
    const tools = new Tools();
    tools.update(network([stop(0, 0), stop(1, 200), stop(2, 400)]));
    tools.setTool('line');
    for (const x of [0, 200, 400]) {
      tools.click(at(x), false, 10);
    }
    expect(tools.click(at(0), false, 10)).toEqual([{ type: 'createLine', stops: [0, 1, 2] }]);
  });

  test('a click on a bare street places a stop and uses it once it shows', () => {
    const tools = new Tools();
    tools.update(network([stop(0, 0)]));
    tools.setTool('line');
    tools.click(at(0), false, 10);
    expect(tools.click(at(300, 5), false, 10)).toEqual([
      { type: 'placeStop', x: 300, y: 0, side: -1 },
    ]);
    // A stop on the near kerb at the same spot isn't the one asked for.
    tools.update(network([stop(0, 0), stop(1, 301)], [], 2));
    expect(tools.key('Enter')).toEqual([]);
    tools.update(network([stop(0, 0), stop(1, 301), stop(2, 301, -1)], [], 3));
    expect(tools.key('Enter')).toEqual([{ type: 'createLine', stops: [0, 2] }]);
  });

  test('a stop the sim refused drops out of the draft', () => {
    const tools = new Tools();
    tools.update(network([stop(0, 0)]));
    tools.setTool('line');
    tools.click(at(0), false, 10);
    tools.click(at(300), false, 10);
    for (let i = 0; i < 5; i++) {
      tools.update(network([stop(0, 0)]));
    }
    expect(tools.draft()?.points).toHaveLength(1);
    expect(tools.key('Enter')).toEqual([]);
  });
});

describe('the other tools', () => {
  test('stops go on the street point, on the kerb clicked, and shift-click takes them off', () => {
    const tools = new Tools();
    tools.update(network([stop(0, 0)]));
    tools.setTool('stop');
    expect(tools.click(at(250, 8), false, 10)).toEqual([
      { type: 'placeStop', x: 250, y: 0, side: -1 },
    ]);
    // Across the street from stop 0: a stop for the other way, however wide the pick radius.
    expect(tools.click(at(0, 6, 0), false, 40)).toEqual([
      { type: 'placeStop', x: 0, y: 0, side: -1 },
    ]);
    expect(tools.click(at(0, -4, 0), false, 40)).toEqual([]);
    expect(tools.click(at(3), true, 10)).toEqual([{ type: 'removeStop', stop: 0 }]);
    expect(tools.click(at(3), false, 10)).toEqual([]);
  });

  test('looking selects the line under the cursor', () => {
    const tools = new Tools();
    tools.update(network([stop(0, 0), stop(1, 500)], [line(3, [0, 1])]));
    tools.click(at(250, 4), false, 10);
    expect(tools.selectedLine()?.id).toBe(3);
    tools.click(at(250, 40), false, 10);
    expect(tools.selectedLine()).toBeUndefined();
  });
});

describe('the depot tool', () => {
  test('a click asks for a depot there, and the new one is selected once it shows', () => {
    const tools = new Tools();
    tools.update(network([], [], 1, [depot(0, 0, 0)]));
    tools.setTool('depot');
    expect(tools.click(at(500, 500), false, 10)).toEqual([{ type: 'placeDepot', x: 500, y: 500 }]);
    tools.update(network([], [], 2, [depot(0, 0, 0), depot(1, 510, 490)]));
    expect(tools.selectedDepot()?.id).toBe(1);
    expect(tools.depotLots()).toEqual(new Set([100, 200, 101, 201]));
  });

  test('a click on a depot selects it, and shift-click closes it', () => {
    const tools = new Tools();
    tools.update(network([], [], 1, [depot(4, 300, 300)]));
    tools.setTool('depot');
    expect(tools.click(at(310, 290), false, 10)).toEqual([]);
    expect(tools.selectedDepot()?.id).toBe(4);
    expect(tools.click(at(310, 290), true, 10)).toEqual([{ type: 'removeDepot', depot: 4 }]);
    expect(tools.click(at(900, 900), true, 10)).toEqual([]);
    tools.update(network([], [], 2, []));
    expect(tools.selectedDepot()).toBeUndefined();
  });

  test('looking at a depot selects it', () => {
    const tools = new Tools();
    tools.update(network([], [], 1, [depot(2, 300, 300)]));
    tools.click(at(305, 300), false, 10);
    expect(tools.selection).toEqual({ depot: 2 });
  });
});

describe('the panels’ modes', () => {
  test('a click on a building selects it, unless a line is right by the click', () => {
    const tools = new Tools();
    tools.update(network([stop(0, 0), stop(1, 500)], [line(2, [0, 1])]));
    // 15 m off the line: on the street that's the line, on a building it's the building.
    tools.click(at(250, -15), false, 20);
    expect(tools.selection).toMatchObject({ line: 2 });
    tools.click({ ...at(250, -15), lot: 4 }, false, 20);
    expect(tools.selection).toEqual({ building: 4 });
    // Right on the street, the line wins.
    tools.click({ ...at(250, -3), lot: 4 }, false, 20);
    expect(tools.selection).toMatchObject({ line: 2 });
    // Nothing there: nothing selected.
    tools.click(at(250, -300), false, 20);
    expect(tools.selection).toEqual({ line: undefined });
  });

  test('Escape drops a tool back to looking, a line being drawn first', () => {
    const tools = new Tools();
    tools.update(network([stop(0, 0), stop(1, 200)], []));
    tools.setTool('stop');
    tools.key('Escape');
    expect(tools.tool).toBe('select');
    tools.setTool('line');
    tools.click(at(0), false, 10);
    expect(tools.draft()).toBeDefined();
    tools.key('Escape');
    expect(tools.tool).toBe('line');
    expect(tools.draft()).toBeUndefined();
    tools.key('Escape');
    expect(tools.tool).toBe('select');
  });

  test('a click on a bus selects it over the line it runs on; Escape steps back to the line', () => {
    const tools = new Tools();
    tools.update(network([stop(0, 0), stop(1, 200)], [line(2, [0, 1])]));
    tools.setBuses([{ id: 7, x: 100, y: -3, line: 2 }]);
    tools.click(at(102), false, 10);
    expect(tools.selection).toMatchObject({ bus: 7, line: 2 });
    tools.key('Escape');
    expect(tools.selection).toMatchObject({ bus: undefined, line: 2 });
    // A bus that's been sold lets go.
    tools.click(at(102), false, 10);
    tools.setBuses([], new Set());
    expect(tools.selection.bus).toBeUndefined();
  });

  test('adding stops puts each where the detour is smallest, a new one once it shows', () => {
    const tools = new Tools();
    const stops = [stop(0, 0), stop(1, 200), stop(2, 400)];
    tools.update(network(stops, [line(1, [0, 2])]));
    tools.addStops(1);
    expect(tools.click(at(200), false, 10)).toEqual([
      { type: 'editLine', line: 1, stops: [0, 1, 2] },
    ]);
    expect(tools.click(at(300), false, 10)).toEqual([{ type: 'placeStop', x: 300, y: 0, side: 1 }]);
    tools.update(network([...stops, stop(3, 300)], [line(1, [0, 1, 2])], 2));
    expect(tools.drain()).toEqual([{ type: 'editLine', line: 1, stops: [0, 1, 3, 2] }]);
    tools.key('Escape');
    expect(tools.inserting).toBeUndefined();
    expect(tools.selection.line).toBe(1);
  });

  test('picking a depot for a line makes the clicked depot its home', () => {
    const tools = new Tools();
    tools.update(network([stop(0, 0)], [line(0, [0])], 1, [depot(0, 0, 500), depot(1, 900, 500)]));
    tools.pickDepot(0);
    expect(tools.tool).toBe('depot');
    expect(tools.click({ x: 905, y: 500, street: null }, false, 10)).toEqual([
      { type: 'setLineDepot', line: 0, depot: 1 },
    ]);
    expect(tools.tool).toBe('select');
    expect(tools.selection.line).toBe(0);
  });
});

describe('the track tool', () => {
  const lane = { x: 0, y: 0 };
  const onLane = (road: number, kind: 'link' | 'lay' | 'pick'): ToolHit => ({
    ...at(0),
    track: { road, lane: 3, t: 0.5 },
    trackStep: {
      kind,
      lanes: [[lane, lane]],
      curves: [],
      links:
        kind === 'link'
          ? [0, 1].map((k) => ({
              from: { road: road - 2 + k, lane: 3, t: 1 },
              to: { road: road - 1 + k, lane: 3, t: 0 },
            }))
          : [],
    },
  });

  test('lays a lane, then links the lanes on to the next, and picks laid track to link from', () => {
    const tools = new Tools();
    tools.setTool('track');
    expect(tools.click(onLane(0, 'lay'), false, 10)).toEqual([
      { type: 'layTrack', road: 0, lane: 3 },
    ]);
    // Two lanes on: one linkTrack per link, each laying the lanes it needs.
    expect(tools.click(onLane(2, 'link'), false, 10)).toEqual([
      { type: 'linkTrack', from: { road: 0, lane: 3, t: 1 }, to: { road: 1, lane: 3, t: 0 } },
      { type: 'linkTrack', from: { road: 1, lane: 3, t: 1 }, to: { road: 2, lane: 3, t: 0 } },
    ]);
    expect(tools.trackStart).toEqual({ road: 2, lane: 3, t: 0.5 });
    // Laid track picks, and costs nothing: the next click links on from it.
    expect(tools.click(onLane(4, 'pick'), false, 10)).toEqual([]);
    expect(tools.trackStart).toEqual({ road: 4, lane: 3, t: 0.5 });
    tools.key('Escape');
    expect(tools.trackStart).toBeUndefined();
    // Shift-click takes a lane up.
    expect(tools.click(onLane(4, 'pick'), true, 10)).toEqual([
      { type: 'removeTrack', road: 4, lane: 3 },
    ]);
  });
});
