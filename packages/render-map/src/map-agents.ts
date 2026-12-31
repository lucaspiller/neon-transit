import type { City } from '@neon-transit/core';
import { STREET_WIDTH, StreetFlag, lotCells } from '@neon-transit/core';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  FloatType,
  LinearFilter,
  Mesh,
  Points,
  RGFormat,
  ShaderMaterial,
  Vector3,
} from 'three';
import type { MapOverlay, MapSimState } from './map-view.ts';
import {
  CAR,
  COVERAGE_GOOD,
  COVERAGE_NONE,
  DEMAND_IN,
  DEMAND_OUT,
  STREET_STYLE,
  STUCK_CAR,
  TRAFFIC_BUSY,
  TRAFFIC_CLOSED,
  TRAFFIC_FREE,
  TRAFFIC_FULL,
  WALKER,
  districtColor,
  hex,
  rgb,
  setUniform,
} from './map-style.ts';
import type { StreetGeometry } from './map-streets.ts';
import { createSegments, streetLines } from './map-streets.ts';

export interface Labels {
  place(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    toScreen: (x: number, y: number) => { left: number; top: number },
  ): void;
  setStyle(overlay: MapOverlay): void;
  dispose(): void;
}

/**
 * District names as HTML over the canvas: crisp text for free, and page
 * screenshots include them. The layer tracks the canvas box on resize.
 */
export function createLabels(canvas: HTMLCanvasElement, city: City): Labels {
  const layer = document.createElement('div');
  layer.className = 'map-labels';
  Object.assign(layer.style, {
    position: 'absolute',
    overflow: 'hidden',
    pointerEvents: 'none',
    fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
    textTransform: 'uppercase',
    whiteSpace: 'nowrap',
  });
  canvas.insertAdjacentElement('afterend', layer);
  const { name, labelX, labelY } = city.districts;
  const items = name.map((text, d) => {
    const label = document.createElement('div');
    label.textContent = text;
    const color = hex(districtColor(d));
    Object.assign(label.style, {
      position: 'absolute',
      transform: 'translate(-50%, -50%)',
      letterSpacing: '0.25em',
    });
    label.dataset['color'] = color;
    layer.append(label);
    return { label, x: labelX[d] ?? 0, y: labelY[d] ?? 0 };
  });
  let size = 12;
  let overlay: MapOverlay = 'landuse';

  function restyle(): void {
    layer.hidden = overlay === 'plain';
    for (const { label } of items) {
      const districts = overlay === 'districts';
      const color = districts ? (label.dataset['color'] ?? '#fff') : '#e6dcff';
      Object.assign(label.style, {
        fontSize: `${String(Math.round(districts ? size * 1.3 : size))}px`,
        fontWeight: districts ? '700' : '500',
        color,
        opacity: districts ? '1' : '0.8',
        textShadow: `0 0 ${String(Math.round(size * 0.5))}px ${color}, 0 0 2px #000, 0 0 4px #000`,
      });
    }
  }

  return {
    place(target, width, height, toScreen) {
      Object.assign(layer.style, {
        left: `${String(target.offsetLeft)}px`,
        top: `${String(target.offsetTop)}px`,
        width: `${String(width)}px`,
        height: `${String(height)}px`,
      });
      size = Math.max(9, Math.round(Math.min(width, height) / 75));
      for (const { label, x, y } of items) {
        const { left, top } = toScreen(x, y);
        label.style.left = `${left.toFixed(1)}px`;
        label.style.top = `${top.toFixed(1)}px`;
      }
      restyle();
    },
    setStyle(next) {
      overlay = next;
      restyle();
    },
    dispose() {
      layer.remove();
    },
  };
}

/**
 * Everyone moving, one point each: walkers small and pale, cars larger and
 * amber, cars held at a full street red, parked cars dim amber. Points grow a little as you zoom
 * in, so a car reads as a car up close and the crowd as a glow far out.
 */
export function createAgents(): {
  points: Points<BufferGeometry, ShaderMaterial>;
  set: (state: MapSimState) => void;
} {
  const geometry = new BufferGeometry();
  let positions = new Float32Array(64 * 3);
  let kinds = new Float32Array(64);
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('kind', new BufferAttribute(kinds, 1));
  geometry.setDrawRange(0, 0);
  const material = new ShaderMaterial({
    uniforms: {
      walker: { value: rgb(WALKER) },
      car: { value: rgb(CAR) },
      stuck: { value: rgb(STUCK_CAR) },
      pixelRatio: { value: 1 },
      metresPerPixel: { value: 1 },
    },
    vertexShader: /* glsl */ `
      uniform float pixelRatio, metresPerPixel;
      uniform vec3 walker, car, stuck;
      attribute float kind;
      varying vec3 vColor;
      varying float vBright;
      void main() {
        // Walkers, and people waiting at a stop (kind 4).
        bool isWalker = kind < 1.5 || (kind > 3.5 && kind < 4.5);
        // Metres across: a person, a car; never smaller than a few pixels.
        float metres = isWalker ? 2.0 : 5.0;
        float floorPx = isWalker ? 2.0 : 3.5;
        gl_PointSize = max(metres / metresPerPixel, floorPx) * pixelRatio;
        vColor = isWalker ? walker : (kind < 2.5 || kind > 4.5 ? car : stuck);
        // Parked cars (kind 5) dim, so the moving traffic still reads.
        vBright = kind > 4.5 ? 0.3 : 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vBright;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        if (r > 1.0) discard;
        vec3 c = mix(vec3(1.0), vColor, smoothstep(0.0, 0.5, r));
        gl_FragColor = vec4(c * vBright, 1.0 - smoothstep(0.6, 1.0, r));
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const points = new Points(geometry, material);
  // The positions change every frame; skip bounding volumes.
  points.frustumCulled = false;
  return {
    points,
    set({ agentCount: count, agentX: x, agentY: y, agentKind: kind }) {
      if (kinds.length < count) {
        positions = new Float32Array(count * 2 * 3);
        kinds = new Float32Array(count * 2);
        geometry.setAttribute('position', new BufferAttribute(positions, 3));
        geometry.setAttribute('kind', new BufferAttribute(kinds, 1));
      }
      for (let p = 0; p < count; p++) {
        positions[p * 3] = x[p] ?? 0;
        positions[p * 3 + 1] = y[p] ?? 0;
        kinds[p] = kind[p] ?? 0;
      }
      geometry.getAttribute('position').needsUpdate = true;
      geometry.getAttribute('kind').needsUpdate = true;
      geometry.setDrawRange(0, count);
    },
  };
}

/** Every street (not paths) coloured by how full it is. */
export function createTraffic(streets: StreetGeometry): {
  mesh: Mesh<BufferGeometry, ShaderMaterial>;
  set: (edgeLoad: Float32Array) => void;
} {
  const free = rgb(TRAFFIC_FREE);
  const { segments, edges } = streetLines(streets, (_e, kind, flags) =>
    (flags & StreetFlag.path) !== 0
      ? undefined
      : {
          width: STREET_WIDTH[kind] * 0.5,
          minPixels: STREET_STYLE[kind].px + 1.5,
          color: free,
          dashed: false,
        },
  );
  const mesh = createSegments(segments, { profile: 'solid', widthScale: 1, opacity: 0.95, cap: 1 });
  const tint = mesh.geometry.getAttribute('tint') as BufferAttribute;
  const colors = tint.array as Float32Array;
  const busy = rgb(TRAFFIC_BUSY);
  const full = rgb(TRAFFIC_FULL);
  const closed = rgb(TRAFFIC_CLOSED);
  const scratch = new Vector3();
  return {
    mesh,
    set(edgeLoad) {
      edges.forEach((e, i) => {
        const load = edgeLoad[e] ?? 0;
        let dashed = 0;
        if (load < 0) {
          scratch.copy(closed);
          dashed = 1;
        } else if (load < 0.5) {
          // Empty streets stay dim, so the busy ones stand out.
          scratch
            .copy(free)
            .multiplyScalar(0.45 + load)
            .lerp(busy, load * 2 * load * 2);
        } else {
          scratch.copy(busy).lerp(full, (load - 0.5) * 2);
        }
        for (let k = 0; k < 4; k++) {
          colors.set([scratch.x, scratch.y, scratch.z, dashed], (i * 4 + k) * 4);
        }
      });
      tint.needsUpdate = true;
    },
  };
}

/**
 * Trip starts (amber) and destinations (cyan) per zone, as a soft grid over
 * the city; where both are high it burns white. Scaled to the busiest cell.
 */
export function createDemand(city: City): {
  mesh: Mesh<BufferGeometry, ShaderMaterial>;
  set: (state: MapSimState, coverage: boolean) => void;
} {
  let texture = new DataTexture(new Float32Array(2), 1, 1, RGFormat, FloatType);
  const material = new ShaderMaterial({
    uniforms: {
      demand: { value: texture },
      gridMetres: { value: city.size },
      scale: { value: 1 },
      outColor: { value: rgb(DEMAND_OUT) },
      inColor: { value: rgb(DEMAND_IN) },
      coverage: { value: 0 },
      noneColor: { value: rgb(COVERAGE_NONE) },
      goodColor: { value: rgb(COVERAGE_GOOD) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vWorld;
      void main() {
        vWorld = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D demand;
      uniform float gridMetres, scale, coverage;
      uniform vec3 outColor, inColor, noneColor, goodColor;
      varying vec2 vWorld;
      void main() {
        if (coverage > 0.5) {
          // r is coverage, g is 1 where the cell has lots to serve.
          vec2 c = texture2D(demand, vWorld / gridMetres).rg;
          gl_FragColor = vec4(mix(noneColor, goodColor, c.r) * 0.8, c.g * 0.6);
          return;
        }
        vec2 d = texture2D(demand, vWorld / gridMetres).rg * scale;
        // Square roots, so quiet cells still show next to the busiest.
        vec2 s = sqrt(clamp(d, 0.0, 1.0));
        vec3 c = outColor * s.x + inColor * s.y;
        gl_FragColor = vec4(c, max(s.x, s.y) * 0.85);
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const geometry = new BufferGeometry();
  const mesh = new Mesh(geometry, material);
  let cols = 0;
  let built = new Uint8Array(0);
  return {
    mesh,
    set(state, coverage) {
      if (state.zoneCols !== cols) {
        cols = state.zoneCols;
        texture.dispose();
        texture = new DataTexture(
          new Float32Array(cols * cols * 2),
          cols,
          cols,
          RGFormat,
          FloatType,
        );
        texture.magFilter = LinearFilter;
        texture.minFilter = LinearFilter;
        material.uniforms['demand'] = { value: texture };
        const metres = cols * state.zoneSize;
        setUniform(material, 'gridMetres', metres);
        geometry.setAttribute(
          'position',
          new BufferAttribute(
            new Float32Array([0, 0, 0, metres, 0, 0, metres, metres, 0, 0, metres, 0]),
            3,
          ),
        );
        geometry.setIndex([0, 1, 2, 0, 2, 3]);
        built = lotCells(city, cols, state.zoneSize);
      }
      const data = texture.image.data as Float32Array;
      setUniform(material, 'coverage', coverage ? 1 : 0);
      if (coverage) {
        for (let i = 0; i < cols * cols; i++) {
          data[i * 2] = Math.min(Math.max(state.coverage?.[i] ?? 0, 0), 1);
          data[i * 2 + 1] = built[i] ?? 0;
        }
        texture.needsUpdate = true;
        return;
      }
      let peak = 0;
      for (let i = 0; i < cols * cols; i++) {
        const out = state.demandOut[i] ?? 0;
        const into = state.demandIn[i] ?? 0;
        data[i * 2] = out;
        data[i * 2 + 1] = into;
        peak = Math.max(peak, out, into);
      }
      texture.needsUpdate = true;
      setUniform(material, 'scale', peak > 0 ? 1 / peak : 1);
    },
  };
}
