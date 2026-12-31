import type { AssetBuild } from './kit/build.ts';
import { triangleCount } from './kit/build.ts';

/**
 * FNV-1a over every part's positions and colours and every light, rounded to
 * the millimetre. Two builds with the same hash look the same.
 */
export function hashBuild(build: AssetBuild): string {
  let h = 0x811c9dc5;
  const mix = (n: number): void => {
    h = Math.imul(h ^ (Math.round(n * 1000) | 0), 0x01000193) >>> 0;
  };
  for (const [name, mesh] of [...build.parts].sort(([a], [b]) => a.localeCompare(b))) {
    for (const c of name) {
      mix(c.charCodeAt(0));
    }
    mesh.positions.forEach(mix);
    mesh.colors.forEach(mix);
  }
  for (const light of build.lights) {
    light.position.forEach(mix);
    light.color.forEach(mix);
    mix(light.intensity);
    light.area?.normal.forEach(mix);
  }
  return h.toString(16).padStart(8, '0');
}

/** Axis-aligned bounds in asset space (z up), metres. */
export function boundsOf(build: AssetBuild): {
  min: [number, number, number];
  max: [number, number, number];
} {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const mesh of build.parts.values()) {
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = p[i + k] ?? 0;
        min[k] = Math.min(min[k] ?? 0, v);
        max[k] = Math.max(max[k] ?? 0, v);
      }
    }
  }
  return { min, max };
}

/** Width, depth and height in metres, to 0.1 m. */
export function sizeOf(build: AssetBuild): [number, number, number] {
  const { min, max } = boundsOf(build);
  const size = (k: 0 | 1 | 2): number => Math.round((max[k] - min[k]) * 10) / 10;
  return [size(0), size(1), size(2)];
}

/** The fixed-format text a golden reference keeps for one asset. */
export function summariseBuild(build: AssetBuild): string {
  const rows: [string, string][] = [
    ['hash', hashBuild(build)],
    ['triangles', String(triangleCount(build))],
    ['size', sizeOf(build).join(' x ')],
    ['lights', String(build.lights.length)],
    ['parts', [...build.parts.keys()].sort().join(' ')],
  ];
  const width = Math.max(...rows.map(([label]) => label.length));
  return `${rows.map(([label, value]) => `${label.padEnd(width)}  ${value}`).join('\n')}\n`;
}
