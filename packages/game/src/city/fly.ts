import type { PerspectiveCamera } from 'three/webgpu';
import { Euler, Vector3 } from 'three/webgpu';

/**
 * A free-flying camera: drag to look, WASD to move along the view, Q and E
 * (or space and C) down and up, shift to go fast, the wheel to change speed.
 * Speed scales with height, so crossing the city from above and creeping
 * down a street both feel right.
 */
export class FlyControls {
  private readonly keys = new Set<string>();
  private readonly euler = new Euler(0, 0, 0, 'YXZ');
  private readonly move = new Vector3();
  private dragging = false;
  private boost = 1;
  /** Called after each move, so the page can redraw on demand. */
  onChange: (() => void) | undefined;
  readonly camera: PerspectiveCamera;
  readonly element: HTMLElement;
  /** Ground height under a point (three space x, z), to keep above it. */
  floor: (x: number, z: number) => number = () => 0;

  constructor(camera: PerspectiveCamera, element: HTMLElement) {
    this.camera = camera;
    this.element = element;
    element.addEventListener('pointerdown', (event) => {
      this.dragging = true;
      element.setPointerCapture(event.pointerId);
    });
    element.addEventListener('pointerup', (event) => {
      this.dragging = false;
      element.releasePointerCapture(event.pointerId);
    });
    element.addEventListener('pointermove', (event) => {
      if (!this.dragging) {
        return;
      }
      this.euler.setFromQuaternion(camera.quaternion);
      this.euler.y -= event.movementX * 0.003;
      this.euler.x = Math.max(-1.55, Math.min(1.55, this.euler.x - event.movementY * 0.003));
      camera.quaternion.setFromEuler(this.euler);
      this.onChange?.();
    });
    element.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        this.boost = Math.max(0.1, Math.min(10, this.boost * Math.exp(-event.deltaY * 0.001)));
      },
      { passive: false },
    );
    window.addEventListener('keydown', (event) => {
      this.keys.add(event.code);
    });
    window.addEventListener('keyup', (event) => {
      this.keys.delete(event.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
    });
  }

  get moving(): boolean {
    return this.keys.size > 0;
  }

  /** Moves by the held keys over `dt` seconds. */
  update(dt: number): void {
    const k = this.keys;
    const forward = Number(k.has('KeyW')) - Number(k.has('KeyS'));
    const right = Number(k.has('KeyD')) - Number(k.has('KeyA'));
    const up = Number(k.has('KeyE') || k.has('Space')) - Number(k.has('KeyQ') || k.has('KeyC'));
    if (forward === 0 && right === 0 && up === 0) {
      return;
    }
    const camera = this.camera;
    const ground = this.floor(camera.position.x, camera.position.z);
    const height = Math.max(2, camera.position.y - ground);
    const fast = k.has('ShiftLeft') || k.has('ShiftRight') ? 4 : 1;
    const speed = Math.max(8, height * 0.9) * this.boost * fast;
    this.move.set(right, 0, -forward).applyQuaternion(camera.quaternion);
    this.move.y += up;
    this.move.normalize().multiplyScalar(speed * dt);
    camera.position.add(this.move);
    camera.position.y = Math.max(ground + 1.2, camera.position.y);
    this.onChange?.();
  }
}
