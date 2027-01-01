/** Opt-in presentation weather for shot/debug use. It never advances the simulation. */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  LineBasicMaterial,
  LineSegments,
} from 'three/webgpu';
import type { Camera, Scene } from 'three/webgpu';

export type Weather = 'clear' | 'overcast' | 'mist' | 'rain';

const NIGHT_CLOUD = new Color(0x3a4258);
const DAY_CLOUD = new Color(0xb4c1ce);

/** Cool cloud and fog share a colour, blending in linear light with the existing day cycle. */
export function weatherCloud(color: Color, daylight: number): void {
  color.copy(NIGHT_CLOUD).lerp(DAY_CLOUD, Math.min(1, Math.max(0, daylight)));
}

/** Only rain has geometry. Fog and sky use the atmosphere’s shared graph. */
export function debugWeather(
  scene: Scene,
  camera: Camera,
): {
  set(weather: Weather): void;
  update(seconds: number): void;
  dispose(): void;
} {
  let attachedCamera = false;
  let rain: LineSegments | undefined;
  let weather: Weather = 'clear';
  const removeRain = (): void => {
    if (rain === undefined) return;
    camera.remove(rain);
    rain.geometry.dispose();
    (rain.material as LineBasicMaterial).dispose();
    rain = undefined;
    if (attachedCamera && camera.parent === scene) scene.remove(camera);
    attachedCamera = false;
  };
  return {
    set(next) {
      if (next === weather) return;
      weather = next;
      if (next !== 'rain') {
        removeRain();
      } else if (rain === undefined) {
        const positions = new Float32Array(240 * 6);
        for (let i = 0; i < 240; i++) {
          // Deterministic small streaks in camera space, not particles across the city.
          const x = (((i * 73) % 241) / 241) * 30 - 15;
          const y = (((i * 137) % 239) / 239) * 20 - 10;
          const z = -3 - (((i * 53) % 233) / 233) * 22;
          positions.set([x, y, z, x + 0.06, y + 0.45, z], i * 6);
        }
        const geometry = new BufferGeometry();
        geometry.setAttribute('position', new BufferAttribute(positions, 3));
        rain = new LineSegments(
          geometry,
          new LineBasicMaterial({
            color: 0xaabdc9,
            transparent: true,
            opacity: 0.25,
            depthWrite: false,
          }),
        );
        rain.frustumCulled = false;
        camera.add(rain);
        if (camera.parent === null) {
          scene.add(camera);
          attachedCamera = true;
        }
      }
    },
    update(seconds) {
      if (rain === undefined) return;
      const positions = rain.geometry.getAttribute('position') as BufferAttribute;
      for (let i = 0; i < 240; i++) {
        const y = (((((((i * 137) % 239) / 239) * 20 - seconds * 8) % 20) + 20) % 20) - 10;
        positions.setY(i * 2, y);
        positions.setY(i * 2 + 1, y + 0.45);
      }
      positions.needsUpdate = true;
    },
    dispose() {
      removeRain();
    },
  };
}
