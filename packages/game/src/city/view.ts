import { MATERIALS, carReflectionLevel, createMaterials } from '@neon-transit/assets';
import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import {
  NIGHT_AVENUE_APPROACHES,
  NIGHT_AVENUE_PLAZAS,
  NIGHT_AVENUE_VIADUCT,
} from '@neon-transit/sim';
import type { City } from '@neon-transit/core';
import { heightAt, SEA_LEVEL } from '@neon-transit/core';
import type {
  CityOverlayName,
  CityScene,
  DepotGhost,
  TrackGhost,
  ElevatedLine,
  Skyline,
  OverlayState,
  PersonMarkState,
  SkyGlow,
  StopGhost,
  TransitDraft,
  TransitFrame,
  TransitSelection,
  SceneMemoryRow,
} from '@neon-transit/render-3d';
import {
  AgentLayer,
  addSkyGlow,
  CarLights,
  CityOverlay,
  createCityScene,
  createElevatedLine,
  createSkyline,
  groundTop,
  HiddenLots,
  lightVehicles,
  PersonMarks,
  rayToGround,
  sameLand,
  sceneMemory,
  SunShadow,
  daylightAtHour,
  hourOfDaylight,
  sunAt,
  sunColor,
  sunIntensity,
  sunStrength,
  tintBuildings,
  TransitLayer,
} from '@neon-transit/render-3d';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  GPUTimer,
  InstancedMesh,
  Mesh,
  PCFShadowMap,
  PerspectiveCamera,
  Raycaster,
  RenderPipeline,
  Scene,
  Vector2,
  Vector3,
  WebGPURenderer,
} from 'three/webgpu';
import type { BufferGeometry, Node, Object3D } from 'three/webgpu';
import { pass } from 'three/tsl';
import type { Antialias } from './antialias.ts';
import { antialiased, parseAntialias, sceneSamples } from './antialias.ts';
import { CityControls } from './controls.ts';
import { bounceShare, dayExposure, dayGrade, smooth } from './day-grade.ts';
import { NumberLabels } from './numbers.ts';

export type CityPoint = readonly [number, number, number];

export interface CityViewOptions {
  /** Sky glow strength: 0 is a black sky, 1 the tuned look. */
  readonly glow?: number;
  /** Left drag turns the camera too. Off in the game, where left click is the tools'. */
  readonly leftRotates?: boolean;
  /** Headlights and taillights light the road, walls and cars. On by default; read once, at setCity. */
  readonly carLights?: boolean;
  /** Daylight instead of night, for looking at the roads. On unless the address says ?night=1. */
  readonly day?: boolean;
  /** See-through buildings, so the roads behind them show. Off unless the address says ?solid=0. */
  readonly seeThrough?: boolean;
}

/** The sun's colour, strength and place come from the clock's hour (render-3d's sun.ts). */
/** The moon: a cool rim on roof edges. */
const MOON_COLOR = new Color(0x8090ff);
const MOON_INTENSITY = 0.6;
const MOON_FROM = new Vector3(-1, 2, -1.5);
/** Street light bouncing back up off everything, by night. */
const BOUNCE_COLOR = new Color(0xff9a3c);
const BOUNCE_INTENSITY = 0.35;
const BOUNCE_FROM = new Vector3(0.4, -0.6, 1);

/**
 * Daylight to light level: day is about this many times brighter than night, and through dusk the
 * light falls by the same factor in each step, as it does outside. So the sky, haze, fill and
 * the street's day colours (all driven by the light level) darken steadily instead of holding
 * bright till the very end.
 */
const DAY_OVER_NIGHT = 12;
/** Daylight where the sunset's warm band in the sky is strongest, and how far either side it lasts. */
const TWILIGHT_AT = 0.52;
const TWILIGHT_SPAN = 0.22;

/** How much day the city shows once the sun is fully up, whatever the eased level of the clock's ramp. */
const SUNLIT = 0.97;

function lightLevel(daylight: number): number {
  return (DAY_OVER_NIGHT ** daylight - 1) / (DAY_OVER_NIGHT - 1);
}

/**
 * The city in 3D, by night or by day: renderer, sky, lights, bloom, the city builder
 * camera, and once a city is set, its scene and a layer of moving agents.
 * The city page and the game page both draw through one of these, so they
 * look the same.
 */
export class CityView {
  readonly renderer: WebGPURenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(45, 1, 0.5, 12_000);
  readonly pipeline: RenderPipeline;
  /** The scene drawn into the post-processing chain, to compile its pipelines ahead. */
  private readonly scenePass: ReturnType<typeof pass>;
  readonly controls: CityControls;
  readonly glow: SkyGlow;
  readonly carLights = new CarLights();
  private readonly numbers: NumberLabels;
  private current:
    | {
        city: City;
        built: CityScene;
        agents: AgentLayer;
        overlay: CityOverlay;
        transit: TransitLayer;
        cleared: readonly HiddenLots[];
        marks: PersonMarks;
        top: number;
        /** The two material sets it was built with, disposed when it is replaced. */
        sets: readonly Record<MaterialName, AssetMaterial>[];
      }
    | undefined;
  /** The elevated line staged over nightAvenue (?map=nightAvenue; ?elevated=0 leaves it out). */
  private elevated: ElevatedLine | undefined;
  /** The far ring of rooftops on the horizon (?skyline=1 puts it back: the landscape's hills replace it). */
  private skyline: Skyline | undefined;
  /** Seconds on the elevated line's clock to hold it at, or undefined to run with the page's clock. */
  private trainTime: number | undefined;
  private overlayName: CityOverlayName = 'none';
  private draft: TransitDraft | undefined;
  private selection: TransitSelection = {};
  private markState: PersonMarkState = {};
  private readonly raycaster = new Raycaster();
  private readonly pointer = new Vector2();
  /**
   * The sun by day, the moon by night: one light, so the scene's set of lights never changes and
   * no shader rebuilds when the time of day does. See setDaylight.
   */
  private readonly key = new DirectionalLight();
  /** The key light's shadow map, fitted to the view each frame by day (see sun-shadow.ts). */
  private readonly sunShadow: SunShadow;
  /** The clock's hour the sun stands at (0 to 24), or undefined to go by the daylight alone. */
  private sunHour: number | undefined;
  /** The sun's strength, 0 to 1: how far it is the key light rather than the moon. */
  private sunShines = 0;
  /** How far the exposure lift has eased off towards noon, 0 to 1. */
  private noonEase = 0;
  /** ?exposure=N, the tone mapping's base (1 unless given); a shining sun lifts it by SUN_EXPOSURE. */
  private readonly exposure: number = 1;
  /** A low warm wash standing in for street light bouncing off everything; out by day. */
  private readonly bounce = new DirectionalLight(BOUNCE_COLOR, 0);
  /** 0 night to 1 day. */
  private daylight: number;
  /** The moonlight's share of its tuned strength (?moon=). */
  private readonly moon: number;
  private seeThroughOn: boolean;
  private detailTintOn: boolean;
  /**
   * The Asset Bureau's finishes on near cars (?carfinish= levels, 3 by default) and on metal and
   * glass of buildings at full detail; on unless ?showroom=0.
   */
  private showroomOn: boolean;
  /** Car levels the showroom finish covers when on: ?carfinish=, 3 by default. */
  private finishLevels = 3;
  private bloomOn: boolean;
  private antialiasMode: Antialias;
  /** The pipeline's output per bloom and antialias, built once each. */
  private readonly outputs = new Map<string, { node: Node<'vec4'>; transformed: boolean }>();
  private fogOn: boolean;
  /** Road wetness 0 to 1, or undefined for wet by night and dry by day. */
  private wetness: number | undefined;
  private reflectionsOn: boolean;
  private movingHighlightsOn: boolean;
  /** The depots' lights last baked into the light map. */
  private depotLightsVersion = 0;
  /** Signs light the pavement: read once, at setCity. */
  private readonly signSpill: boolean;
  /** Canvas pixels per device pixel, up to 1: below 1 renders smaller and scales up. */
  private scale: number;
  /** The scene's fog, kept while it's turned off. */
  private readonly fogNode: Scene['fogNode'];
  private readonly sceneColor: Node<'vec4'>;
  private readonly bloomed: Node<'vec4'>;
  private width = 1;
  private height = 1;
  /** Times each frame on the GPU (the debug panel turns it on while shown). */
  timeGpu = false;
  private gpuTimers: { light: GPUTimer; scene: GPUTimer } | undefined;
  private gpuSum = 0;
  private gpuFrames = 0;
  private lastDrawn: FrameDrawn = {
    drawCalls: 0,
    triangles: 0,
    lightDrawCalls: 0,
    lightTriangles: 0,
  };

  constructor(canvas: HTMLCanvasElement, options: CityViewOptions = {}) {
    // MSAA lives in the scene pass (see `pipeline`). The renderer itself only draws the
    // pipeline's full-screen quad, where antialias would add a second multisampled colour and
    // depth buffer the size of the screen (about 80 MB at 1600 by 1000) for nothing.
    const renderer = new WebGPURenderer({ canvas, antialias: false });
    this.numbers = new NumberLabels(canvas);
    for (const kind of ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const) {
      window.addEventListener(
        kind,
        () => {
          this.pokeMarks();
        },
        { passive: true },
      );
    }
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
    const exposure = Number(new URLSearchParams(window.location.search).get('exposure') ?? '1');
    this.exposure = exposure > 0 ? exposure : 1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    this.renderer = renderer;

    this.glow = addSkyGlow(this.scene, options.glow ?? 1);
    // Night: sky glow fills from above, a cool moon rim picks out roof edges, and the bounce
    // lights the undersides. Day: the same fill is the sky's light and the key light the sun.
    // All three stay visible always: hiding one would rebuild every shader in the city.
    this.bounce.position.copy(BOUNCE_FROM);
    this.scene.add(this.glow.fill, this.key, this.key.target, this.bounce);
    this.sunShadow = new SunShadow(this.key);
    // The page's address can change either: ?night=1, ?solid=0 (see-through); ?lod=1 colours cars by detail level.
    const params = new URLSearchParams(window.location.search);
    this.detailTintOn = params.get('lod') === '1';
    this.showroomOn = params.get('showroom') !== '0';
    this.daylight = (options.day ?? params.get('night') !== '1') ? 1 : 0;
    // Debug: ?daylight=0..1 starts at dusk or dawn; ?moon=0..1 scales the moonlight.
    const daylight = Number(params.get('daylight') ?? 'NaN');
    if (Number.isFinite(daylight)) {
      this.daylight = daylight;
    }
    // Asked for a time of day: hold it rather than follow the cycle.
    if (params.has('night') || Number.isFinite(daylight)) {
      this.autoDaylight = false;
    }
    // Debug: ?hour=8.5 puts the sun where the clock has it at 08:30 (and the daylight with it).
    const hour = Number(params.get('hour') ?? 'NaN');
    if (Number.isFinite(hour)) {
      this.sunHour = hour;
      this.daylight = daylightAtHour(hour);
      this.autoDaylight = false;
    }
    const moon = Number(params.get('moon') ?? 'NaN');
    this.moon = Number.isFinite(moon) ? moon : 1;
    this.seeThroughOn = options.seeThrough ?? params.get('solid') === '0';
    // Debug: ?bloom=0, ?fog=0, ?scale=0.75 (render smaller and scale up).
    this.bloomOn = params.get('bloom') !== '0';
    // Debug: ?aa=msaa|smaa|fxaa|off (see antialias.ts).
    this.antialiasMode = parseAntialias(params.get('aa'));
    this.fogOn = params.get('fog') !== '0';
    this.scale = clampScale(Number(params.get('scale') ?? '1'));
    // Wet roads: ?wet=0..1, ?reflect=0, ?movinglights=0; ?signs=off|spill|reflect for the sign light.
    const wet = params.get('wet');
    this.wetness = wet === null || !Number.isFinite(Number(wet)) ? undefined : Number(wet);
    const signs = params.get('signs');
    this.signSpill = signs !== 'off';
    this.reflectionsOn = params.get('reflect') !== '0' && signs !== 'off' && signs !== 'spill';
    this.movingHighlightsOn = params.get('movinglights') !== '0';
    renderer.setPixelRatio(this.pixelRatio());
    this.fogNode = this.scene.fogNode;
    this.setDaylight(this.daylight);

    this.pipeline = new RenderPipeline(renderer);
    const scenePass = pass(this.scene, this.camera, {
      samples: sceneSamples(this.antialiasMode),
    });
    this.scenePass = scenePass;
    const sceneColor = scenePass.getTextureNode();
    this.sceneColor = sceneColor;
    // TSL's typings build nodes as intersections, which this rule can't follow.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
    this.bloomed = sceneColor.add(bloom(sceneColor, 0.7, 0.45, 0.85));
    this.setBloom(this.bloomOn);
    this.setFog(this.fogOn);

    this.controls = new CityControls(this.camera, canvas, {
      leftRotates: options.leftRotates ?? true,
    });
    this.carLights.enabled = options.carLights ?? true;
  }

  async init(): Promise<void> {
    await this.renderer.init();
  }

  get backend(): string {
    // The types don't list the flag on the base Backend class.
    return 'isWebGPUBackend' in this.renderer.backend ? 'webgpu' : 'webgl';
  }

  get city(): City | undefined {
    return this.current?.city;
  }

  get built(): CityScene | undefined {
    return this.current?.built;
  }

  get agents(): AgentLayer | undefined {
    return this.current?.agents;
  }

  /**
   * Builds the city's scene, replacing any earlier one and disposing it. The camera and controls
   * are left as they are, so a city edited in place (a depot's road) shows from where it was.
   */
  async setCity(city: City): Promise<CityScene> {
    // The old city stays on screen while the new one builds (a depot's edit swaps cities mid-game).
    const old = { current: this.current, elevated: this.elevated, skyline: this.skyline };
    this.elevated = undefined;
    this.skyline = undefined;
    const materials = createMaterials();
    // The Asset Bureau's chrome and mirrored glass, for buildings at full detail.
    const showroom = createMaterials({ automotive: true });
    // Off means not built at all, so it costs exactly what it did before car lights.
    const carLights = this.carLights.enabled ? this.carLights : undefined;
    const built = await createCityScene(city, materials, carLights?.light, {
      signSpill: this.signSpill,
      showroom,
      // ?detail=coarse: the coarsest level only (yarn shot play's default), so scripted shots load fast.
      coarsestOnly: new URLSearchParams(window.location.search).get('detail') === 'coarse',
      ...(carLights === undefined ? {} : { highlights: carLights.highlights }),
    });
    // The overlays tint buildings, so moving things and stops get their own set.
    const moving = createMaterials();
    if (carLights !== undefined) {
      lightVehicles(moving, carLights.light);
    }
    // The asset viewer's car finish on the nearest levels: ultra, high and standard by default,
    // ?carfinish=2 ultra and high, 1 ultra only, 0 none (cityPage.setCarFinish switches it live).
    const finish = Number(new URLSearchParams(window.location.search).get('carfinish') ?? '3');
    this.finishLevels = Number.isFinite(finish) ? finish : 3;
    const agents = new AgentLayer(city, moving, undefined, carLights, {
      materials: createMaterials({ automotive: true, instanced: true }),
      levels: this.showroomOn ? this.finishLevels : 0,
    });
    const overlay = new CityOverlay(city);
    tintBuildings(materials, overlay.nodes);
    tintBuildings(showroom, overlay.nodes);
    built.paintDetail(materials);
    // Depots stand where a building was.
    const cleared = [new HiddenLots(materials), new HiddenLots(showroom)];
    const marks = new PersonMarks(city);
    overlay.set(this.overlayName);
    const transit = new TransitLayer(city, moving, carLights);
    // Depots stand among the buildings and are lit as they are.
    built.lightMaterials(transit.depotMaterials);
    transit.setDraft(this.draft);
    transit.setSelection(this.selection);
    built.root.add(agents.root, overlay.ribbons, transit.root, marks.root);
    const params = new URLSearchParams(window.location.search);
    if (params.get('map') === 'nightAvenue' && params.get('elevated') !== '0') {
      this.elevated = createElevatedLine(city, {
        path: NIGHT_AVENUE_VIADUCT,
        deckHeight: 8,
        station: { near: [520, 450], length: 70 },
        plazas: NIGHT_AVENUE_PLAZAS,
        approaches: NIGHT_AVENUE_APPROACHES,
      });
      built.root.add(this.elevated.root);
    }
    if (params.get('skyline') === '1') {
      this.skyline = createSkyline(city.size);
      built.root.add(this.skyline.root);
    }
    old.current?.agents.dispose();
    old.current?.overlay.dispose();
    old.current?.transit.dispose();
    old.current?.marks.dispose();
    old.current?.built.dispose();
    for (const set of old.current?.sets ?? []) {
      for (const name of MATERIALS) {
        set[name].material.dispose();
      }
    }
    old.elevated?.dispose();
    old.skyline?.dispose();
    this.scene.add(built.root);
    this.controls.floor = (x, z) => ground(city, x, -z);
    this.controls.setCity(city.size);
    this.depotLightsVersion = 0;
    this.current = {
      city,
      built,
      agents,
      overlay,
      transit,
      cleared,
      marks,
      top: groundTop(city),
      sets: [materials, moving, showroom],
    };
    this.numbers.setCity(city);
    this.setDaylight(this.daylight);
    this.setSeeThrough(this.seeThroughOn);
    this.setDetailTint(this.detailTintOn);
    this.setShowroom(this.showroomOn);
    built.setWetness(this.wetness);
    built.setReflections(this.reflectionsOn);
    built.setMovingHighlights(this.movingHighlightsOn);
    return built;
  }

  /**
   * Shows `city`, an edit of the one shown (a depot's road; see sameLand), without building
   * the scene again: it rebuilds only what the edit reaches and keeps every material, so no
   * shader compiles. What moves on the streets goes onto the new ones at once, so traffic and
   * the depot show while the parts build; the promise is the scene caught up. Undefined, having
   * done nothing, when it isn't such an edit: call setCity.
   */
  editCity(city: City): Promise<void> | undefined {
    const current = this.current;
    if (current === undefined || !sameLand(current.city, city)) {
      return undefined;
    }
    current.city = city;
    current.agents.setCity(city);
    current.overlay.setCity(city);
    current.transit.setCity(city);
    current.marks.setCity(city);
    this.numbers.setCity(city);
    return current.built.editCity(city).then(() => {
      // The scene baked its light map again: the depots' lights go back on at the next output.
      this.depotLightsVersion = -1;
    });
  }

  /** More day than night. */
  get day(): boolean {
    return this.daylight >= 0.5;
  }

  /** Daylight, or the night with its lamps, car lights and glow. */
  setDay(on: boolean): void {
    this.setDaylight(on ? 1 : 0);
  }

  /** 0 night to 1 day. */
  get daylightAmount(): number {
    return this.daylight;
  }

  /**
   * Whether the day-night cycle sets the daylight (followClock). Off, the daylight holds where
   * it was left, or where setDaylight puts it: the debug panel's slider.
   */
  autoDaylight = true;

  /** The day-night cycle's daylight, 0 night to 1 day: shown unless autoDaylight is off. */
  followClock(amount: number, hour?: number): void {
    if (this.autoDaylight) {
      this.sunHour = hour;
      this.setDaylight(amount);
    }
  }

  /**
   * Puts the clock at `hour` (0 to 24): the daylight as the game's day has it then, and the sun
   * where it stands, low and warm from the east at 08:30, high at noon, low from the west at 16:00.
   */
  setHour(hour: number): void {
    this.sunHour = hour;
    this.setDaylight(daylightAtHour(hour));
  }

  /**
   * 0 the night with its lamps, car lights and glow, 1 daylight; in between, dusk or dawn. Only
   * uniforms and light colours change, so it costs no shader rebuild, however often it's set.
   */
  setDaylight(amount: number): void {
    const t = Math.min(1, Math.max(0, amount));
    this.daylight = t;
    // The key light is the sun over the brighter half and the moon over the darker one, out at
    // the middle where it swaps. The sun stands where the clock has it (low and warm in the
    // morning and afternoon, high and neutral at noon); with only the daylight known, at noon, or
    // for a lower daylight in the evening, where dusk is.
    const strength = sunStrength(t);
    this.sunShines = strength;
    let lowSun = 0;
    if (t >= 0.5) {
      // An hour that doesn't fit this daylight (a slider moved on) is no longer the clock's.
      const hour =
        this.sunHour !== undefined && Math.abs(daylightAtHour(this.sunHour) - t) < 0.02
          ? this.sunHour
          : hourOfDaylight(t);
      const sun = sunAt(hour);
      sunColor(sun.elevation, this.key.color);
      this.key.intensity = sunIntensity(sun.elevation, strength);
      this.sunShadow.aim(sun.toSun);
      ({ noonEase: this.noonEase, lowSun } = dayGrade(sun.elevation));
    } else {
      this.noonEase = 0;
      this.sunShadow.off();
      this.key.target.position.set(0, 0, 0);
      const up = smooth((0.5 - t) * 2);
      this.key.color.copy(MOON_COLOR);
      this.key.intensity = MOON_INTENSITY * this.moon * up;
      this.key.position.copy(MOON_FROM);
    }
    this.glow.setLowSun(lowSun * strength);
    this.bounce.intensity = BOUNCE_INTENSITY * bounceShare(t, strength);
    // The city's light follows the sun once it is up: a morning or an afternoon with the sun
    // shining is day, with the lamps and windows fading out, not dusk. Below that it is the eased
    // level the night's and twilight's looks are tuned to.
    const light = Math.max(lightLevel(t), SUNLIT * strength);
    carReflectionLevel.value = 0.3 + 0.7 * light;
    this.glow.setDaylight(light);
    // The warm horizon belongs to a sun that has set: while it shines the far haze stays cool.
    this.glow.setTwilight(
      smooth(Math.max(0, 1 - Math.abs(t - TWILIGHT_AT) / TWILIGHT_SPAN)) * (1 - strength),
    );
    this.current?.built.setDaylight(light);
    this.elevated?.setDaylight(light);
    this.skyline?.setDay(this.day);
    if (this.current !== undefined) {
      this.current.agents.day = this.day;
    }
  }

  get seeThrough(): boolean {
    return this.seeThroughOn;
  }

  /** See-through buildings, to look at the roads behind them. */
  setSeeThrough(on: boolean): void {
    this.seeThroughOn = on;
    this.current?.built.setSeeThrough(on);
  }

  /** What the buildings and streets show: their own look, or a data overlay. */
  setOverlay(overlay: CityOverlayName): void {
    this.overlayName = overlay;
    this.current?.overlay.set(overlay);
  }

  /** Sim output for the overlays and the bus network. */
  setSim(state: OverlayState & TransitFrame): void {
    this.current?.overlay.setSim(state);
    const transit = this.current?.transit;
    transit?.set(state, performance.now());
    if (transit !== undefined && transit.depotLightsVersion !== this.depotLightsVersion) {
      this.depotLightsVersion = transit.depotLightsVersion;
      this.current?.built.setAddedLights(transit.depotLights);
    }
    this.current?.built.setBuildOuts(
      state.transit.stops.flatMap((stop) =>
        stop.buildOut === null || stop.buildOut === undefined
          ? []
          : [{ edge: stop.edge, side: stop.side, ...stop.buildOut }],
      ),
    );
    const cleared = (state.transit.depots ?? []).flatMap((d) => d.lots);
    for (const lots of this.current?.cleared ?? []) {
      lots.set(cleared);
    }
    this.current?.built.setClearedLots(cleared);
  }

  /** The line being drawn with the line tool, if any. */
  setDraft(draft: TransitDraft | undefined): void {
    this.draft = draft;
    this.current?.transit.setDraft(draft);
  }

  /** The stop the Stop tool would place under the cursor, if any. */
  setGhost(ghost: StopGhost | undefined): void {
    this.current?.transit.setGhost(ghost);
  }

  /** The lot the Depot tool would take under the cursor, if any. */
  setDepotGhost(ghost: DepotGhost | undefined): void {
    this.current?.transit.setDepotGhost(ghost);
  }

  /** The Track tool's ghost: the picked lane and what a click would lay or link, if any. */
  setTrackGhost(ghost: TrackGhost | undefined): void {
    this.current?.transit.setTrackGhost(ghost);
  }

  /** The lots a depot could go on, lit faintly while the Depot tool is out; undefined hides them. */
  setDepotOpen(lots: readonly number[] | undefined): void {
    this.current?.transit.setDepotOpen(lots);
  }

  /** The front person panel's marks: a marker on them (or their car, ride or building), where they're going and a place picked. */
  setPersonMarks(state: PersonMarkState): void {
    if (this.current !== undefined) {
      this.markState = state;
    }
  }

  /** The selection marker: what's selected (a person, their car or ride, a bus, a stop, a depot) gets the teal one. */
  private showMarks(now: number): void {
    const current = this.current;
    if (current === undefined) {
      return;
    }
    const state = this.markState;
    const { bus, stop, depot } = this.selection;
    const subject =
      state.vehicle !== undefined
        ? current.transit.footprintOf(state.vehicle, now)
        : state.citizen !== undefined && state.here === undefined
          ? current.agents.footprintOf(state.citizen, now)
          : state.citizen === undefined && bus !== undefined
            ? current.transit.footprintOf(bus, now)
            : state.citizen === undefined && stop !== undefined && state.here === undefined
              ? current.transit.stopFootprint(stop)
              : state.citizen === undefined && depot !== undefined && state.here === undefined
                ? current.transit.depotFootprint(depot)
                : undefined;
    current.marks.set({ ...state, subject }, this.eye());
  }

  /** The player did something: the marker comes back. */
  pokeMarks(): void {
    this.current?.marks.poke();
  }

  setSelection(selection: TransitSelection): void {
    this.selection = selection;
    this.current?.transit.setSelection(selection);
  }

  get bloom(): boolean {
    return this.bloomOn;
  }

  /** The glow round bright lights; off skips its passes outright. */
  setBloom(on: boolean): void {
    this.bloomOn = on;
    this.updateOutput();
  }

  get antialias(): Antialias {
    return this.antialiasMode;
  }

  /** How edges are smoothed (see antialias.ts): a debug switch, for comparing cost and look. */
  setAntialias(mode: Antialias): void {
    this.antialiasMode = mode;
    this.scenePass.options.samples = sceneSamples(mode);
    this.updateOutput();
  }

  private updateOutput(): void {
    const key = `${String(this.bloomOn)} ${this.antialiasMode}`;
    let output = this.outputs.get(key);
    if (output === undefined) {
      output = antialiased(this.bloomOn ? this.bloomed : this.sceneColor, this.antialiasMode);
      this.outputs.set(key, output);
    }
    this.pipeline.outputNode = output.node;
    this.pipeline.outputColorTransform = output.transformed;
    this.pipeline.needsUpdate = true;
  }

  get fog(): boolean {
    return this.fogOn;
  }

  /** The haze that fades the far city into the sky. Switching rebuilds every material once. */
  setFog(on: boolean): void {
    this.fogOn = on;
    this.scene.fogNode = on ? this.fogNode : null;
  }

  get renderScale(): number {
    return this.scale;
  }

  /** Renders at this fraction of the screen's resolution (0.25 to 1) and scales up. */
  setRenderScale(scale: number): void {
    this.scale = clampScale(scale);
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setSize(this.width, this.height, false);
  }

  /** Pixels the scene is drawn at, width × height. */
  get drawingSize(): { width: number; height: number } {
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    return { width: size.x, height: size.y };
  }

  private pixelRatio(): number {
    return Math.min(2, window.devicePixelRatio) * this.scale;
  }

  /** What the scene's parts hold in arrays, for measuring memory (see sceneMemory). */
  sceneMemory(): SceneMemoryRow[] {
    return sceneMemory(this.scene);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  /** Points the camera from `eye` at `target`, city space. */
  look(eye: CityPoint, target: CityPoint): void {
    this.controls.setPose(toThree(eye), toThree(target));
  }

  /**
   * Slides the camera to look at (x, y) at height z, keeping its angle; `ease` per
   * 1/60 s, 1 jumps. With `close` it closes in to that distance (metres)
   * and pitch too, and returns how far off the distance still is.
   */
  moveTo(
    x: number,
    y: number,
    z: number,
    dt: number,
    ease = 1,
    close?: { distance: number; pitch: number },
  ): number {
    return this.controls.moveTo(x, z, -y, dt, ease, close);
  }

  /** Where a bus is drawn now, city space; undefined off the road. */
  busAt(id: number): CityPoint | undefined {
    return this.current?.transit.busAt(id, performance.now());
  }

  /** Where a person or their car is drawn now, city space, by citizen id; undefined when not out. */
  agentAt(id: number): CityPoint | undefined {
    return this.current?.agents.positionOf(id, performance.now());
  }

  /** Where the camera is, city space. */
  eye(): CityPoint {
    const p = this.camera.position;
    return [p.x, -p.z, p.y];
  }

  /**
   * The ground or water under a point of the canvas (CSS pixels from its
   * top left), city space; undefined over the sky. Buildings don't stop the
   * ray: tools pick streets and ground, and a stop behind a tower is still
   * where the cursor points on the map.
   */
  pick(px: number, py: number): CityPoint | undefined {
    if (this.current === undefined) {
      return undefined;
    }
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    this.pointer.set((px / rect.width) * 2 - 1, -(py / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const { origin, direction } = this.raycaster.ray;
    return rayToGround(
      this.current.city,
      [origin.x, -origin.z, origin.y],
      [direction.x, -direction.z, direction.y],
      this.current.top,
    );
  }

  /**
   * The lot whose building is first under a point of the canvas (CSS
   * pixels), or undefined when the ray meets the ground, a road or nothing
   * first. Walks every triangle the ray's near, so it's for clicks, not hovers.
   */
  pickLot(px: number, py: number): number | undefined {
    if (this.current === undefined) {
      return undefined;
    }
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set((px / rect.width) * 2 - 1, -(py / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    // The city's own meshes carry a lot per vertex (0 for ground and roads); only those shown now.
    const meshes: Object3D[] = [];
    this.current.built.root.traverseVisible((object) => {
      if (object instanceof Mesh && !(object instanceof InstancedMesh)) {
        const { attributes } = object.geometry as BufferGeometry;
        if ('lot' in attributes) {
          meshes.push(object);
        }
      }
    });
    const hit = this.raycaster.intersectObjects(meshes, false)[0];
    const face = hit?.face;
    if (hit === undefined || face === undefined || face === null) {
      return undefined;
    }
    const { geometry } = hit.object as { geometry?: BufferGeometry };
    const lot = geometry?.getAttribute('lot').getX(face.a) ?? 0;
    return lot >= 1 ? Math.round(lot) - 1 : undefined;
  }

  /** Where a city point (z up) is on the canvas, CSS pixels. */
  toScreen(x: number, y: number, z: number): { x: number; y: number } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const p = new Vector3(x, z, -y).project(this.camera);
    return { x: ((p.x + 1) / 2) * rect.width, y: ((1 - p.y) / 2) * rect.height };
  }

  /** Moves the camera by held keys and the agents to `now`, then draws. */
  frame(now: number, dt: number): void {
    this.controls.update(dt);
    this.current?.agents.update(now, this.eye());
    this.current?.transit.update(now, this.eye());
    this.showMarks(now);
    this.render();
    this.numbers.update(this.camera, this.width, this.height);
  }

  get junctionNumbers(): boolean {
    return this.numbers.shown;
  }

  /** Debug: junction and street numbers over the view, to say which is which in a screenshot. */
  setJunctionNumbers(on: boolean): void {
    this.numbers.shown = on;
  }

  get showroom(): boolean {
    return this.showroomOn;
  }

  /** The car finishes on near cars, and their chrome and mirrored glass on buildings at full detail. */
  setShowroom(on: boolean): void {
    this.showroomOn = on;
    if (this.current !== undefined) {
      this.current.agents.carFinish = on ? this.finishLevels : 0;
      this.current.built.showroomBuildings = on;
    }
  }

  get detailTint(): boolean {
    return this.detailTintOn;
  }

  /** Road wetness, 0 dry to 1 soaked; undefined for wet by night and dry by day. */
  setWetness(wetness: number | undefined): void {
    this.wetness = wetness;
    this.current?.built.setWetness(wetness);
  }

  get reflections(): boolean {
    return this.reflectionsOn;
  }

  /** Reflections of signs, lamps and cars on wet roads. */
  setReflections(on: boolean): void {
    this.reflectionsOn = on;
    this.current?.built.setReflections(on);
  }

  get movingHighlights(): boolean {
    return this.movingHighlightsOn;
  }

  /** Just the cars' reflected lights. */
  setMovingHighlights(on: boolean): void {
    this.movingHighlightsOn = on;
    this.current?.built.setMovingHighlights(on);
  }

  /** Debug: paint each car, terrain chunk and road block its detail level's colour, to see where levels switch. */
  setDetailTint(on: boolean): void {
    this.detailTintOn = on;
    if (this.current !== undefined) {
      this.current.agents.detailTint = on;
      this.current.built.setDetailTint(on);
    }
  }

  /** What the last render() drew, for the debug panel. */
  get drawn(): FrameDrawn {
    return this.lastDrawn;
  }

  /**
   * Triangles in what's shown now: every visible mesh, instances counted,
   * before the camera culls anything; only meshes whose name starts with
   * `prefix` if given. Walks the scene, so not every frame.
   */
  sceneTriangles(prefix = ''): number {
    let triangles = 0;
    this.scene.traverseVisible((object) => {
      if (!(object instanceof Mesh) || !object.name.startsWith(prefix)) {
        return;
      }
      const geometry = object.geometry as BufferGeometry;
      const all = geometry.index?.count ?? geometry.getAttribute('position').count;
      // A mesh may draw a range of shared buffers (a road block's share of its far block).
      const vertices = Math.min(all, geometry.drawRange.count);
      const instances = object instanceof InstancedMesh ? object.count : 1;
      triangles += (vertices / 3) * instances;
    });
    return Math.round(triangles);
  }

  /** Picks the terrain's and roads' levels of detail for where the camera is; render() does it first. */
  updateDetail(): void {
    this.current?.built.update(this.eye());
  }

  /** The staged elevated line, if this map has one. */
  get elevatedLine(): ElevatedLine | undefined {
    return this.elevated;
  }

  /**
   * Holds the elevated line's train at `seconds` on its clock (its stillTime
   * puts one half in the station), or lets it run with the page's clock.
   */
  setTrainTime(seconds: number | undefined): void {
    this.trainTime = seconds;
  }

  /** Draws a frame: the car light map, then the scene. */
  /**
   * For the loading screen: compiles the scene's GPU pipelines as it draws them (in the
   * post-processing pass, so they match), and those of every finer level of a few units in the
   * middle of the city, built meanwhile on the workers. Without it each new material or level
   * stalls a frame (60-75 ms, several in a row) the first time the camera comes down. The finer
   * levels stay as cached levels. They are visible only while their pipelines compile, before
   * any frame of the city is drawn.
   */
  async warmDetail(): Promise<void> {
    const built = this.current?.built;
    if (built === undefined) {
      return;
    }
    const preparing = built.prepareDetail();
    await this.scenePass.compileAsync(this.renderer);
    const objects = await preparing;
    // ?detail=coarse: no finer levels, nothing more to compile.
    if (objects.length === 0) {
      return;
    }
    const restore: (() => void)[] = [];
    for (const object of objects) {
      object.traverse((child) => {
        const { visible, frustumCulled } = child;
        child.visible = true;
        child.frustumCulled = false;
        restore.push(() => {
          child.visible = visible;
          child.frustumCulled = frustumCulled;
        });
      });
    }
    await this.scenePass.compileAsync(this.renderer);
    for (const undo of restore) {
      undo();
    }
  }

  render(): void {
    this.updateDetail();
    this.elevated?.update(this.trainTime ?? performance.now() / 1000);
    this.fitSunShadow();
    // A little brighter under a shining sun, so the day is crisp; the night's stays as tuned.
    this.renderer.toneMappingExposure = dayExposure(this.exposure, this.sunShines, this.noonEase);
    const { info } = this.renderer;
    info.autoReset = false;
    info.reset();
    // Timed apart, as cityPage.measure does: one timer over both would count the gap between.
    const timers = this.timeGpu ? (this.gpuTimers ??= this.makeGpuTimers()) : undefined;
    timers?.light.begin();
    this.renderCarLights();
    const light = timers?.light.end();
    const lightTriangles = info.render.triangles;
    const lightCalls = info.render.drawCalls;
    timers?.scene.begin();
    this.pipeline.render();
    const scene = timers?.scene.end();
    if (light !== undefined && scene !== undefined) {
      void Promise.all([light, scene]).then(([l, s]) => {
        if (s !== null && s.delta > 0) {
          this.gpuSum += s.delta + (l?.delta ?? 0);
          this.gpuFrames++;
        }
      });
    }
    this.lastDrawn = {
      drawCalls: info.render.drawCalls - lightCalls,
      triangles: info.render.triangles - lightTriangles,
      lightDrawCalls: lightCalls,
      lightTriangles,
    };
  }

  /** By day, fits the sun's shadow map to what the camera sees now (see SunShadow). */
  private fitSunShadow(): void {
    const city = this.current?.city;
    if (city === undefined || this.sunShines <= 0) {
      return;
    }
    // Ground under where the camera looks: the view's ground plane.
    const eye = this.camera.position;
    const look = this.camera.getWorldDirection(new Vector3());
    const reach = look.y < -0.05 ? Math.min(400, eye.y / -look.y) : 0;
    const x = eye.x + look.x * reach;
    const z = eye.z + look.z * reach;
    this.sunShadow.update(this.camera, ground(city, x, -z), this.sunShines);
  }

  private makeGpuTimers(): { light: GPUTimer; scene: GPUTimer } {
    return { light: new GPUTimer(this.renderer), scene: new GPUTimer(this.renderer) };
  }

  /** Mean GPU milliseconds a frame since the last call; undefined when none came back yet. */
  takeGpuMs(): number | undefined {
    const ms = this.gpuFrames === 0 ? undefined : this.gpuSum / this.gpuFrames;
    this.gpuSum = 0;
    this.gpuFrames = 0;
    return ms;
  }

  /** Redraws the car light map round the camera; render() does it first. */
  renderCarLights(): void {
    const city = this.current?.city;
    if (city !== undefined) {
      this.carLights.update(this.renderer, this.camera, (x, y) => ground(city, x, y));
    }
  }
}

/** Draw calls and triangles one frame sent to the GPU, after culling. */
export interface FrameDrawn {
  /** The scene and its post-processing. */
  readonly drawCalls: number;
  readonly triangles: number;
  /** The car light map, drawn first. */
  readonly lightDrawCalls: number;
  readonly lightTriangles: number;
}

function clampScale(scale: number): number {
  return Number.isFinite(scale) ? Math.min(1, Math.max(0.25, scale)) : 1;
}

/** City space to three space: x stays, z becomes up, north becomes -z. */
export function toThree([x, y, z]: CityPoint): Vector3 {
  return new Vector3(x, z, -y);
}

export function ground(city: City, x: number, y: number): number {
  return Math.max(heightAt(city, x, y), SEA_LEVEL);
}
