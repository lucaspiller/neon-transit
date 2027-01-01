import type { City } from '@neon-transit/core';
import type { StreetKind } from '@neon-transit/core';
import { KERB_HALF, cityRoads, lotsOutline } from '@neon-transit/core';
import { linkTrack, visibleLaneTrack } from '@neon-transit/roadlab/tram.ts';
import type { Mesh, Vector3 } from 'three';
import { BufferAttribute, BufferGeometry, Group, Points, ShaderMaterial } from 'three';
import type {
  MapDepotGhost,
  MapDraft,
  MapSelection,
  MapTrackGhost,
  MapTransitState,
} from './map-view.ts';
import { rgb, setUniform } from './map-style.ts';
import type { Segment } from './map-streets.ts';
import { TRACK_COLOUR, createSegments } from './map-streets.ts';

export const BUS_LENGTH = 12;

export const STOP_RING = 0xf4f8ff;

/** Depots: white like the stops, the picked one pink, the Depot tool's lot dashed. */
export const DEPOT_COLOR = 0xf4f8ff;

export const DEPOT_MARKED = 0xff40d8;

export const DEPOT_GHOST = 0xffd400;

/** How strongly the lots a depot could go on are outlined. */
const DEPOT_OPEN_OPACITY = 0.4;

/** A bus with no line (driving home from one removed). */
export const NO_LINE = 0x8a8fa3;

/** Buses driving between their depot and their line, against ones on it. */
export const OFF_LINE_DIM = 0.45;

/**
 * The player's network over the map: each line's route as a glowing
 * stroke in its colour, stops as rings that swell with the queue, buses as
 * small oriented bodies that fill up from the back as they load.
 */
export function createTransit(city: City): {
  group: Group;
  set: (state: MapTransitState) => void;
  setDraft: (draft: MapDraft | undefined) => void;
  setSelection: (selection: MapSelection) => void;
  setDepotGhost: (ghost: MapDepotGhost | undefined) => void;
  setDepotOpen: (lots: readonly number[] | undefined) => void;
  setTrackGhost: (ghost: MapTrackGhost | undefined) => void;
  resize: (metresPerPixel: number, pixelRatio: number) => void;
  dispose: () => void;
} {
  const group = new Group();
  let routes: Mesh<BufferGeometry, ShaderMaterial>[] = [];
  let draft: Mesh<BufferGeometry, ShaderMaterial> | undefined;
  let depotGhost: Mesh<BufferGeometry, ShaderMaterial> | undefined;
  /** What the ghost shows now (its lot and road), so an unchanged one isn't rebuilt. */
  let ghostKey: string | undefined;
  /** The lots a depot could go on, outlined faintly while the Depot tool is out, and which they are. */
  let depotOpen: Mesh<BufferGeometry, ShaderMaterial> | undefined;
  /** The Track tool's ghost, and what it shows. */
  let trackGhost: Mesh<BufferGeometry, ShaderMaterial> | undefined;
  let trackGhostKey: string | undefined;
  let openKey: string | undefined;
  let version = -1;
  let selectedLine: number | undefined;
  let selectedStop: number | undefined;
  let selectedBus: number | undefined;
  let selectedDepot: number | undefined;
  let lastState: MapTransitState | undefined;
  let scale = { metresPerPixel: 1, pixelRatio: 1 };

  const stopGeometry = new BufferGeometry();
  const stopMaterial = new ShaderMaterial({
    uniforms: {
      ring: { value: rgb(STOP_RING) },
      pixelRatio: { value: 1 },
      metresPerPixel: { value: 1 },
    },
    vertexShader: /* glsl */ `
      uniform float pixelRatio, metresPerPixel;
      attribute float waiting, marked;
      varying float vMarked;
      void main() {
        // 10 m across, never under 9 px, swelling to about twice that with a crowd.
        float grow = 1.0 + 0.9 * sqrt(min(waiting, 80.0) / 80.0);
        gl_PointSize = max(10.0 / metresPerPixel, 9.0) * grow * (1.0 + 0.35 * marked) * pixelRatio;
        vMarked = marked;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 ring;
      varying float vMarked;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        if (r > 1.0) discard;
        float band = smoothstep(0.55, 0.65, r) * (1.0 - smoothstep(0.88, 1.0, r));
        vec3 inside = mix(vec3(0.02, 0.02, 0.06), vec3(1.0, 0.25, 0.85), vMarked);
        gl_FragColor = vec4(mix(inside, ring, band), max(band, 0.85 * (1.0 - smoothstep(0.55, 0.65, r))));
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const stops = new Points(stopGeometry, stopMaterial);
  stops.frustumCulled = false;

  const busGeometry = new BufferGeometry();
  const busMaterial = new ShaderMaterial({
    uniforms: { pixelRatio: { value: 1 }, metresPerPixel: { value: 1 } },
    vertexShader: /* glsl */ `
      uniform float pixelRatio, metresPerPixel;
      attribute vec3 tint;
      attribute float heading, fill, worn;
      varying vec3 vColor;
      varying float vHeading, vFill, vWorn;
      void main() {
        vWorn = worn;
        // The sprite holds the bus at any heading: its length, never under 22 px.
        gl_PointSize = max(${BUS_LENGTH.toFixed(1)} * 1.3 / metresPerPixel, 22.0) * pixelRatio;
        vColor = tint;
        vHeading = heading;
        vFill = fill;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vHeading, vFill, vWorn;
      void main() {
        vec2 p = gl_PointCoord - 0.5;
        p.y = -p.y;
        float c = cos(vHeading), s = sin(vHeading);
        // Into the bus's frame: x forward, y to the left.
        vec2 q = vec2(c * p.x + s * p.y, -s * p.x + c * p.y);
        vec2 extent = vec2(0.4, 0.15);
        vec2 d = abs(q) - extent;
        float outside = max(d.x, d.y);
        if (outside > 0.07) discard;
        // A dark outline lifts the bus off its own route, drawn in the same colour.
        float edge = 1.0 - smoothstep(0.05, 0.07, outside);
        float shell = smoothstep(-0.01, 0.01, outside);
        // Loaded from the back: the filled share burns white-hot.
        float loaded = step((q.x + extent.x) / (2.0 * extent.x), vFill);
        vec3 body = mix(mix(vColor, vec3(1.0), 0.25), vec3(1.0), loaded * 0.85);
        // A worn bus's outline smoulders from dark to rust red.
        vec3 outline = mix(vec3(0.01, 0.01, 0.04), vec3(0.85, 0.18, 0.05), vWorn);
        gl_FragColor = vec4(mix(body, outline, shell), edge);
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const buses = new Points(busGeometry, busMaterial);
  buses.frustumCulled = false;

  // A depot's glyph: a rounded square with a garage door, at the lot centre.
  const depotGeometry = new BufferGeometry();
  const depotMaterial = new ShaderMaterial({
    uniforms: { pixelRatio: { value: 1 }, metresPerPixel: { value: 1 } },
    vertexShader: /* glsl */ `
      uniform float pixelRatio, metresPerPixel;
      attribute vec3 tint;
      varying vec3 vColor;
      void main() {
        // A fixed size, so up close it sits small inside the garage's footprint.
        gl_PointSize = 16.0 * pixelRatio;
        vColor = tint;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      void main() {
        vec2 p = (gl_PointCoord - 0.5) * 2.0;
        vec2 d = abs(p) - vec2(0.72);
        float box = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - 0.18;
        if (box > 0.06) discard;
        float rim = smoothstep(-0.2, -0.12, box);
        // Door slats across the lower part (point coordinates run downwards).
        float door = step(abs(p.x), 0.5) * step(-0.25, p.y) * step(p.y, 0.62);
        float slat = door * step(0.5, fract((p.y + 0.25) * 4.5));
        vec3 dark = vec3(0.02, 0.02, 0.06);
        vec3 c = mix(dark, vColor, max(rim, slat * 0.85));
        gl_FragColor = vec4(c, 1.0 - smoothstep(0.0, 0.06, box));
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const depotGlyphs = new Points(depotGeometry, depotMaterial);
  depotGlyphs.frustumCulled = false;
  let depotLines: Mesh<BufferGeometry, ShaderMaterial>[] = [];
  group.add(stops, buses, depotGlyphs);

  function order(): void {
    let n = 0;
    for (const mesh of routes) {
      mesh.renderOrder = 100 + n++;
    }
    for (const mesh of depotLines) {
      mesh.renderOrder = 100 + n++;
    }
    if (depotOpen !== undefined) {
      depotOpen.renderOrder = 100 + n++;
    }
    if (depotGhost !== undefined) {
      depotGhost.renderOrder = 100 + n++;
    }
    if (trackGhost !== undefined) {
      trackGhost.renderOrder = 100 + n++;
    }
    if (draft !== undefined) {
      draft.renderOrder = 100 + n++;
    }
    depotGlyphs.renderOrder = 100 + n++;
    stops.renderOrder = 100 + n++;
    buses.renderOrder = 100 + n;
  }

  /** The outline round some lots standing together, as segments. */
  function lotOutline(
    lots: readonly number[],
    color: Vector3,
    width: number,
    dashed: boolean,
  ): Segment[] {
    return lotsOutline(city, lots).map(([ax, ay, bx, by]) => ({
      ax,
      ay,
      bx,
      by,
      width,
      minPixels: 2,
      color,
      dashed,
    }));
  }

  /**
   * The garage's footprint as the 3D view builds it: its front, broken by
   * the bay door, the access road's width, with a bright post either side, and the walls running back into the lot.
   */
  function shedOutline(
    depot: NonNullable<MapTransitState['transit']['depots']>[number],
    color: Vector3,
    out: Segment[],
  ): void {
    // From the shed's back to its door, out to the street.
    const { shed } = depot;
    const ux = -shed.dx;
    const uy = -shed.dy;
    const L = shed.depth / 2;
    const W = shed.width / 2;
    // The door is as wide as the access road, kerb to kerb.
    const door = Math.min(KERB_HALF[(city.edges.kind[depot.road] ?? 0) as StreetKind], W - 1);
    // Relative to the shed's centre.
    const at = (a: number, c: number): [number, number] => [
      shed.x + ux * a - uy * c,
      shed.y + uy * a + ux * c,
    ];
    const wall = color.clone().multiplyScalar(0.75);
    const line = (p: [number, number], q: [number, number], c: Vector3, width: number): void => {
      out.push({
        ax: p[0],
        ay: p[1],
        bx: q[0],
        by: q[1],
        width,
        minPixels: 1.5,
        color: c,
        dashed: false,
      });
    };
    line(at(-L, -W), at(-L, W), wall, 1.4);
    line(at(-L, W), at(L, W), wall, 1.4);
    line(at(L, -W), at(-L, -W), wall, 1.4);
    line(at(L, W), at(L, door), wall, 1.4);
    line(at(L, -door), at(L, -W), wall, 1.4);
    // Door posts, sticking out a little so the opening reads at any zoom.
    line(at(L - 1.5, door), at(L + 1.5, door), color, 2.2);
    line(at(L - 1.5, -door), at(L + 1.5, -door), color, 2.2);
  }

  /** Each depot's lot outlined, its garage at the end of its road, and its glyph. */
  function buildDepots(state: MapTransitState): void {
    for (const mesh of depotLines) {
      group.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    depotLines = [];
    const list = state.transit.depots ?? [];
    const glows: Segment[] = [];
    const cores: Segment[] = [];
    const positions = new Float32Array(list.length * 3);
    const tint = new Float32Array(list.length * 3);
    list.forEach((depot, i) => {
      const color = rgb(depot.id === selectedDepot ? DEPOT_MARKED : DEPOT_COLOR);
      glows.push(...lotOutline(depot.lots, color.clone().multiplyScalar(0.45), 8, false));
      cores.push(...lotOutline(depot.lots, color, 1.6, false));
      shedOutline(depot, color, cores);
      positions.set([depot.x, depot.y, 0], i * 3);
      tint.set([color.x, color.y, color.z], i * 3);
    });
    if (list.length > 0) {
      depotLines = [
        createSegments(glows, { profile: 'glow', widthScale: 1, opacity: 0.8, cap: 1 }),
        createSegments(cores, { profile: 'solid', widthScale: 1, opacity: 1, cap: 1 }),
      ];
      for (const mesh of depotLines) {
        setUniform(mesh.material, 'metresPerPixel', scale.metresPerPixel);
      }
      group.add(...depotLines);
    }
    depotGeometry.setAttribute('position', new BufferAttribute(positions, 3));
    depotGeometry.setAttribute('tint', new BufferAttribute(tint, 3));
    depotGeometry.setDrawRange(0, list.length);
    order();
  }

  function buildRoutes(state: MapTransitState): void {
    for (const mesh of routes) {
      group.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    const glows: Segment[] = [];
    const cores: Segment[] = [];
    // Tram track under the lines, in Road Lab's track colour.
    const track = state.transit.track;
    if (track !== undefined && track.lanes.length > 0) {
      const roads = cityRoads(city);
      const graph = { ...roads.network, tramLanes: [...track.lanes], tramLinks: [...track.links] };
      const runs = track.lanes.map((lane) => visibleLaneTrack(graph, roads.layout, lane));
      for (const link of track.links) {
        try {
          runs.push(linkTrack(graph, roads.layout, link));
        } catch {
          // The roads no longer fit this link.
        }
      }
      for (const rows of runs) {
        for (let i = 1; i < rows.length; i++) {
          const a = rows[i - 1]?.p ?? { x: 0, y: 0 };
          const b = rows[i]?.p ?? a;
          cores.push({
            ax: a.x,
            ay: -a.y,
            bx: b.x,
            by: -b.y,
            width: 1.8,
            minPixels: 1.5,
            color: TRACK_COLOUR,
            dashed: false,
          });
        }
      }
    }
    for (const line of state.transit.lines) {
      const dim = selectedLine !== undefined && selectedLine !== line.id;
      const colour = rgb(line.colour).multiplyScalar(dim ? 0.3 : 1);
      const p = line.points;
      for (let i = 0; i + 5 < p.length; i += 3) {
        const ends = { ax: p[i] ?? 0, ay: p[i + 1] ?? 0, bx: p[i + 3] ?? 0, by: p[i + 4] ?? 0 };
        glows.push({
          ...ends,
          width: 16,
          minPixels: 12,
          color: colour.clone().multiplyScalar(0.5),
          dashed: false,
        });
        cores.push({ ...ends, width: 4, minPixels: 3, color: colour, dashed: false });
      }
    }
    routes = [
      createSegments(glows, { profile: 'glow', widthScale: 1, opacity: 0.8, cap: 1 }),
      createSegments(cores, { profile: 'solid', widthScale: 1, opacity: 1, cap: 1 }),
    ];
    for (const mesh of routes) {
      setUniform(mesh.material, 'metresPerPixel', scale.metresPerPixel);
    }
    group.add(...routes);
    order();
  }

  function setStops(state: MapTransitState): void {
    const list = state.transit.stops;
    const positions = new Float32Array(list.length * 3);
    const waiting = new Float32Array(list.length);
    const marked = new Float32Array(list.length);
    list.forEach((stop, i) => {
      positions.set([stop.x, stop.y, 0], i * 3);
      waiting[i] = state.stopWaiting[i] ?? 0;
      marked[i] = stop.id === selectedStop ? 1 : 0;
    });
    stopGeometry.setAttribute('position', new BufferAttribute(positions, 3));
    stopGeometry.setAttribute('waiting', new BufferAttribute(waiting, 1));
    stopGeometry.setAttribute('marked', new BufferAttribute(marked, 1));
    stopGeometry.setDrawRange(0, list.length);
  }

  function setBuses(state: MapTransitState): void {
    const n = state.busCount;
    const colours = new Map(state.transit.lines.map((l) => [l.id, l.colour]));
    const positions = new Float32Array(n * 3);
    const tint = new Float32Array(n * 3);
    const heading = new Float32Array(n);
    const fill = new Float32Array(n);
    const worn = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      positions.set([state.busX[i] ?? 0, state.busY[i] ?? 0, 0], i * 3);
      const line = state.busLine[i] ?? -1;
      // A picked bus stands out from the rest; else the picked line's buses do.
      const dim =
        selectedBus !== undefined
          ? state.busId?.[i] !== selectedBus
          : selectedLine !== undefined && selectedLine !== line;
      const offLine = (state.busMode?.[i] ?? 2) !== 2;
      const c = rgb(colours.get(line) ?? NO_LINE)
        .multiplyScalar(dim ? 0.4 : 1)
        .multiplyScalar(offLine ? OFF_LINE_DIM : 1);
      tint.set([c.x, c.y, c.z], i * 3);
      heading[i] = state.busHeading[i] ?? 0;
      fill[i] = (state.busLoad[i] ?? 0) / Math.max(state.busCapacity[i] ?? 1, 1);
      // Nothing until it's due for the depot (0.6), full rust by 0.2.
      const condition = state.busCondition?.[i] ?? 1;
      worn[i] = Math.min(Math.max((0.6 - condition) / 0.4, 0), 1);
    }
    busGeometry.setAttribute('position', new BufferAttribute(positions, 3));
    busGeometry.setAttribute('tint', new BufferAttribute(tint, 3));
    busGeometry.setAttribute('heading', new BufferAttribute(heading, 1));
    busGeometry.setAttribute('fill', new BufferAttribute(fill, 1));
    busGeometry.setAttribute('worn', new BufferAttribute(worn, 1));
    busGeometry.setDrawRange(0, n);
  }

  function set(state: MapTransitState): void {
    lastState = state;
    if (state.transit.version !== version) {
      version = state.transit.version;
      buildRoutes(state);
      buildDepots(state);
    }
    setStops(state);
    setBuses(state);
  }

  return {
    group,
    set,
    setDraft(next) {
      if (draft !== undefined) {
        group.remove(draft);
        draft.geometry.dispose();
        draft.material.dispose();
        draft = undefined;
      }
      if (next === undefined || next.points.length === 0) {
        return;
      }
      const colour = rgb(next.colour);
      const pts = next.points;
      const segments: Segment[] = [];
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i] ?? { x: 0, y: 0 };
        const b = pts[i + 1] ?? { x: 0, y: 0 };
        segments.push({
          ax: a.x,
          ay: a.y,
          bx: b.x,
          by: b.y,
          width: 3,
          minPixels: 3,
          color: colour,
          dashed: true,
        });
      }
      draft = createSegments(segments, { profile: 'solid', widthScale: 1, opacity: 0.9 });
      setUniform(draft.material, 'metresPerPixel', scale.metresPerPixel);
      group.add(draft);
      order();
    },
    setSelection(selection) {
      selectedLine = selection.line;
      selectedStop = selection.stop;
      selectedDepot = selection.depot;
      selectedBus = selection.bus;
      if (lastState !== undefined) {
        buildRoutes(lastState);
        buildDepots(lastState);
        set(lastState);
      }
    },
    setDepotGhost(ghost) {
      const key = ghost === undefined ? undefined : JSON.stringify(ghost);
      if (key === ghostKey) {
        return;
      }
      ghostKey = key;
      if (depotGhost !== undefined) {
        group.remove(depotGhost);
        depotGhost.geometry.dispose();
        depotGhost.material.dispose();
        depotGhost = undefined;
      }
      if (ghost === undefined) {
        return;
      }
      const segments = lotOutline(ghost.lots, rgb(DEPOT_GHOST), 2.5, true);
      if (ghost.junction !== undefined && ghost.end !== undefined) {
        // The planned access road, dashed like the lot.
        segments.push({
          ax: ghost.junction.x,
          ay: ghost.junction.y,
          bx: ghost.end.x,
          by: ghost.end.y,
          width: 2.5,
          minPixels: 2,
          color: rgb(DEPOT_GHOST),
          dashed: true,
        });
      }
      depotGhost = createSegments(segments, {
        profile: 'solid',
        widthScale: 1,
        opacity: 1,
        cap: 1,
      });
      setUniform(depotGhost.material, 'metresPerPixel', scale.metresPerPixel);
      group.add(depotGhost);
      order();
    },
    setTrackGhost(ghost) {
      const key = ghost === undefined ? undefined : JSON.stringify(ghost);
      if (key === trackGhostKey) {
        return;
      }
      trackGhostKey = key;
      if (trackGhost !== undefined) {
        group.remove(trackGhost);
        trackGhost.geometry.dispose();
        trackGhost.material.dispose();
        trackGhost = undefined;
      }
      if (ghost === undefined) {
        return;
      }
      const segments: Segment[] = [];
      for (const line of ghost.lines) {
        const color = rgb(line.colour);
        for (let i = 1; i < line.points.length; i++) {
          const a = line.points[i - 1] ?? { x: 0, y: 0 };
          const b = line.points[i] ?? a;
          segments.push({
            ax: a.x,
            ay: a.y,
            bx: b.x,
            by: b.y,
            width: 2.5,
            minPixels: 3,
            color,
            dashed: false,
          });
        }
      }
      trackGhost = createSegments(segments, {
        profile: 'solid',
        widthScale: 1,
        opacity: 0.95,
        cap: 1,
      });
      setUniform(trackGhost.material, 'metresPerPixel', scale.metresPerPixel);
      group.add(trackGhost);
      order();
    },
    setDepotOpen(lots) {
      const key = lots?.join(',');
      if (key === openKey) {
        return;
      }
      openKey = key;
      if (depotOpen !== undefined) {
        group.remove(depotOpen);
        depotOpen.geometry.dispose();
        depotOpen.material.dispose();
        depotOpen = undefined;
      }
      if (lots === undefined || lots.length === 0) {
        return;
      }
      depotOpen = createSegments(lotOutline(lots, rgb(DEPOT_GHOST), 1.5, false), {
        profile: 'solid',
        widthScale: 1,
        opacity: DEPOT_OPEN_OPACITY,
        cap: 1,
      });
      setUniform(depotOpen.material, 'metresPerPixel', scale.metresPerPixel);
      group.add(depotOpen);
      order();
    },
    resize(metresPerPixel, pixelRatio) {
      scale = { metresPerPixel, pixelRatio };
      for (const mesh of [...routes, ...depotLines, ...(draft === undefined ? [] : [draft])]) {
        setUniform(mesh.material, 'metresPerPixel', metresPerPixel);
      }
      for (const mesh of [depotGhost, depotOpen, trackGhost]) {
        if (mesh !== undefined) {
          setUniform(mesh.material, 'metresPerPixel', metresPerPixel);
        }
      }
      for (const material of [stopMaterial, busMaterial, depotMaterial]) {
        setUniform(material, 'metresPerPixel', metresPerPixel);
        setUniform(material, 'pixelRatio', pixelRatio);
      }
    },
    dispose() {
      for (const mesh of [
        ...routes,
        ...depotLines,
        ...(draft === undefined ? [] : [draft]),
        ...(depotGhost === undefined ? [] : [depotGhost]),
        ...(depotOpen === undefined ? [] : [depotOpen]),
        ...(trackGhost === undefined ? [] : [trackGhost]),
      ]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      stopGeometry.dispose();
      stopMaterial.dispose();
      busGeometry.dispose();
      busMaterial.dispose();
      depotGeometry.dispose();
      depotMaterial.dispose();
    },
  };
}
