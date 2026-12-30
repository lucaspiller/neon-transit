import * as THREE from 'three';
import type { Mark } from '@neon-transit/roadlab/marks.ts';
import { dashes } from '@neon-transit/roadlab/math.ts';
import {
  fillRegion,
  flatLevel,
  ringRegion,
  slab,
  solidGeometry,
  strokeRegion,
} from '@neon-transit/roadlab/roads3d.ts';
import type { PathsD } from '@countertype/clipper2-ts';
import type { Point } from '@neon-transit/roadlab/math.ts';

// The 3D view: camera, ground picking, and the editing overlays (see marks.ts), which become
// raised slabs drawn on top of everything. Map x,y is world x,z. The roads are built in roads3d.ts.

export interface View {
  center: Point;
  zoom: number;
  yaw: number;
  pitch: number;
}

const maxPitch = (75 * Math.PI) / 180;
const materials = new Map<string, THREE.MeshBasicMaterial>();

// Overlays float this far above the road surface and are this thick.
const overlayLift = 0.27;
const overlayDepth = 0.06;

function material(color: string, opacity: number): THREE.MeshBasicMaterial {
  const key = `${color}|${opacity.toFixed(3)}`;
  let m = materials.get(key);
  if (m === undefined) {
    m = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color),
      vertexColors: true,
      // Overlays share the transparent pass, drawn after the road meshes in renderOrder.
      transparent: true,
      opacity,
      depthWrite: opacity === 1,
      side: THREE.DoubleSide,
      // Otherwise three.js draws a transparent double-sided mesh twice, back faces then front,
      // flipping the material's side in between, which makes it look its shader up again for
      // every mark every frame. Marks are thin slabs that don't need it.
      forceSinglePass: true,
    });
    materials.set(key, m);
  }
  return m;
}

// Untextured and unshaded, for the poles.
function plain(color: string, opacity: number): THREE.MeshBasicMaterial {
  const key = `plain|${color}|${opacity.toFixed(3)}`;
  let m = materials.get(key);
  if (m === undefined) {
    m = new THREE.MeshBasicMaterial({ color: new THREE.Color(color), transparent: true, opacity });
    materials.set(key, m);
  }
  return m;
}

function textMesh(
  text: string,
  x: number,
  y: number,
  size: number,
  fill: string,
  stroke: string,
  strokeWidth: number,
): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
  const px = 48;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = `700 ${String(px)}px monospace`;
  if (ctx === null)
    return new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  ctx.font = font;
  const pad = Math.ceil((strokeWidth / size) * px);
  const width = Math.ceil(ctx.measureText(text).width) + pad * 2;
  const height = Math.ceil(px * 1.3) + pad * 2;
  canvas.width = width;
  canvas.height = height;
  ctx.font = font;
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  ctx.lineWidth = (strokeWidth / size) * px;
  ctx.strokeStyle = stroke;
  ctx.fillStyle = fill;
  const baseline = pad + px;
  ctx.strokeText(text, pad, baseline);
  ctx.fillText(text, pad, baseline);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const scale = size / px;
  const geometry = new THREE.PlaneGeometry(width * scale, height * scale);
  // The plane faces the camera, so put the text's baseline start a little up and right of the
  // point. The mesh turns with the camera every frame.
  const gap = size * 0.8;
  geometry.translate(
    gap - pad * scale + (width * scale) / 2,
    gap + baseline * scale - (height * scale) / 2,
    0,
  );
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      forceSinglePass: true,
    }),
  );
  mesh.position.set(x, 0, y);
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    mesh.quaternion.copy(camera.quaternion);
    mesh.updateMatrixWorld();
  };
  return mesh;
}

export class OverlayLayer {
  readonly group = new THREE.Group();
  private meshes: THREE.Mesh[] = [];
  private shapes: Mark[] = [];
  private builtZoom = 0;
  private screenSized = false;
  // Marks lie on this height field (the roads), unless they bring their own.
  height: ((p: Point) => number) | undefined;

  private readonly owner: Scene3D;
  private readonly order: number;

  constructor(owner: Scene3D, order: number) {
    this.owner = owner;
    this.order = order;
    owner.scene.add(this.group);
  }

  set marks(marks: Mark[]) {
    this.shapes = marks;
    this.build();
  }

  // Screen-sized marks are measured in pixels, so rebuild them when the zoom changes.
  rezoom(): void {
    if (this.screenSized && this.builtZoom !== this.owner.view.zoom) this.build();
  }

  private build(): void {
    for (const { geometry, material: m } of this.meshes) {
      geometry.dispose();
      // Free the label texture but not its material: disposing the last textured material makes
      // three.js drop the shader and compile it again for the next label, a ~100 ms stall.
      if (m instanceof THREE.MeshBasicMaterial && m.map !== null) m.map.dispose();
    }
    this.group.clear();
    this.meshes = [];
    const zoom = this.owner.view.zoom;
    this.builtZoom = zoom;
    this.screenSized = this.shapes.some(
      (mark) => mark.kind === 'pole' || ('screen' in mark && (mark.screen ?? false)),
    );
    let order = this.order;
    // Occluded marks draw before any layer clears the depth buffer (the first is at 10), so the
    // roads still hide them.
    let behind = 2;
    let occluded = false;
    let onTop: THREE.Mesh | undefined;
    const add = (mesh: THREE.Mesh): void => {
      if (occluded) {
        mesh.renderOrder = behind;
        behind += 0.001;
      } else {
        mesh.renderOrder = order++;
        onTop ??= mesh;
      }
      mesh.frustumCulled = false;
      this.meshes.push(mesh);
      this.group.add(mesh);
    };
    // Opaque marks are solid slabs. Each one sits a hair above the last so later marks win.
    let lift: ((p: Point) => number) | undefined;
    const solid = (region: PathsD, color: string, opacity: number): void => {
      const top = overlayLift + overlayDepth + this.meshes.length * 0.002;
      const base = opacity === 1 ? overlayLift : top;
      const flat = flatLevel(base, top);
      const ground = lift;
      const level =
        ground === undefined
          ? flat
          : (p: Point): readonly [number, number] => {
              const h = ground(p);
              return [base + h, top + h];
            };
      add(new THREE.Mesh(solidGeometry(slab(region, level)), material(color, opacity)));
    };
    for (const mark of this.shapes) {
      const opacity = mark.opacity ?? 1;
      lift = mark.lift ?? this.height;
      occluded = mark.occluded ?? false;
      if (mark.kind === 'line') {
        const unit = mark.screen === true ? 1 / zoom : 1;
        const pieces =
          mark.dash === undefined
            ? [mark.points]
            : dashes(mark.points, mark.dash[0] * unit, mark.dash[1] * unit, 0);
        solid(strokeRegion(pieces, mark.width * unit, mark.round), mark.color, opacity);
      } else if (mark.kind === 'dot') {
        const width = (mark.width ?? 1) / (mark.screen === true ? zoom : 1);
        if (mark.fill !== undefined) solid(ringRegion(mark.at, mark.radius), mark.fill, opacity);
        if (mark.stroke !== undefined) {
          const inner = Math.max(0, mark.radius - width / 2);
          solid(ringRegion(mark.at, mark.radius + width / 2, inner), mark.stroke, opacity);
        }
      } else if (mark.kind === 'area') {
        solid(fillRegion([mark.polygon]), mark.fill, opacity * (mark.fillOpacity ?? 1));
        const first = mark.polygon[0];
        if (mark.stroke !== undefined && first !== undefined) {
          solid(strokeRegion([[...mark.polygon, first]], mark.width ?? 1), mark.stroke, opacity);
        }
      } else if (mark.kind === 'pole') {
        const width = mark.width / zoom;
        const [dash, gap] = [mark.dash[0] / zoom, mark.dash[1] / zoom];
        const [low, high] = [Math.min(mark.from, mark.to), Math.max(mark.from, mark.to)];
        for (let h = low; h < high; h += dash + gap) {
          const length = Math.min(dash, high - h);
          const piece = new THREE.Mesh(
            new THREE.BoxGeometry(width, length, width),
            plain(mark.color, opacity),
          );
          piece.position.set(mark.at.x, overlayLift + h + length / 2, mark.at.y);
          add(piece);
        }
      } else {
        const text = textMesh(
          mark.text,
          mark.at.x,
          mark.at.y,
          mark.size,
          mark.color,
          mark.halo,
          mark.haloWidth,
        );
        text.position.y =
          overlayLift + overlayDepth + this.meshes.length * 0.002 + (lift?.(mark.at) ?? 0);
        text.material.opacity = opacity;
        add(text);
      }
    }
    // Each layer starts on a clear depth buffer: overlays always show over the roads and the
    // layers below, but still hide their own back walls.
    const first = onTop;
    if (first !== undefined) {
      const own = first.onBeforeRender.bind(first);
      first.onBeforeRender = (renderer, ...rest) => {
        renderer.clearDepth();
        own(renderer, ...rest);
      };
    }
    this.owner.render();
  }
}

// Writes a buffer into a geometry's attribute, growing it only when it runs out of room, so a
// layer redrawn every frame keeps its buffers.
function write(geometry: THREE.BufferGeometry, values: readonly number[]): void {
  let attribute = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (attribute === undefined || attribute.array.length < values.length) {
    attribute = new THREE.BufferAttribute(new Float32Array(Math.max(3072, values.length * 2)), 3);
    attribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', attribute);
  }
  attribute.array.set(values);
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, values.length);
  attribute.needsUpdate = true;
  geometry.setDrawRange(0, values.length / 3);
}

// A drag's surfaces as it would leave them, drawn flat over the roads: a translucent fill (the
// asphalt over the pavement reads darker) and outlines, red where the drag isn't allowed. Cheap
// enough for every pointer move: no meshes or materials made, only the buffers written.
export class Ghost {
  private readonly fill = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.28,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      forceSinglePass: true,
    }),
  );
  private readonly edges = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ transparent: true, opacity: 0.9, depthTest: false }),
  );
  private readonly owner: Scene3D;

  constructor(owner: Scene3D) {
    this.owner = owner;
    for (const part of [this.fill, this.edges]) {
      part.frustumCulled = false;
      part.visible = false;
      // Over the roads and the marks on them.
      part.renderOrder = 1_900_000;
      owner.scene.add(part);
    }
  }

  // The surfaces, and the node being dragged as a disc of `radius` at height `h`.
  show(
    surfaces: readonly { asphalt: Point[]; pavement: Point[] }[],
    height: (p: Point) => number,
    node: { at: Point; h: number; radius: number },
    rejected: boolean,
  ): void {
    const triangles: number[] = [];
    const lines: number[] = [];
    const lift = overlayLift + overlayDepth;
    const disc = Array.from({ length: 24 }, (_, i) => ({
      x: node.at.x + node.radius * Math.cos((i / 24) * 2 * Math.PI),
      y: node.at.y + node.radius * Math.sin((i / 24) * 2 * Math.PI),
    }));
    const outlines = surfaces.flatMap(({ pavement, asphalt }) => [pavement, asphalt]);
    // The disc twice, so it reads stronger than the surfaces under it.
    for (const [k, outline] of [...outlines, disc, disc].entries()) {
      if (outline.length < 3) continue;
      const own = k < outlines.length;
      const ys = outline.map((p) => (own ? height(p) : node.h) + lift);
      const faces = THREE.ShapeUtils.triangulateShape(
        outline.map(({ x, y }) => new THREE.Vector2(x, y)),
        [],
      );
      for (const face of faces) {
        for (const i of face) {
          const p = outline[i];
          if (p !== undefined) triangles.push(p.x, ys[i] ?? lift, p.y);
        }
      }
      for (const [i, p] of outline.entries()) {
        const j = (i + 1) % outline.length;
        const q = outline[j] ?? p;
        lines.push(p.x, ys[i] ?? lift, p.y, q.x, ys[j] ?? lift, q.y);
      }
    }
    write(this.fill.geometry, triangles);
    write(this.edges.geometry, lines);
    const color = rejected ? '#ff6b57' : '#8fe3ff';
    this.fill.material.color.set(color);
    this.edges.material.color.set(color);
    this.fill.visible = this.edges.visible = true;
    this.owner.render();
  }

  hide(): void {
    if (!this.fill.visible) return;
    this.fill.visible = this.edges.visible = false;
    this.owner.render();
  }
}

function geo(positions: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return g;
}

export class Scene3D {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 20000);
  readonly renderer: THREE.WebGLRenderer;
  readonly view: View = { center: { x: 0, y: 0 }, zoom: 4, yaw: 0, pitch: 0 };
  private readonly grids: THREE.LineSegments[] = [];
  private frame = 0;
  private readonly raycaster = new THREE.Raycaster();
  private readonly ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  readonly element: HTMLElement;
  // The flat grid, hidden while there is terrain to read the ground by.
  grid = true;

  constructor(element: HTMLElement) {
    this.element = element;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.setClearColor('#141f28');
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    element.prepend(this.renderer.domElement);
    for (const [spacing, half, color, order] of [
      [10, 2000, '#22303b', 0],
      [50, 6000, '#304453', 1],
    ] as const) {
      const grid = gridLines(spacing, half, color);
      grid.renderOrder = order;
      this.grids.push(grid);
      this.scene.add(grid);
    }
  }

  layer(order: number): OverlayLayer {
    return new OverlayLayer(this, order);
  }

  get width(): number {
    return this.element.clientWidth;
  }

  get height(): number {
    return this.element.clientHeight;
  }

  clampPitch(): void {
    this.view.pitch = Math.max(0, Math.min(maxPitch, this.view.pitch));
  }

  // Top-down at pitch 0, screen up = world -y, like a paper map.
  updateCamera(): void {
    const { center, zoom, yaw, pitch } = this.view;
    const w = Math.max(1, this.width);
    const h = Math.max(1, this.height);
    const cam = this.camera;
    cam.left = -w / 2 / zoom;
    cam.right = w / 2 / zoom;
    cam.top = h / 2 / zoom;
    cam.bottom = -h / 2 / zoom;
    const distance = 5000;
    const forward = new THREE.Vector3(Math.sin(yaw), 0, -Math.cos(yaw)); // screen-up on the ground
    const position = new THREE.Vector3(center.x, 0, center.y)
      .addScaledVector(forward, -Math.sin(pitch) * distance)
      .add(new THREE.Vector3(0, Math.cos(pitch) * distance, 0));
    cam.position.copy(position);
    cam.up.copy(
      forward
        .clone()
        .multiplyScalar(Math.cos(pitch))
        .add(new THREE.Vector3(0, Math.sin(pitch), 0)),
    );
    cam.lookAt(center.x, 0, center.y);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    for (const [i, grid] of this.grids.entries()) {
      const spacing = i === 0 ? 10 : 50;
      grid.position.set(
        Math.round(center.x / spacing) * spacing,
        0,
        Math.round(center.y / spacing) * spacing,
      );
      grid.visible = this.grid && (i === 1 || zoom > 0.8);
    }
  }

  private ray(p: Point): THREE.Ray {
    this.updateCamera();
    const ndc = new THREE.Vector2(
      (p.x / Math.max(1, this.width)) * 2 - 1,
      -(p.y / Math.max(1, this.height)) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.ray;
  }

  // Where the pointer meets the horizontal plane at `height`.
  toWorld(p: Point, height = 0): Point {
    this.ground.constant = -height;
    const hit = this.ray(p).intersectPlane(this.ground, new THREE.Vector3());
    this.ground.constant = 0;
    return hit === null ? { ...this.view.center } : { x: hit.x, y: hit.z };
  }

  // Where the pointer first meets a raised surface (`surface` gives its height, or undefined off
  // it), else the ground. Marches down the ray from the highest surface to the ground.
  pick(
    p: Point,
    surface: (q: Point) => number | undefined,
    top: number,
    ground: (q: Point) => number = () => 0,
  ): { p: Point; h: number } {
    const height = (q: Point): number => surface(q) ?? ground(q);
    const ray = this.ray(p);
    const { origin, direction } = ray;
    if (top > 0 && direction.y < -1e-6) {
      const at = (y: number): number => (origin.y - y) / -direction.y;
      const start = Math.max(0, at(top + 0.5));
      const end = at(0);
      const across = Math.hypot(direction.x, direction.z) * (end - start);
      const steps = Math.min(600, Math.max(1, Math.ceil(across / 0.5)));
      const point = (t: number): Point => ({
        x: origin.x + direction.x * t,
        y: origin.z + direction.z * t,
      });
      const below = (t: number): boolean => {
        return origin.y + direction.y * t <= height(point(t)) + 1e-3;
      };
      let before = start;
      for (let i = 1; i <= steps; i++) {
        const t = start + ((end - start) * i) / steps;
        if (below(t)) {
          let low = before;
          let high = t;
          for (let k = 0; k < 10; k++) {
            const mid = (low + high) / 2;
            if (below(mid)) high = mid;
            else low = mid;
          }
          const q = point(high);
          return { p: q, h: height(q) };
        }
        before = t;
      }
    }
    const q = this.toWorld(p, 0);
    return { p: q, h: ground(q) };
  }

  resize(): void {
    this.renderer.setSize(this.width, this.height, false);
    this.render();
  }

  render(): void {
    if (this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.updateCamera();
      this.renderer.render(this.scene, this.camera);
    });
  }
}

function gridLines(spacing: number, half: number, color: string): THREE.LineSegments {
  const positions: number[] = [];
  for (let v = -half; v <= half; v += spacing) {
    positions.push(-half, 0, v, half, 0, v, v, 0, -half, v, 0, half);
  }
  return new THREE.LineSegments(
    geo(positions),
    // Depth-tested so the road meshes, a few millimetres up, cover it.
    new THREE.LineBasicMaterial({ color, depthWrite: false }),
  );
}
