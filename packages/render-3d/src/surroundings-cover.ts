import { fbm, smoothstep } from './surroundings-noise.ts';

/**
 * Where the woods are, as a share 0 to 1 at a point of the land round the city: patchy
 * woodland on the hills, a denser belt hugging the city's edge, none on steep ground, bare
 * rock or the high crests. The painted ground and the planted trees both read it, so a
 * forest's floor is dark exactly where its trees stand.
 */
export function woodsAt(
  seed: number,
  x: number,
  y: number,
  height: number,
  slope: number,
  outside: number,
): number {
  const patches = smoothstep(-0.25, 0.2, fbm(x / 1300 + 3, y / 1300, seed + 9, 3));
  // The belt: dense just outside the city, breaking up into copses, gone a kilometre out.
  const copse = smoothstep(-0.45, 0.25, fbm(x / 260 + 5, y / 260 - 2, seed + 10, 2));
  const belt = copse * (1 - smoothstep(250, 1100, outside)) * smoothstep(8, 35, outside);
  return (
    Math.max(patches * (0.35 + 0.65 * smoothstep(0, 900, outside)), belt * 0.95) *
    (1 - smoothstep(0.42, 0.7, slope)) *
    (1 - smoothstep(780, 1000, height)) *
    smoothstep(2, 10, height)
  );
}
