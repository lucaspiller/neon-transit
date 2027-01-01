import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three/webgpu';
import { daylightAtHour, fitShadow, hourOfDaylight, sunAt, sunStrength } from './sun.ts';

describe('the sun', () => {
  it('is highest and due south at noon, low in the morning and afternoon, down at night', () => {
    const noon = sunAt(12);
    expect(noon.toSun.z).toBeGreaterThan(0.5);
    expect(noon.toSun.x).toBeCloseTo(0, 5);
    expect(sunAt(8.5).elevation).toBeLessThan(noon.elevation);
    expect(sunAt(16).elevation).toBeLessThan(noon.elevation);
    expect(sunAt(8.5).toSun.x).toBeGreaterThan(0);
    expect(sunAt(16).toSun.x).toBeLessThan(0);
    expect(sunAt(2).elevation).toBe(0);
  });

  it('shines only while the daylight is well up', () => {
    expect(sunStrength(0.3)).toBe(0);
    expect(sunStrength(1)).toBe(1);
    expect(sunStrength(daylightAtHour(8.5))).toBeGreaterThan(0.5);
    expect(daylightAtHour(hourOfDaylight(0.3))).toBeCloseTo(0.3, 2);
  });

  it('fits a shadow map that stays put for a sub-texel move of the camera', () => {
    const camera = new PerspectiveCamera(45, 1.6, 1, 4000);
    camera.position.set(500, 150, 500);
    camera.lookAt(600, 0, 400);
    camera.updateMatrixWorld();
    const options = { mapSize: 4096, reach: 400, groundY: 0, casterTop: 170 };
    const toSun = sunAt(12).toSun;
    const a = fitShadow(camera, toSun, options);
    expect(a).toBeDefined();
    camera.position.add(new Vector3(0.001, 0, 0));
    camera.updateMatrixWorld();
    const b = fitShadow(camera, toSun, options);
    expect(b?.halfWidth).toBe(a?.halfWidth);
    expect(b?.position.distanceTo(a?.position ?? new Vector3())).toBeLessThan(0.05);
  });
});
