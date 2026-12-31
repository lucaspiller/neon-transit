import { boundsOf, toGeometry } from '@neon-transit/assets';
import type { Texture } from 'three/webgpu';
import {
  BoxGeometry,
  CanvasTexture,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  Sprite,
  SpriteNodeMaterial,
} from 'three/webgpu';
import type { StopGhost, TransitFrame, TransitLayer } from './transit.ts';

/** Waiting counts: the strip is full at STRIP_FULL; amber from STOP_BUSY, pink from STOP_OVER (a bus's seats). */
const STRIP_FULL = 60;
const STOP_BUSY = 20;
const STOP_OVER = 60;
const STOP_FINE_COLOUR = 0x19e6ff;
const STOP_BUSY_COLOUR = 0xffb020;
const STOP_OVER_COLOUR = 0xff40d8;
/** The strip on the roof edge: thickness across and up, metres. */
const STRIP_DEPTH = 0.16;
const STRIP_HEIGHT = 0.07;
/** Badges fade in from BADGE_FROM to BADGE_FULL metres off; their height over the stop and share of the distance wide. */
const BADGE_FROM = 220;
const BADGE_FULL = 290;
const BADGE_LIFT = 9;
const BADGE_SCREEN = 0.045;

const smooth = (a: number, b: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

interface Badge {
  readonly sprite: Sprite;
  readonly material: SpriteNodeMaterial;
  readonly canvas: HTMLCanvasElement;
  readonly texture: Texture;
  key: string;
}

/** Stop shelters with their lit roof strips and far badges, and the ghost of a stop being placed. */
export class StopPieces {
  private readonly w: TransitLayer;
  private strips: InstancedMesh | undefined;
  private tracks: InstancedMesh | undefined;
  private readonly stripMaterial = new MeshBasicNodeMaterial();
  private readonly trackMaterial = new MeshBasicNodeMaterial({ color: 0x0b1018 });
  private readonly stripGeometry = (() => {
    const g = new BoxGeometry(1, 1, 1);
    g.translate(0.5, 0, 0);
    return g;
  })();
  /** Each stop's shelter matrix, transit.stops order. */
  private shelterMatrices: Matrix4[] = [];
  private readonly badges = new Group();
  private badgeList: Badge[] = [];

  constructor(w: TransitLayer) {
    this.w = w;
    this.badges.name = 'stop-badges';
  }

  clearStops(): void {
    for (const mesh of this.w.shelters) {
      this.w.root.remove(mesh);
      mesh.geometry.dispose();
    }
    this.w.shelters = [];
    for (const mesh of [this.strips, this.tracks]) {
      if (mesh !== undefined) {
        this.w.root.remove(mesh);
        mesh.dispose();
      }
    }
    this.strips = undefined;
    this.tracks = undefined;
    for (const badge of this.badgeList) {
      badge.material.dispose();
      badge.texture.dispose();
    }
    this.badges.clear();
    this.badgeList = [];
    this.shelterMatrices = [];
  }

  /**
   * The stop the Stop tool would place: a shelter on the kerb under the
   * cursor, so the player picks the side. Undefined hides it.
   */
  setGhost(ghost: StopGhost | undefined): void {
    if (ghost === undefined) {
      if (this.w.ghost !== undefined) {
        this.w.ghost.visible = false;
      }
      return;
    }
    if (this.w.ghost === undefined) {
      this.w.ghost = new Group();
      this.w.ghost.name = 'stop-ghost';
      for (const [name, mesh] of this.w.shelterModel.parts) {
        if (mesh.vertexCount > 0) {
          const part = new Mesh(toGeometry(mesh), this.w.materials[name].material);
          this.w.ghostMeshes.push(part);
          this.w.ghost.add(part);
        }
      }
      this.w.ghost.matrixAutoUpdate = false;
      this.w.root.add(this.w.ghost);
    }
    this.w.shelterAt(ghost.edge, ghost.t, ghost.x, ghost.y, ghost.side, this.w.ghost.matrix);
    this.w.ghost.matrixWorldNeedsUpdate = true;
    this.w.ghost.visible = true;
  }

  /** A shelter on each stop's kerb, a strip on its roof and a badge over it. */
  buildStops(frame: TransitFrame): void {
    this.clearStops();
    const { stops } = frame.transit;
    if (stops.length === 0) {
      return;
    }
    const matrices: Matrix4[] = [];
    for (const stop of stops) {
      matrices.push(this.w.shelterAt(stop.edge, stop.t, stop.x, stop.y, stop.side, new Matrix4()));
    }
    this.shelterMatrices = matrices;
    for (const [name, mesh] of this.w.shelterModel.parts) {
      if (mesh.vertexCount === 0) {
        continue;
      }
      const instanced = new InstancedMesh(
        toGeometry(mesh),
        this.w.materials[name].material,
        matrices.length,
      );
      matrices.forEach((m, i) => {
        instanced.setMatrixAt(i, m);
      });
      instanced.computeBoundingSphere();
      instanced.name = `stop-${name}`;
      this.w.shelters.push(instanced);
      this.w.root.add(instanced);
    }
    // The dark track along the roof edge, full length; the lit strip fills it.
    const { min, max } = this.box();
    const track = roofStrip(
      min[0] ?? 0,
      (max[1] ?? 0) - STRIP_DEPTH / 2,
      (max[2] ?? 0) + STRIP_HEIGHT / 2,
      (max[0] ?? 0) - (min[0] ?? 0),
    );
    this.tracks = new InstancedMesh(this.stripGeometry, this.trackMaterial, stops.length);
    matrices.forEach((m, i) => {
      this.tracks?.setMatrixAt(i, m.clone().multiply(track));
    });
    this.tracks.computeBoundingSphere();
    this.tracks.name = 'stop-tracks';
    this.w.root.add(this.tracks);
    this.strips = new InstancedMesh(this.stripGeometry, this.stripMaterial, stops.length);
    this.strips.instanceMatrix.setUsage(DynamicDrawUsage);
    this.strips.frustumCulled = false;
    this.strips.name = 'stop-strips';
    this.w.root.add(this.strips);
    if (!this.badges.parent) {
      this.w.root.add(this.badges);
    }
    if (typeof document !== 'undefined') {
      this.badgeList = stops.map(() => makeBadge());
      for (const badge of this.badgeList) {
        this.badges.add(badge.sprite);
      }
    }
  }

  private box(): { min: number[]; max: number[] } {
    this.w.shelterBox ??= boundsOf(this.w.shelterModel);
    return this.w.shelterBox;
  }

  /** Strips fill with the crowd waiting, coloured by how bad it is; badges show the count and lines. */
  paintRings(frame: TransitFrame): void {
    const strips = this.strips;
    if (strips === undefined) {
      return;
    }
    const { min, max } = this.box();
    const colour = new Color();
    const local = new Matrix4();
    const lift = 0.012;
    frame.transit.stops.forEach((stop, i) => {
      const waiting = frame.stopWaiting[i] ?? 0;
      const fill = waiting === 0 ? 0.0001 : Math.max(0.06, Math.min(1, waiting / STRIP_FULL));
      roofStrip(
        min[0] ?? 0,
        (max[1] ?? 0) - STRIP_DEPTH / 2,
        (max[2] ?? 0) + STRIP_HEIGHT / 2 + lift,
        ((max[0] ?? 0) - (min[0] ?? 0)) * fill,
        1.15,
        local,
      );
      const shelter = this.shelterMatrices[i];
      if (shelter !== undefined) {
        strips.setMatrixAt(i, shelter.clone().multiply(local));
      }
      colour.setHex(stopColour(waiting)).multiplyScalar(2.2);
      strips.setColorAt(i, colour);
      const badge = this.badgeList[i];
      if (badge !== undefined) {
        const lines = frame.transit.lines
          .filter((line) => servesStop(line.edges, stop.edge, stop.side))
          .map((line) => line.colour);
        const key = `${String(waiting)}:${lines.join(',')}`;
        if (key !== badge.key) {
          badge.key = key;
          drawBadge(badge.canvas, waiting, lines);
          badge.texture.needsUpdate = true;
        }
      }
    });
    strips.count = frame.transit.stops.length;
    strips.instanceMatrix.needsUpdate = true;
    if (strips.instanceColor !== null) {
      strips.instanceColor.needsUpdate = true;
    }
  }

  /** Each frame: the badges face the camera, keep their size on screen and fade in from afar. */
  updateBadges(eye: readonly [number, number, number] | undefined): void {
    if (eye === undefined) {
      return;
    }
    const { max } = this.box();
    this.badgeList.forEach((badge, i) => {
      const m = this.shelterMatrices[i];
      if (m === undefined) {
        return;
      }
      const e = m.elements;
      const x = e[12];
      const y = e[13];
      const z = e[14] + (max[2] ?? 3) + BADGE_LIFT;
      const d = Math.hypot(x - eye[0], y - eye[1], z - eye[2]);
      const on = smooth(BADGE_FROM, BADGE_FULL, d);
      badge.sprite.visible = on > 0;
      if (on > 0) {
        badge.material.opacity = on;
        const wide = d * BADGE_SCREEN;
        badge.sprite.scale.set(wide, wide * 0.375, 1);
        badge.sprite.position.set(x, y, z);
      }
    });
  }
}

/** The roof strip in the shelter's frame: from (x, y, z), `length` along x. */
function roofStrip(
  x: number,
  y: number,
  z: number,
  length: number,
  thick = 1,
  out = new Matrix4(),
): Matrix4 {
  return out.makeScale(length, STRIP_DEPTH * thick, STRIP_HEIGHT * thick).setPosition(x, y, z);
}

export function stopColour(waiting: number): number {
  return waiting >= STOP_OVER
    ? STOP_OVER_COLOUR
    : waiting >= STOP_BUSY
      ? STOP_BUSY_COLOUR
      : STOP_FINE_COLOUR;
}

/** A line serves a stop when it drives the stop's street on the stop's side (2e from → to is the right-hand kerb). */
function servesStop(edges: Int32Array, edge: number, side: 1 | -1): boolean {
  const want = 2 * edge + (side === 1 ? 0 : 1);
  return edges.includes(want);
}

function makeBadge(): Badge {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = 'srgb';
  const material = new SpriteNodeMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const sprite = new Sprite(material);
  sprite.renderOrder = 12;
  sprite.visible = false;
  return { sprite, material, canvas, texture, key: '' };
}

/** Seven segments per digit, a to g, as [x0, y0, x1, y1] in a 1 × 2 cell. */
const SEGMENTS: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 1, 0],
  [1, 0, 1, 1],
  [1, 1, 1, 2],
  [0, 2, 1, 2],
  [0, 1, 0, 2],
  [0, 0, 0, 1],
  [0, 1, 1, 1],
];
const DIGITS = [
  'abcdef',
  'bc',
  'abged',
  'abgcd',
  'fgbc',
  'afgcd',
  'afgedc',
  'abc',
  'abcdefg',
  'abcdfg',
];

/** The pill: count in segment glyphs, then a dot per line colour. */
function drawBadge(canvas: HTMLCanvasElement, waiting: number, lines: readonly number[]): void {
  const g = canvas.getContext('2d');
  if (g === null) {
    return;
  }
  const W = canvas.width;
  const H = canvas.height;
  g.clearRect(0, 0, W, H);
  const r = H / 2 - 4;
  g.beginPath();
  g.roundRect(4, 4, W - 8, H - 8, r);
  g.fillStyle = 'rgba(6, 8, 16, 0.88)';
  g.fill();
  const accent = `#${stopColour(waiting).toString(16).padStart(6, '0')}`;
  g.lineWidth = 5;
  g.strokeStyle = accent;
  g.stroke();
  // Digits.
  const text = String(Math.min(waiting, 999));
  const cw = 22;
  const ch = 24;
  const gap = 14;
  g.strokeStyle = '#f4f8ff';
  g.lineWidth = 7;
  g.lineCap = 'round';
  g.shadowColor = accent;
  g.shadowBlur = 10;
  let x = 30;
  const y = H / 2 - ch;
  for (const c of text) {
    const on = DIGITS[Number(c)] ?? '';
    for (const s of on) {
      const seg = SEGMENTS['abcdefg'.indexOf(s)];
      if (seg === undefined) {
        continue;
      }
      g.beginPath();
      g.moveTo(x + seg[0] * cw, y + seg[1] * ch);
      g.lineTo(x + seg[2] * cw, y + seg[3] * ch);
      g.stroke();
    }
    x += cw + gap;
  }
  g.shadowBlur = 0;
  // Line dots.
  let dx = Math.max(x + 8, 130);
  for (const colour of lines.slice(0, 4)) {
    g.beginPath();
    g.arc(dx, H / 2, 11, 0, Math.PI * 2);
    g.fillStyle = `#${colour.toString(16).padStart(6, '0')}`;
    g.fill();
    dx += 28;
  }
}
