import type { LandUse, StreetKind } from '@neon-transit/core';
import { BlockKind } from '@neon-transit/core';
import type { ShaderMaterial } from 'three';
import { Vector3 } from 'three';

export const BACKGROUND = 0x04040a;

export const GROUND_LOW = 0x07080f;

export const GROUND_HIGH = 0x161b2e;

export const CONTOUR = 0x2a3460;

export const WATER_SHALLOW = 0x061a3d;

export const WATER_DEEP = 0x020a1e;

export const SHORE = 0x3fa8ff;

export const WALKER = 0x9ff6ff;

export const CAR = 0xffc23d;

export const STUCK_CAR = 0xff3350;

/** Traffic overlay, empty to full; closed streets are dashed in grey. */
export const TRAFFIC_FREE = 0x1fae6b;

export const TRAFFIC_BUSY = 0xffd23d;

export const TRAFFIC_FULL = 0xff2a3c;

export const TRAFFIC_CLOSED = 0x8a8fa3;

/** Demand overlay: where trips start and where they end. */
export const DEMAND_OUT = 0xffa63d;

export const DEMAND_IN = 0x24e1ff;

/** Coverage overlay: unserved to well served. */
export const COVERAGE_NONE = 0xff3a2a;

export const COVERAGE_GOOD = 0x3dff5a;

/** Land-use colours: what lit windows of that use look like from the air. */
export const USE_COLORS: Readonly<Record<LandUse, number>> = {
  homes: 0xffa63d,
  office: 0x24e1ff,
  industry: 0xff4a1c,
  school: 0xd2c4ff,
  retail: 0xff2bd6,
  leisure: 0xb4ff2b,
};

/** Fill per block kind; built blocks are near the ground, the lots carry them. */
export const BLOCK_COLORS: Readonly<Record<BlockKind, number>> = {
  [BlockKind.built]: 0x0d0f1b,
  [BlockKind.square]: 0x23212e,
  [BlockKind.park]: 0x0f3519,
  [BlockKind.market]: 0x2e2420,
  [BlockKind.airport]: 0x1c2433,
};

/** Districts by index, cycling past the end. */
export const DISTRICT_COLORS = [
  0xff2bd6, 0x24e1ff, 0xffa63d, 0xb4ff2b, 0x8a5cff, 0xff5a3c, 0x2bffa0, 0xffe14d, 0x4d8bff,
  0xff7aa8,
];

/** Streets by kind: asphalt and glow brightness, and the traffic line's minimum pixels. */
export const STREET_STYLE: Readonly<Record<StreetKind, { light: number; px: number }>> = {
  0: { light: 0.5, px: 0.7 },
  1: { light: 0.65, px: 0.9 },
  2: { light: 0.8, px: 1.3 },
  3: { light: 1, px: 2 },
  4: { light: 1, px: 1.8 },
};

export const STREET_COLOR = 0xc8e6ff;

export const STREET_GLOW = 0x2f6bff;

export const STREET_MINOR = 0x5a8cff;

export const PAVEMENT_COLOR = 0x2a3456;

export const MEDIAN_COLOR = 0x1d4a34;

export const MARKING_COLOR = 0x0a1024;

export const BRIDGE_CASING = 0xf4f8ff;

export const PATH_COLOR = 0x9d8cff;

export const BOUNDARY_COLOR = 0xe6dcff;

/** Margin around the city, as a fraction of its size. */
export const MARGIN = 0.03;

/** Contour line spacing in metres of height. */
export const CONTOUR_STEP = 5;

/** Slope (rise over run) above which ground is drawn as too steep to build on. */
export const STEEP = 0.35;

export function districtColor(district: number): number {
  return DISTRICT_COLORS[district % DISTRICT_COLORS.length] ?? 0xffffff;
}

export function setUniform(material: ShaderMaterial, name: string, value: number): void {
  const uniform = material.uniforms[name];
  if (uniform !== undefined) {
    uniform.value = value;
  }
}

/** A hex colour as shader RGB, as written (the shaders work in display space). */
export function rgb(color: number): Vector3 {
  return new Vector3(((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255);
}

export function hex(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}
