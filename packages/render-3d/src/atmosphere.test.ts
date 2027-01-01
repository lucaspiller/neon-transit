import { Color, Scene } from 'three/webgpu';
import { describe, expect, test } from 'vitest';
import { addSkyGlow, lowSunHaze } from './atmosphere.ts';

/** A light's colour times its intensity: what it adds to the scene. */
function shines(color: number, intensity: number): number[] {
  return new Color(color).multiplyScalar(intensity).toArray();
}

describe('sky glow', () => {
  test('low-sun haze is unchanged in the morning and reduced by one third in the afternoon', () => {
    expect(lowSunHaze(1, false, 0)).toBeCloseTo(0.28);
    expect(lowSunHaze(1, true, 0)).toBeCloseTo((0.28 * 2) / 3);
    expect(lowSunHaze(0, true, 0)).toBe(0);
    expect(lowSunHaze(1, true, 0.1)).toBeCloseTo(0.28);
    expect(lowSunHaze(1, true, 0.06)).toBeCloseTo((0.28 * 5) / 6);
  });
  test('weather changes leave the scene fog and sky graphs in place', () => {
    const scene = new Scene();
    const glow = addSkyGlow(scene);
    const fog = scene.fogNode;
    const sky = scene.backgroundNode;
    for (const weather of ['overcast', 'mist', 'rain', 'clear'] as const) {
      glow.setWeather(weather);
      glow.setDaylight(0.5);
      expect(scene.fogNode).toBe(fog);
      expect(scene.backgroundNode).toBe(sky);
    }
  });

  test('one fill light is the night fill at 0 and the sunny sky light at 1, never hidden', () => {
    const glow = addSkyGlow(new Scene());
    glow.setDaylight(0);
    expect(glow.fill.color.toArray()).toEqual(shines(0x7480a0, 6 * 0.7));
    expect(glow.fill.groundColor.toArray()).toEqual(shines(0x2a2e3a, 6 * 0.7));
    glow.setDaylight(1);
    expect(glow.fill.color.toArray()).toEqual(shines(0xd6e4fb, 1.6));
    expect(glow.fill.groundColor.toArray()).toEqual(shines(0x8c8276, 1.6));
    // Hiding it would change the scene's set of lights and rebuild every shader.
    glow.setDaylight(0.5);
    expect(glow.fill.visible).toBe(true);
  });
});
