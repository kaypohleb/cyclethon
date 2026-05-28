import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MercatorCoordinate } from "maplibre-gl";
import type { CustomLayerInterface, Map as MaplibreMap } from "maplibre-gl";
import { disposeObject3D, disposeScene } from "./threeDispose";

/**
 * Apparent real-world size of the model in metres.
 * At zoom 11 (~76 m/px) this renders as ~4 px; at zoom 14 (~9 m/px) ~36 px.
 * Increase to make it larger at any given zoom.
 */
// Scale model by zoom, clamped to a sensible range (in metres).
const MODEL_MAX_SIZE_M = 25;
const MODEL_MIN_SIZE_M = 6;
const ZOOM_AT_MAX_SIZE = 10; // zoomed out
const ZOOM_AT_MIN_SIZE = 17; // zoomed in

function clamp01(x: number) {
  return Math.max(0, Math.min(1, x));
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function tintObject3D(root: THREE.Object3D, colorHex: number) {
  const color = new THREE.Color(colorHex);
  root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat) continue;
      // Most GLBs use MeshStandardMaterial / MeshPhysicalMaterial (both have `.color`).
      if ("color" in mat) {
        const m = mat as THREE.Material & { color?: THREE.Color };
        if (m.color) {
          m.color = color.clone();
          m.needsUpdate = true;
        }
      }
    }
  });
}

/**
 * MapLibre custom layer `render()` input changed across major versions:
 * - v4: render(gl, matrix: mat4)
 * - v5: render(gl, args) where args.defaultProjectionData.mainMatrix is a mat4
 */
type RenderInput = unknown;

function getMainMatrix(input: RenderInput): number[] | null {
  let m: unknown = input;

  // v5: args.defaultProjectionData.mainMatrix
  if (typeof input === "object" && input !== null) {
    const dp = (input as Record<string, unknown>).defaultProjectionData;
    if (typeof dp === "object" && dp !== null) {
      const mm = (dp as Record<string, unknown>).mainMatrix;
      if (mm != null) m = mm;
    }
  }

  // v5 (alternate): args.modelViewProjectionMatrix (some builds/types)
  if (m === input && typeof input === "object" && input !== null) {
    const mm = (input as Record<string, unknown>).modelViewProjectionMatrix;
    if (mm != null) m = mm;
  }

  if (!m) return null;
  if (Array.isArray(m) && m.length === 16) return m;
  if (typeof m === "object" && m !== null && "length" in m) {
    const len = (m as { length?: unknown }).length;
    if (typeof len === "number" && len === 16) return Array.from(m as ArrayLike<number>);
  }
  return null;
}

export class BicycleLayer implements CustomLayerInterface {
  readonly id = "bicycle-3d";
  readonly type = "custom" as const;
  readonly renderingMode = "3d" as const;

  private _camera = new THREE.Camera();
  private _scene = new THREE.Scene();
  private _renderer: THREE.WebGLRenderer | null = null;
  private _model: THREE.Object3D | null = null;
  private _map: MaplibreMap | null = null;
  private _position: [number, number] | null = null;
  private _altitude = 0;
  private _yawRad = 0;
  private _pitchRad = 0;
  private _rollRad = 0;
  private _disposed = false;
  /** Extra multiplier from map `onZoomEnd` (shrinks model when zoom > 17). */
  private _highZoomScale = 1;

  constructor(private readonly modelUrl: string) {}

  /** Apply scale from `highZoomSizeScale(zoom)` (RouteMap3D `onZoomEnd`). */
  setHighZoomScale(scale: number) {
    const next = Number.isFinite(scale) ? Math.max(0, scale) : 1;
    if (next === this._highZoomScale) return;
    this._highZoomScale = next;
    this._map?.triggerRepaint();
  }

  /** Update hover position. Pass null/null to hide the bicycle. */
  setPosition(lng: number | null, lat: number | null, alt = 0): void {
    this.setPose(lng, lat, alt, 0, 0, 0);
  }

  /**
   * Update hover position + orientation.
   * - yawRad: heading, radians
   * - pitchRad: uphill/downhill tilt, radians
   * - rollRad: lean, radians (optional; you can keep it 0)
   */
  setPose(
    lng: number | null,
    lat: number | null,
    alt = 0,
    yawRad = 0,
    pitchRad = 0,
    rollRad = 0,
  ): void {
    this._position = lng != null && lat != null ? [lng, lat] : null;
    this._altitude = alt;
    this._yawRad = yawRad;
    this._pitchRad = pitchRad;
    this._rollRad = rollRad;
    this._map?.triggerRepaint();
  }

  onAdd(map: MaplibreMap, gl: WebGL2RenderingContext | WebGLRenderingContext): void {
    this._disposed = false;
    this._map = map;

    // Lights – bright enough for outdoor GLB/PBR materials.
    this._scene.add(new THREE.AmbientLight(0xffffff, 2.5));
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.position.set(0.5, -1, 0.8).normalize();
    this._scene.add(sun);

    const loader = new GLTFLoader();
    loader.load(
      this.modelUrl,
      (gltf) => {
        if (this._disposed) {
          disposeObject3D(gltf.scene);
          return;
        }
        this._model = gltf.scene;
        tintObject3D(this._model, 0x8e44ac);
        this._scene.add(this._model);
        this._map?.triggerRepaint();
      },
      undefined,
      (err) => console.error("[BicycleLayer] Failed to load GLB:", err),
    );

    // Share the map's existing WebGL context so we don't create a second canvas.
    this._renderer = new THREE.WebGLRenderer({
      canvas: map.getCanvas(),
      context: gl as WebGL2RenderingContext,
      antialias: true,
    });
    this._renderer.autoClear = false;
  }

  render(_gl: WebGL2RenderingContext | WebGLRenderingContext, input: RenderInput): void {
    if (!this._model || !this._position || !this._renderer) return;

    const matrix = getMainMatrix(input);
    if (!matrix) return;

    const [lng, lat] = this._position;
    const coord = MercatorCoordinate.fromLngLat([lng, lat], this._altitude);
    const zoom = this._map?.getZoom?.() ?? ZOOM_AT_MAX_SIZE;
    const t = clamp01((zoom - ZOOM_AT_MAX_SIZE) / (ZOOM_AT_MIN_SIZE - ZOOM_AT_MAX_SIZE));
    const sizeM =
      lerp(MODEL_MAX_SIZE_M, MODEL_MIN_SIZE_M, t) * this._highZoomScale;
    const s = coord.meterInMercatorCoordinateUnits() * sizeM;

    /**
     * Build the model-in-mercator transform:
     *   T(mercator position) · scale(s, -s, s) · Rz(yaw) · Rx(pitch) · Ry(roll) · rotateX(π/2)
     *
     * The -s on Y corrects MapLibre's inverted Y axis.
     * rotateX(π/2) stands the model upright from its default GLB orientation
     * (most GLBs are authored Y-up / Z-forward; MapLibre's up is Z).
     */
    // If the bike points sideways, tweak this by +/- π/2.
    const YAW_OFFSET = 0;
    const modelMatrix = new THREE.Matrix4()
      .makeTranslation(coord.x, coord.y, coord.z ?? 0)
      .scale(new THREE.Vector3(s, -s, s))
      .multiply(new THREE.Matrix4().makeRotationZ(-(this._yawRad + YAW_OFFSET)))
      .multiply(new THREE.Matrix4().makeRotationX(this._pitchRad))
      .multiply(new THREE.Matrix4().makeRotationY(this._rollRad))
      .multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2));

    // camera.projectionMatrix is the only transform Three.js uses when
    // matrixWorldInverse is identity (default for new THREE.Camera()).
    this._camera.projectionMatrix = new THREE.Matrix4()
      .fromArray(matrix)
      .multiply(modelMatrix);

    // Reset WebGL state so MapLibre's state doesn't bleed into Three.js.
    this._renderer.resetState();
    this._renderer.render(this._scene, this._camera);
  }

  onRemove(): void {
    this._disposed = true;
    if (this._model) {
      this._scene.remove(this._model);
      disposeObject3D(this._model);
      this._model = null;
    }
    disposeScene(this._scene);
    this._renderer?.dispose();
    this._renderer = null;
    this._map = null;
  }
}
