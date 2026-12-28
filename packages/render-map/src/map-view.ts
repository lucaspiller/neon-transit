import type { City } from '@neon-transit/core';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Mesh,
  OrthographicCamera,
  Points,
  Scene,
  ShaderMaterial,
  Vector3,
  WebGLRenderer,
} from 'three';

/**
 * The 2D neon map: terrain, streets and probes seen straight down, x east
 * and y north in metres. A view only: it draws what it is given.
 */
export interface MapView {
  /** Probe positions in metres; the first `count` entries are drawn. */
  setProbes(x: Float32Array, y: Float32Array, count: number): void;
  /** Canvas size in CSS pixels. */
  resize(width: number, height: number): void;
  render(): void;
  /** CSS pixels relative to the canvas to world metres. */
  screenToWorld(px: number, py: number): { x: number; y: number };
  readonly backend: string;
  dispose(): void;
}

const BACKGROUND = 0x04040a;
const GROUND_LOW = 0x05060d;
const GROUND_HIGH = 0x141a30;
const CONTOUR = 0x2a3460;
const STREET = 0x19e6ff;
const STREET_CORE = 0xb8fbff;
const PROBE = 0xff2bd6;

/** Margin around the city, as a fraction of its size. */
const MARGIN = 0.03;
/** Contour line spacing in metres of height. */
const CONTOUR_STEP = 5;

export function createMapView(canvas: HTMLCanvasElement, city: City): MapView {
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setClearColor(BACKGROUND);

  const scene = new Scene();
  const camera = new OrthographicCamera(0, 1, 1, 0, -10, 10);
  let cssWidth = 1;
  let cssHeight = 1;
  let metresPerPixel = 1;

  const ground = createGround(city);
  const glow = createStreets(city, {
    width: 70,
    minPixels: 14,
    color: STREET,
    opacity: 0.3,
    cap: 0,
  });
  const core = createStreets(city, {
    width: 9,
    minPixels: 2.2,
    color: STREET_CORE,
    opacity: 1,
    cap: 1,
  });
  glow.renderOrder = 1;
  core.renderOrder = 2;
  const probes = createProbes();
  probes.points.renderOrder = 3;
  scene.add(ground, glow, core, probes.points);
  const streetMaterials = [glow.material, core.material];

  function resize(width: number, height: number): void {
    cssWidth = Math.max(width, 1);
    cssHeight = Math.max(height, 1);
    renderer.setSize(cssWidth, cssHeight, false);
    const span = city.size * (1 + 2 * MARGIN);
    metresPerPixel = span / Math.min(cssWidth, cssHeight);
    const halfW = (cssWidth * metresPerPixel) / 2;
    const halfH = (cssHeight * metresPerPixel) / 2;
    const centre = city.size / 2;
    camera.left = centre - halfW;
    camera.right = centre + halfW;
    camera.top = centre + halfH;
    camera.bottom = centre - halfH;
    camera.updateProjectionMatrix();
    for (const material of streetMaterials) {
      setUniform(material, 'metresPerPixel', metresPerPixel);
    }
    setUniform(probes.points.material, 'pixelRatio', renderer.getPixelRatio());
  }

  resize(canvas.clientWidth, canvas.clientHeight);

  return {
    setProbes: probes.set,
    resize,
    render() {
      renderer.render(scene, camera);
    },
    screenToWorld(px, py) {
      return { x: camera.left + px * metresPerPixel, y: camera.top - py * metresPerPixel };
    },
    // three's WebGLRenderer is WebGL 2 only.
    backend: 'webgl2',
    dispose() {
      for (const object of [ground, glow, core, probes.points]) {
        object.geometry.dispose();
        object.material.dispose();
      }
      renderer.dispose();
    },
  };
}

function createGround(city: City): Mesh<BufferGeometry, ShaderMaterial> {
  const { samples, heights } = city.terrain;
  const positions = new Float32Array(samples * samples * 3);
  let low = Infinity;
  let high = -Infinity;
  for (let j = 0; j < samples; j++) {
    for (let i = 0; i < samples; i++) {
      const v = j * samples + i;
      positions[v * 3] = (i / (samples - 1)) * city.size;
      positions[v * 3 + 1] = (j / (samples - 1)) * city.size;
      const h = heights[v] ?? 0;
      low = Math.min(low, h);
      high = Math.max(high, h);
    }
  }
  const index: number[] = [];
  for (let j = 0; j < samples - 1; j++) {
    for (let i = 0; i < samples - 1; i++) {
      const a = j * samples + i;
      index.push(a, a + 1, a + samples + 1, a, a + samples + 1, a + samples);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('height', new BufferAttribute(Float32Array.from(heights), 1));
  geometry.setIndex(index);
  const material = new ShaderMaterial({
    uniforms: {
      low: { value: low },
      range: { value: Math.max(high - low, 1) },
      lowColor: { value: rgb(GROUND_LOW) },
      highColor: { value: rgb(GROUND_HIGH) },
      contourColor: { value: rgb(CONTOUR) },
      contourStep: { value: CONTOUR_STEP },
    },
    vertexShader: /* glsl */ `
      attribute float height;
      varying float vHeight;
      void main() {
        vHeight = height;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float low, range, contourStep;
      uniform vec3 lowColor, highColor, contourColor;
      varying float vHeight;
      float contour(float h) {
        return 1.0 - clamp(abs(fract(h - 0.5) - 0.5) / max(fwidth(h), 1e-5), 0.0, 1.0);
      }
      void main() {
        float t = clamp((vHeight - low) / range, 0.0, 1.0);
        vec3 color = mix(lowColor, highColor, t);
        // Contours from the interpolated height: one pixel wide at any zoom.
        float h = vHeight / contourStep;
        float minor = contour(vHeight / contourStep);
        float major = contour(vHeight / (contourStep * 5.0));
        // No contour at sea level, where the flat ground would draw one.
        float shown = step(0.5, vHeight);
        color = mix(color, contourColor, max(minor * 0.45, major) * shown);
        gl_FragColor = vec4(color, 1.0);
      }`,
  });
  return new Mesh(geometry, material);
}

interface StreetStyle {
  /** Width in metres. */
  width: number;
  /** Never thinner than this on screen, so streets survive zooming out. */
  minPixels: number;
  color: number;
  opacity: number;
  /** How far past each end the quad reaches, in half widths. */
  cap: number;
}

/**
 * One quad per street segment. The core reaches half its width past each end
 * so segments meet at junctions without notches; the glow doesn't, or the
 * overlaps would pile up into bright knots. The shader sets
 * the width, so it can keep a minimum size in pixels.
 */
function createStreets(city: City, style: StreetStyle): Mesh<BufferGeometry, ShaderMaterial> {
  const { from, to } = city.edges;
  const { x, y } = city.nodes;
  const count = from.length;
  const centre = new Float32Array(count * 4 * 3);
  const side = new Float32Array(count * 4 * 2);
  const along = new Float32Array(count * 4 * 2);
  const across = new Float32Array(count * 4);
  const index = new Uint32Array(count * 6);
  for (let e = 0; e < count; e++) {
    const a = from[e] ?? 0;
    const b = to[e] ?? 0;
    const ax = x[a] ?? 0;
    const ay = y[a] ?? 0;
    const bx = x[b] ?? 0;
    const by = y[b] ?? 0;
    const length = Math.hypot(bx - ax, by - ay) || 1;
    const dx = (bx - ax) / length;
    const dy = (by - ay) / length;
    // Corners: start-left, start-right, end-right, end-left.
    const corners = [
      [ax, ay, 1, -1],
      [ax, ay, -1, -1],
      [bx, by, -1, 1],
      [bx, by, 1, 1],
    ] as const;
    corners.forEach(([cx, cy, s, end], k) => {
      const v = e * 4 + k;
      centre.set([cx, cy, 0], v * 3);
      side.set([-dy * s, dx * s], v * 2);
      along.set([dx * end, dy * end], v * 2);
      across[v] = s;
    });
    index.set([e * 4, e * 4 + 1, e * 4 + 2, e * 4, e * 4 + 2, e * 4 + 3], e * 6);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(centre, 3));
  geometry.setAttribute('side', new BufferAttribute(side, 2));
  geometry.setAttribute('along', new BufferAttribute(along, 2));
  geometry.setAttribute('across', new BufferAttribute(across, 1));
  geometry.setIndex(new BufferAttribute(index, 1));
  const material = new ShaderMaterial({
    uniforms: {
      width: { value: style.width },
      minPixels: { value: style.minPixels },
      cap: { value: style.cap },
      metresPerPixel: { value: 1 },
      color: { value: rgb(style.color) },
      opacity: { value: style.opacity },
    },
    vertexShader: /* glsl */ `
      uniform float width, minPixels, metresPerPixel, cap;
      attribute vec2 side, along;
      attribute float across;
      varying float vAcross;
      void main() {
        float halfWidth = max(width, minPixels * metresPerPixel) * 0.5;
        vec2 p = position.xy + (side + along * cap) * halfWidth;
        vAcross = across;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      uniform float opacity;
      varying float vAcross;
      void main() {
        float d = 1.0 - abs(vAcross);
        gl_FragColor = vec4(color, opacity * d * d);
      }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  return new Mesh(geometry, material);
}

function createProbes(): {
  points: Points<BufferGeometry, ShaderMaterial>;
  set: (x: Float32Array, y: Float32Array, count: number) => void;
} {
  const geometry = new BufferGeometry();
  let positions = new Float32Array(64 * 3);
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setDrawRange(0, 0);
  const material = new ShaderMaterial({
    uniforms: { color: { value: rgb(PROBE) }, pixelRatio: { value: 1 } },
    vertexShader: /* glsl */ `
      uniform float pixelRatio;
      void main() {
        gl_PointSize = 9.0 * pixelRatio;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        if (r > 1.0) discard;
        // A white-hot centre inside a soft coloured halo.
        vec3 c = mix(vec3(1.0), color, smoothstep(0.05, 0.35, r));
        gl_FragColor = vec4(c, 1.0 - smoothstep(0.35, 1.0, r));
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
    set(x, y, count) {
      if (positions.length < count * 3) {
        positions = new Float32Array(count * 2 * 3);
        geometry.setAttribute('position', new BufferAttribute(positions, 3));
      }
      for (let p = 0; p < count; p++) {
        positions[p * 3] = x[p] ?? 0;
        positions[p * 3 + 1] = y[p] ?? 0;
      }
      const attribute = geometry.getAttribute('position');
      attribute.needsUpdate = true;
      geometry.setDrawRange(0, count);
    },
  };
}

function setUniform(material: ShaderMaterial, name: string, value: number): void {
  const uniform = material.uniforms[name];
  if (uniform !== undefined) {
    uniform.value = value;
  }
}

/** A hex colour as shader RGB, as written (the shaders work in display space). */
function rgb(hex: number): Vector3 {
  return new Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);
}
