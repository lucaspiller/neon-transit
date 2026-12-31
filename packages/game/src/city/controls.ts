import type { PerspectiveCamera } from 'three/webgpu';
import { Plane, Raycaster, Vector2, Vector3 } from 'three/webgpu';
import type { Box } from './camera-limits.ts';
import {
  cityBox,
  eyeMargin,
  farPlane,
  limitPan,
  MAX_DISTANCE_NO_CITY,
  maxDistance,
  MIN_FAR,
  PAN_MARGIN,
} from './camera-limits.ts';

const MIN_DISTANCE = 12;
const MIN_PITCH = 0.08;
const MAX_PITCH = 1.52;
/** Zoom per wheel notch (100 px of deltaY). */
const ZOOM_STEP = 0.85;
const ROTATE_SPEED = 0.005;
const KEY_ROTATE = 1.6;
/** The tilt the furthest zoom is worked out at: the one a camera starts with. */
const DEFAULT_PITCH = 0.8;
/** Per second, how much of the way a camera that is out of bounds slides back in. */
const SETTLE = 0.995;

/**
 * City builder camera: it orbits a point on the ground. The wheel zooms
 * toward whatever is under the cursor, right drag grabs the ground and pans,
 * middle drag (and left, with `leftRotates`) turns and tilts. WASD or the
 * arrows pan, Q and E turn, shift goes faster. Works in three space (y up).
 *
 * With a city set (`setCity`) the target and the eye stay within 500 m of its
 * square and the furthest zoom just about shows all of it (camera-limits.ts).
 * A pose set from a script (`setPose`) is exact, even out of bounds; the
 * limits then only let it come in, and a frame's `update` slides it back.
 */
export class CityControls {
  readonly camera: PerspectiveCamera;
  readonly element: HTMLElement;
  /** Ground height under a point (three space x, z). */
  floor: (x: number, z: number) => number = () => 0;
  /** Off, it ignores the mouse and keys: the view is hidden. */
  enabled = true;
  /** Counts the player's pans (a drag or the keys), so a camera following something knows to let go. */
  pans = 0;

  private readonly target = new Vector3();
  /** The city's square, or undefined for no limits. */
  private box: Box | undefined;
  private citySize = 0;
  /** Where the target and the eye (x, z) were after the last placing. */
  private lastTarget = { x: 0, z: 0 };
  private lastEye = { x: 0, z: 0 };
  private distance = 1000;
  private yaw = 0;
  private pitch = 0.8;
  private readonly keys = new Set<string>();
  private readonly raycaster = new Raycaster();
  private readonly plane = new Plane(new Vector3(0, 1, 0));
  private readonly pointer = new Vector2();
  private readonly hit = new Vector3();
  private drag: { mode: 'pan' | 'rotate'; grab: Vector3; planeY: number } | undefined;

  constructor(
    camera: PerspectiveCamera,
    element: HTMLElement,
    options: { leftRotates?: boolean } = {},
  ) {
    const leftRotates = options.leftRotates ?? true;
    this.camera = camera;
    this.element = element;
    element.addEventListener('contextmenu', (event) => {
      event.preventDefault();
    });
    element.addEventListener('pointerdown', (event) => {
      if (!this.enabled || (event.button === 0 && !leftRotates)) {
        return;
      }
      if (event.button === 1) {
        // Middle click would start the browser's autoscroll.
        event.preventDefault();
      }
      const mode = event.button === 2 ? 'pan' : 'rotate';
      const planeY = this.target.y;
      const grab = this.groundAt(event, planeY)?.clone() ?? this.target.clone();
      this.drag = { mode, grab, planeY };
      element.setPointerCapture(event.pointerId);
    });
    const end = (event: PointerEvent): void => {
      this.drag = undefined;
      if (element.hasPointerCapture(event.pointerId)) {
        element.releasePointerCapture(event.pointerId);
      }
    };
    element.addEventListener('pointerup', end);
    element.addEventListener('pointercancel', end);
    element.addEventListener('pointermove', (event) => {
      if (this.drag === undefined) {
        return;
      }
      if (this.drag.mode === 'rotate') {
        this.yaw -= event.movementX * ROTATE_SPEED;
        this.pitch = clamp(this.pitch + event.movementY * ROTATE_SPEED, MIN_PITCH, MAX_PITCH);
        this.apply();
        return;
      }
      // Keep the grabbed point under the cursor: move the target by however
      // far the ground under the cursor slid.
      const now = this.groundAt(event, this.drag.planeY);
      if (now !== undefined) {
        this.pans++;
        const x = this.target.x + this.drag.grab.x - now.x;
        const z = this.target.z + this.drag.grab.z - now.z;
        this.target.x = x;
        this.target.z = z;
        this.apply();
        if (this.target.x !== x || this.target.z !== z) {
          // Held at the limit: grab the ground afresh, so the drag back starts at once.
          this.camera.updateMatrixWorld();
          this.drag.grab = this.groundAt(event, this.drag.planeY)?.clone() ?? this.drag.grab;
        }
      }
    });
    element.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        if (!this.enabled) {
          return;
        }
        this.zoomAt(event, Math.pow(ZOOM_STEP, -event.deltaY / 100));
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

  /** Puts the camera at `eye` looking at `target`, both three space. */
  setPose(eye: Vector3, target: Vector3): void {
    this.target.copy(target);
    const offset = eye.clone().sub(target);
    // Exact: a script may put the camera where the limits would not.
    this.distance = Math.max(MIN_DISTANCE, Math.min(offset.length(), MAX_DISTANCE_NO_CITY));
    this.yaw = Math.atan2(offset.x, offset.z);
    this.pitch = Math.asin(clamp(offset.y / (offset.length() || 1), -1, 1));
    this.apply(false);
  }

  /** Sets the city the limits are measured against: its side in metres, city space [0, size]². */
  setCity(size: number): void {
    this.citySize = size;
    this.box = cityBox(size);
    this.apply();
  }

  /** The furthest the camera may stand from its target now: the whole city on screen, a bit less. */
  get maxDistance(): number {
    return this.farthest();
  }

  /**
   * Slides what the camera looks at toward (x, y, z), three space, keeping
   * its angle: `ease` of the way per tick of 1/60 s, so it trails a moving
   * thing smoothly; 1 jumps. With `close` it closes in (or backs off) to
   * that distance and tilts to that pitch (radians above level) too, at the
   * same rate, so a bus in a narrow street isn't hidden behind the blocks.
   * Returns how far off the distance still is.
   */
  moveTo(
    x: number,
    y: number,
    z: number,
    dt: number,
    ease = 1,
    close?: { distance: number; pitch: number },
  ): number {
    const t = ease >= 1 ? 1 : 1 - Math.pow(1 - ease, dt * 60);
    this.target.x += (x - this.target.x) * t;
    this.target.y += (y - this.target.y) * t;
    this.target.z += (z - this.target.z) * t;
    if (close !== undefined) {
      const goal = clamp(close.distance, MIN_DISTANCE, this.farthest());
      this.distance += (goal - this.distance) * t;
      this.pitch += (close.pitch - this.pitch) * t;
    }
    this.apply();
    return close === undefined ? 0 : Math.abs(this.distance - close.distance);
  }

  /** Pans and turns by the held keys over `dt` seconds. */
  update(dt: number): void {
    this.settle(dt);
    const k = this.keys;
    const forward =
      Number(k.has('KeyW') || k.has('ArrowUp')) - Number(k.has('KeyS') || k.has('ArrowDown'));
    const right =
      Number(k.has('KeyD') || k.has('ArrowRight')) - Number(k.has('KeyA') || k.has('ArrowLeft'));
    const turn = Number(k.has('KeyQ')) - Number(k.has('KeyE'));
    if (!this.enabled || (forward === 0 && right === 0 && turn === 0)) {
      return;
    }
    if (forward !== 0 || right !== 0) {
      this.pans++;
    }
    const fast = k.has('ShiftLeft') || k.has('ShiftRight') ? 3 : 1;
    const step = this.distance * 0.9 * fast * dt;
    // Forward is away from the camera, along the ground.
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    this.target.x += (fx * forward - fz * right) * step;
    this.target.z += (fz * forward + fx * right) * step;
    this.yaw += turn * KEY_ROTATE * dt;
    this.apply();
  }

  private zoomAt(event: MouseEvent, factor: number): void {
    // Zooming in is always allowed, even from past the furthest (a script's pose, a window that grew).
    const next = clamp(
      this.distance * factor,
      MIN_DISTANCE,
      Math.max(this.farthest(), Math.min(this.distance, MAX_DISTANCE_NO_CITY)),
    );
    const point = this.groundAt(event, this.target.y);
    if (point !== undefined) {
      // Slide the target toward the point so it stays under the cursor.
      const t = 1 - next / this.distance;
      this.target.x += (point.x - this.target.x) * t;
      this.target.z += (point.z - this.target.z) * t;
    }
    this.distance = next;
    this.apply();
  }

  private farthest(): number {
    if (this.box === undefined) {
      return MAX_DISTANCE_NO_CITY;
    }
    return maxDistance(this.citySize, this.camera.fov, this.camera.aspect, DEFAULT_PITCH);
  }

  private eyeLimit(): number {
    return eyeMargin(this.citySize, this.farthest());
  }

  /** The eye's flat offset from the target, x and z. */
  private eyeOffset(): { x: number; z: number } {
    const flat = Math.cos(this.pitch) * this.distance;
    return { x: Math.sin(this.yaw) * flat, z: Math.cos(this.yaw) * flat };
  }

  /** A camera out of bounds (a script's pose, a window that changed shape) slides back in. */
  private settle(dt: number): void {
    const box = this.box;
    if (box === undefined) {
      return;
    }
    const t = 1 - Math.pow(1 - SETTLE, Math.min(dt, 0.1));
    const goal = limitPan(
      box,
      this.target,
      this.eyeOffset(),
      undefined,
      undefined,
      PAN_MARGIN,
      this.eyeLimit(),
    );
    const far = this.farthest();
    const over = this.distance > far + 0.5;
    if (goal.x === this.target.x && goal.z === this.target.z && !over) {
      return;
    }
    this.target.x += (goal.x - this.target.x) * t;
    this.target.z += (goal.z - this.target.z) * t;
    if (over) {
      this.distance += (far - this.distance) * t;
    }
    this.apply();
  }

  /** Where the cursor's ray meets the level plane at height `y`. */
  private groundAt(event: MouseEvent, y: number): Vector3 | undefined {
    const rect = this.element.getBoundingClientRect();
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    this.plane.constant = -y;
    return this.raycaster.ray.intersectPlane(this.plane, this.hit) ?? undefined;
  }

  /** Places the camera; `follow` keeps the target on the ground and the eye above it. */
  private apply(follow = true): void {
    if (follow && this.box !== undefined) {
      const spot = limitPan(
        this.box,
        this.target,
        this.eyeOffset(),
        this.lastTarget,
        this.lastEye,
        PAN_MARGIN,
        this.eyeLimit(),
      );
      this.target.x = spot.x;
      this.target.z = spot.z;
    }
    if (follow) {
      this.target.y = this.floor(this.target.x, this.target.z);
    }
    const flat = Math.cos(this.pitch) * this.distance;
    const camera = this.camera;
    camera.position.set(
      this.target.x + Math.sin(this.yaw) * flat,
      this.target.y + Math.sin(this.pitch) * this.distance,
      this.target.z + Math.cos(this.yaw) * flat,
    );
    if (follow) {
      const ground = this.floor(camera.position.x, camera.position.z) + 2;
      camera.position.y = Math.max(camera.position.y, ground);
    }
    camera.lookAt(this.target);
    camera.near =
      camera.position.y - this.floor(camera.position.x, camera.position.z) < 30 ? 0.3 : 2;
    camera.far =
      this.box === undefined
        ? MIN_FAR
        : farPlane(this.citySize, Math.max(this.farthest(), this.distance));
    this.lastTarget = { x: this.target.x, z: this.target.z };
    this.lastEye = { x: camera.position.x, z: camera.position.z };
    camera.updateProjectionMatrix();
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
