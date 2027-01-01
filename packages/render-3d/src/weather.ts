/** Opt-in presentation weather for shot/debug use. It never advances the simulation. */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  LineBasicMaterial,
  LineSegments,
} from 'three/webgpu';
import type { Camera, Node, Scene } from 'three/webgpu';
import { cameraPosition, exp, float, fog, max, mix, positionWorld, sin, uniform } from 'three/tsl';

export type Weather = 'clear' | 'overcast' | 'mist' | 'rain';

const NIGHT_CLOUD = new Color(0x3a4258);
const DAY_CLOUD = new Color(0xb4c1ce);

/** Cool cloud and fog share a colour, blending in linear light with the existing day cycle. */
export function weatherCloud(color: Color, daylight: number): void {
  color.copy(NIGHT_CLOUD).lerp(DAY_CLOUD, Math.min(1, Math.max(0, daylight)));
}

/** Weather swaps the fog graph only when requested: clear has no weather shader or rain draw. */
export function debugWeather(
  scene: Scene,
  camera: Camera,
): {
  set(weather: Weather): void;
  setDaylight(daylight: number): void;
  update(seconds: number): void;
  dispose(): void;
} {
  const clearFog = scene.fogNode;
  const clearSky = scene.backgroundNode;
  const cloud = uniform(new Color());
  weatherCloud(cloud.value, 0);
  const distance = positionWorld.sub(cameraPosition).length();
  const ground = exp(max(positionWorld.y, 0).div(-80));
  // Broad, overlapping patches rather than a repeating high-frequency fog texture.
  const patch = sin(positionWorld.x.mul(0.005))
    .mul(sin(positionWorld.z.mul(0.004)))
    .mul(0.35)
    .add(0.65);
  const fogFor = (mist: boolean) =>
    fog(
      cloud,
      float(1).sub(
        exp(
          distance.mul(mist ? ground.mul(patch).mul(0.0015).add(0.00012) : float(0.00028)).negate(),
        ),
      ),
    );
  const cloudFog = fogFor(false);
  const mistFog = fogFor(true);
  const cloudySky =
    clearSky === null || clearSky === undefined
      ? clearSky
      : mix(clearSky as Node<'vec3'>, cloud, 0.65);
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
      scene.fogNode = next === 'clear' ? clearFog : next === 'mist' ? mistFog : cloudFog;
      scene.backgroundNode = next === 'clear' ? clearSky : cloudySky;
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
    setDaylight(daylight) {
      weatherCloud(cloud.value, daylight);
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
      scene.fogNode = clearFog;
      scene.backgroundNode = clearSky;
    },
  };
}
