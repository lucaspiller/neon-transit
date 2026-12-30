import type { City } from '@neon-transit/core';
import type { Camera } from 'three';
import { Vector3 } from 'three';

/** Labels shown at most, nearest the camera first, so a whole city stays cheap. */
const MAX_LABELS = 300;
/** Metres from the camera past which nothing is labelled: too small to read. */
const REACH = 900;

/**
 * Debug: junction (node) numbers, and street (edge) numbers at each
 * street's middle, as HTML labels over the 3D view, for screenshots that
 * say which junction or street is which (`yarn probe --edges` takes the
 * street numbers). Sits just after the canvas, so it hides with it.
 */
export class NumberLabels {
  private readonly root: HTMLDivElement;
  private readonly pool: HTMLDivElement[] = [];
  private readonly point = new Vector3();
  /** Labelled points: x, y, z (city space) per point; a point is a node, then a street's middle. */
  private points = new Float64Array(0);
  private nodeCount = 0;
  private order = new Int32Array(0);
  private distance = new Float64Array(0);

  constructor(canvas: HTMLCanvasElement) {
    this.root = document.createElement('div');
    this.root.className = 'number-labels';
    this.root.hidden = true;
    canvas.after(this.root);
  }

  get shown(): boolean {
    return this.root.hidden !== true;
  }

  set shown(on: boolean) {
    this.root.hidden = !on;
  }

  setCity(city: City): void {
    const nodes = city.nodes;
    const edges = city.edges;
    const n = nodes.x.length;
    const m = edges.from.length;
    this.nodeCount = n;
    this.points = new Float64Array(3 * (n + m));
    for (let i = 0; i < n; i++) {
      this.points[3 * i] = nodes.x[i] ?? 0;
      this.points[3 * i + 1] = nodes.y[i] ?? 0;
      this.points[3 * i + 2] = nodes.z[i] ?? 0;
    }
    for (let e = 0; e < m; e++) {
      const a = edges.from[e] ?? 0;
      const b = edges.to[e] ?? 0;
      for (let k = 0; k < 3; k++) {
        this.points[3 * (n + e) + k] =
          ((this.points[3 * a + k] ?? 0) + (this.points[3 * b + k] ?? 0)) / 2;
      }
    }
    this.order = new Int32Array(n + m);
    this.distance = new Float64Array(n + m);
  }

  /** Places the labels for the camera; call after it moves (each frame). */
  update(camera: Camera, width: number, height: number): void {
    if (this.root.hidden === true) {
      return;
    }
    const eye = camera.position;
    const count = this.points.length / 3;
    let near = 0;
    for (let i = 0; i < count; i++) {
      // City (x, y, z up) to the scene's (x, z, -y).
      const dx = (this.points[3 * i] ?? 0) - eye.x;
      const dy = -(this.points[3 * i + 1] ?? 0) - eye.z;
      const dz = (this.points[3 * i + 2] ?? 0) - eye.y;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < REACH * REACH) {
        this.distance[i] = d;
        this.order[near++] = i;
      }
    }
    const nearest = Array.from(this.order.subarray(0, near)).sort(
      (a, b) => (this.distance[a] ?? 0) - (this.distance[b] ?? 0),
    );
    let used = 0;
    for (const i of nearest) {
      if (used >= MAX_LABELS) {
        break;
      }
      const p = this.point
        .set(
          this.points[3 * i] ?? 0,
          (this.points[3 * i + 2] ?? 0) + 1,
          -(this.points[3 * i + 1] ?? 0),
        )
        .project(camera);
      if (p.z > 1 || p.x < -1 || p.x > 1 || p.y < -1 || p.y > 1) {
        continue;
      }
      const label = this.label(used++);
      const node = i < this.nodeCount;
      label.textContent = node ? `J${String(i)}` : `S${String(i - this.nodeCount)}`;
      label.className = node ? 'junction' : 'street';
      label.style.transform = `translate(${(((p.x + 1) / 2) * width).toFixed(0)}px, ${(((1 - p.y) / 2) * height).toFixed(0)}px) translate(-50%, -50%)`;
    }
    for (let i = used; i < this.pool.length; i++) {
      const label = this.pool[i];
      if (label !== undefined) {
        label.hidden = true;
      }
    }
  }

  private label(i: number): HTMLDivElement {
    let label = this.pool[i];
    if (label === undefined) {
      label = document.createElement('div');
      this.pool.push(label);
      this.root.append(label);
    }
    label.hidden = false;
    return label;
  }
}
