import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three/webgpu';
import {
  cityBox,
  eyeMargin,
  farPlane,
  limitPan,
  MAX_DISTANCE_FLOOR,
  maxDistance,
  MIN_FAR,
  PAN_MARGIN,
} from './camera-limits.ts';
import { CityControls } from './controls.ts';

const PITCH = 0.8;

describe('maxDistance', () => {
  it('puts a circle of the half-width just on a wide screen', () => {
    const size = 3000;
    const camera = new PerspectiveCamera(45, 16 / 9, 0.5, 20_000);
    const d = maxDistance(size, 45, 16 / 9, PITCH);
    camera.position.set(0, Math.sin(PITCH) * d, Math.cos(PITCH) * d);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    let widest = 0;
    for (let i = 0; i < 360; i++) {
      const a = (i / 180) * Math.PI;
      const p = new Vector3(Math.cos(a), 0, Math.sin(a)).multiplyScalar(size * 0.5).project(camera);
      widest = Math.max(widest, Math.abs(p.x), Math.abs(p.y));
    }
    expect(widest).toBeCloseTo(1, 2);
  });

  it('is further for a narrower screen, and for a bigger city', () => {
    expect(maxDistance(3000, 45, 1, PITCH)).toBeGreaterThan(maxDistance(3000, 45, 2, PITCH));
    expect(maxDistance(6000, 45, 1.6, PITCH)).toBeCloseTo(2 * maxDistance(3000, 45, 1.6, PITCH), 6);
  });

  it('keeps a floor for a tiny map', () => {
    expect(maxDistance(100, 45, 1.6, PITCH)).toBe(MAX_DISTANCE_FLOOR);
  });
});

describe('farPlane', () => {
  it('reaches past the city from the furthest eye, and is never nearer than before', () => {
    expect(farPlane(3000, 3300)).toBeGreaterThan(3300 + 3000);
    expect(farPlane(650, 1000)).toBe(MIN_FAR);
  });
});

describe('limitPan', () => {
  const box = cityBox(3000);
  const none = { x: 0, z: 0 };

  it('leaves a target inside the margin alone', () => {
    expect(limitPan(box, { x: -400, z: 300 }, none)).toEqual({ x: -400, z: 300 });
  });

  it('holds a target 500 m outside the square, whichever side', () => {
    const out = limitPan(box, { x: 9000, z: -9000 }, none);
    expect(out).toEqual({ x: 3000 + PAN_MARGIN, z: -3000 - PAN_MARGIN });
    expect(limitPan(box, { x: -9000, z: 9000 }, none)).toEqual({ x: -PAN_MARGIN, z: PAN_MARGIN });
  });

  it('pulls the target in so the eye stays inside too', () => {
    // The eye stands 1000 m south of the target (z grows southwards).
    const out = limitPan(box, { x: 1500, z: 400 }, { x: 0, z: 1000 });
    expect(out.z + 1000).toBeCloseTo(PAN_MARGIN);
    expect(out.x).toBe(1500);
  });

  it('gives the eye more room when the furthest zoom needs it, so the whole city can be framed', () => {
    expect(eyeMargin(3000, 3279)).toBeCloseTo(1779);
    expect(eyeMargin(650, 800)).toBe(PAN_MARGIN);
    // Centred target, eye 2284 m south: inside the eye's margin though outside 500.
    const out = limitPan(
      box,
      { x: 1500, z: -1500 },
      { x: 0, z: 2284 },
      undefined,
      undefined,
      500,
      eyeMargin(3000, 3279),
    );
    expect(out).toEqual({ x: 1500, z: -1500 });
  });

  it('lets a camera already out stay or come in, never go further out', () => {
    const was = { x: 4500, z: -1500 };
    expect(limitPan(box, { x: 4800, z: -1500 }, none, was, was).x).toBe(4500);
    expect(limitPan(box, { x: 4200, z: -1500 }, none, was, was).x).toBe(4200);
    // Strict without a past: it is brought to the limit.
    expect(limitPan(box, was, none).x).toBe(3500);
  });
});

describe('CityControls limits', () => {
  const realWindow = (globalThis as { window?: unknown }).window;
  beforeAll(() => {
    (globalThis as { window?: unknown }).window = { addEventListener: () => undefined };
  });
  afterAll(() => {
    (globalThis as { window?: unknown }).window = realWindow;
  });

  function make(size: number): { controls: CityControls; camera: PerspectiveCamera } {
    const camera = new PerspectiveCamera(45, 16 / 9, 0.5, 12_000);
    const element = { addEventListener: () => undefined } as unknown as HTMLElement;
    const controls = new CityControls(camera, element);
    controls.setCity(size);
    return { controls, camera };
  }

  it('stops a fly-to 500 m outside the square, target and eye', () => {
    // Close in: the eye is a few metres from the target, so both stop at the margin.
    const { controls, camera } = make(3000);
    controls.setPose(new Vector3(1500, 30, 300), new Vector3(1500, 0, 250));
    controls.moveTo(40_000, 0, 40_000, 1, 1);
    expect(camera.position.x).toBeGreaterThan(3000 + PAN_MARGIN - 100);
    expect(camera.position.x).toBeLessThanOrEqual(3000 + PAN_MARGIN + 100);
    expect(camera.position.z).toBeGreaterThan(PAN_MARGIN - 100);
    expect(camera.position.z).toBeLessThanOrEqual(PAN_MARGIN + 100);
  });

  it('holds a far-out eye to its margin, which is wider so the whole city can be framed', () => {
    const { controls, camera } = make(3000);
    controls.setPose(new Vector3(1500, 800, 300), new Vector3(1500, 0, -1000));
    controls.moveTo(40_000, 0, 40_000, 1, 1);
    expect(camera.position.z).toBeLessThanOrEqual(eyeMargin(3000, controls.maxDistance) + 1e-6);
    expect(camera.position.z).toBeGreaterThan(PAN_MARGIN);
  });

  it('keeps a scripted pose exact, then eases it into the limits as frames run', () => {
    const { controls, camera } = make(3000);
    controls.setPose(new Vector3(8100, 100, -1500), new Vector3(8000, 0, -1500));
    expect(camera.position.x).toBeCloseTo(8100);
    controls.update(0.016);
    const after = camera.position.x;
    expect(after).toBeLessThan(8100);
    expect(after).toBeGreaterThan(7600);
    for (let i = 0; i < 600; i++) {
      controls.update(0.016);
    }
    expect(camera.position.x).toBeLessThanOrEqual(3000 + PAN_MARGIN + 101);
  });

  it('caps the zoom-out at the whole-city distance, and a tiny map at its floor', () => {
    const { controls } = make(3000);
    expect(controls.maxDistance).toBeCloseTo(maxDistance(3000, 45, 16 / 9, PITCH), 6);
    expect(make(650).controls.maxDistance).toBe(MAX_DISTANCE_FLOOR);
  });

  it('covers the horizon from the furthest zoom', () => {
    const { controls, camera } = make(3000);
    controls.setPose(new Vector3(1500, 1000, 3000), new Vector3(1500, 0, -1500));
    expect(camera.far).toBeGreaterThanOrEqual(controls.maxDistance + 3000 + 8000);
  });
});
