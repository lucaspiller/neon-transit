import type { BufferAttribute } from 'three/webgpu';
import { Color, LineSegments, PerspectiveCamera, Scene } from 'three/webgpu';
import { describe, expect, test } from 'vitest';
import { addSkyGlow } from './atmosphere.ts';
import { debugWeather, weatherCloud } from './weather.ts';

describe('debug weather', () => {
  test('cloud colour follows daylight continuously without changing the daylight endpoint', () => {
    const color = new Color();
    weatherCloud(color, 0);
    const night = color.clone();
    expect(night.toArray()).toEqual(new Color(0x3a4258).toArray());
    weatherCloud(color, 1);
    const day = color.clone();
    expect(day.toArray()).toEqual(new Color(0xb4c1ce).toArray());
    weatherCloud(color, 0.5);
    expect(color.toArray()).toEqual(night.clone().lerp(day, 0.5).toArray());
    weatherCloud(color, -1);
    expect(color.toArray()).toEqual(night.toArray());
    weatherCloud(color, 2);
    expect(color.toArray()).toEqual(day.toArray());
  });
  test('weather is opt-in, rain is removed, and clear restores the original atmosphere', () => {
    const scene = new Scene();
    const camera = new PerspectiveCamera();
    addSkyGlow(scene);
    const fog = scene.fogNode;
    const sky = scene.backgroundNode;
    const weather = debugWeather(scene, camera);
    weather.set('mist');
    expect(scene.fogNode).not.toBe(fog);
    weather.set('rain');
    expect(camera.children).toHaveLength(1);
    const streaks = camera.children[0];
    expect(streaks).toBeInstanceOf(LineSegments);
    const positions = (streaks as LineSegments).geometry.getAttribute(
      'position',
    ) as BufferAttribute;
    const before = positions.getY(0);
    weather.update(0.1);
    expect(positions.getY(0)).not.toBe(before);
    expect(positions.getY(1) - positions.getY(0)).toBeCloseTo(0.45);
    weather.update(2);
    expect(camera.parent).toBe(scene);
    weather.set('overcast');
    expect(camera.children).toHaveLength(0);
    expect(camera.parent).toBeNull();
    weather.set('clear');
    expect(scene.fogNode).toBe(fog);
    expect(scene.backgroundNode).toBe(sky);
    weather.dispose();
  });
});
