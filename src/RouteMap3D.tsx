import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import MapGL, {
  Layer,
  Marker,
  NavigationControl,
  Source,
} from "react-map-gl/maplibre";
import type { MapRef } from "react-map-gl/maplibre";
import { parseRouteFile, type LoadedRoute } from "./parsers";
import {
  boundsFor,
  buildRouteLineColorExpression,
  computeProfile,
  formatKm,
  formatM,
  haversineMeters,
  pointAtDistanceAlongRoute,
  polyMToRouteM,
  routeIndexAtDistance,
  withInterpolatedElevations,
} from "./geo";
import { ElevationProfile, type WaypointMarker } from "./ElevationProfile";
import { endpointsGeoJson, routeSegmentsGeoJson } from "./routeGeoJson";
import { BicycleLayer } from "./BicycleLayer";
import { highZoomSizeScale } from "./vehicleLayerScale";
import bicycleGlbUrl from "./assets/bicycle.glb?url";
import suvGlbUrl from "./assets/suv.glb?url";
import { SuvLayer } from "./SuvLayer";
import TrackSlider from "./TrackSlider";
import {
  CircleButtonDropdown,
  type CircleButtonOption,
} from "./CircleButtonDropdown";
import { useSpring, animated as a } from "@react-spring/web";

// MapLibre: OSM + hillshade + native 3D terrain (route GeoJSON lines drape on this mesh).
// See https://maplibre.org/maplibre-gl-js/docs/examples/3d-terrain/
// OSM: tile.openstreetmap.org (policy-friendly; a.* subdomains are discouraged).
// DEM + hillshade: MapTernhorn (same setup as before day JSON loading).
const MAPTERNHORN_DEM = "https://tiles.mapterhorn.com/tilejson.json";

const MAP_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "&copy; OpenStreetMap Contributors",
      maxzoom: 19,
    },
    hillshadeSource: {
      type: "raster-dem",
      url: MAPTERNHORN_DEM,
    },
  },
  layers: [
    { id: "osm", type: "raster", source: "osm" },
    {
      id: "hills",
      type: "hillshade",
      source: "hillshadeSource",
      layout: { visibility: "visible" },
      paint: { "hillshade-shadow-color": "#473B24" },
    },
  ],
  terrain: { source: "terrainSource", exaggeration: 1 },
  sky: {},
};

function selectedRouteLineColorExpr(
  base: maplibregl.ExpressionSpecification,
): maplibregl.ExpressionSpecification {
  // The base expression expects feature properties like `ele` + `pointType`.
  // For safety (e.g. if a selected geometry ever lacks those properties),
  // fall back to a solid highlight color.
  return [
    "case",
    ["has", "ele"],
    base,
    ["rgb", 255, 59, 48],
  ] as unknown as maplibregl.ExpressionSpecification;
}

const INITIAL_VIEW = {
  longitude: 11.39,
  latitude: 47.27,
  zoom: 11,
  pitch: 58,
  bearing: -12,
};

/** `fitBounds` animation duration (must match `fitBounds` options below). */
const FIT_BOUNDS_MS = 800;
/**
 * MapLibre may not emit `idle` if the style stays dirty (terrain, symbol fades,
 * custom layers). After this window we hide the overlay anyway.
 */
const MAP_SETTLE_SAFETY_MS = FIT_BOUNDS_MS + 4500;

type CyclethonRoutes = {
  label: string;
  all: string;
  routes: string[];
  itinerary?: string;
};

/** Day dropdown value: either the entire route (`"all"`) or a day index. */
type DaySelection = "all" | number;

const CYCLETHONS: CyclethonRoutes[] = [
  {
    label: "1",
    all: new URL("../traindata/one/json/1_combined.json", import.meta.url).href,
    routes: [
      new URL("../traindata/one/json/Cyclethon 1 (Day 1).json", import.meta.url)
        .href,
      new URL("../traindata/one/json/Cyclethon 1 (Day 2).json", import.meta.url)
        .href,
      new URL("../traindata/one/json/Cyclethon 1 (Day 3).json", import.meta.url)
        .href,
      new URL("../traindata/one/json/Cyclethon 1 (Day 4).json", import.meta.url)
        .href,
      new URL("../traindata/one/json/Cyclethon 1 (Day 5).json", import.meta.url)
        .href,
      new URL("../traindata/one/json/Cyclethon 1 (Day 6).json", import.meta.url)
        .href,
      new URL("../traindata/one/json/Cyclethon 1 (Day 7).json", import.meta.url)
        .href,
      new URL("../traindata/one/json/Cyclethon 1 (Day 8).json", import.meta.url)
        .href,
    ],
    itinerary: new URL("../traindata/one/itenary.json", import.meta.url).href,
  },
  {
    label: "2",
    all: new URL("../traindata/two/json/2_combined.json", import.meta.url).href,
    routes: [
      new URL("../traindata/two/json/Cyclethon 2 (Day 1).json", import.meta.url)
        .href,
      new URL("../traindata/two/json/Cyclethon 2 (Day 2).json", import.meta.url)
        .href,
      new URL("../traindata/two/json/Cyclethon 2 (Day 3).json", import.meta.url)
        .href,
      new URL("../traindata/two/json/Cyclethon 2 (Day 4).json", import.meta.url)
        .href,
      new URL("../traindata/two/json/Cyclethon 2 (Day 5).json", import.meta.url)
        .href,
      new URL("../traindata/two/json/Cyclethon 2 (Day 6).json", import.meta.url)
        .href,
      new URL("../traindata/two/json/Cyclethon 2 (Day 7).json", import.meta.url)
        .href,
      new URL("../traindata/two/json/Cyclethon 2 (Day 8).json", import.meta.url)
        .href,
      new URL("../traindata/two/json/Cyclethon 2 (Day 9).json", import.meta.url)
        .href,
    ],
    itinerary: new URL("../traindata/two/itenary.json", import.meta.url).href,
  },
];

type ItineraryEvent = {
  timestamp: string;
  seconds: number;
  label: string;
  type: "stop" | "cycling" | "driving";
  startKm?: number | null;
  endKm?: number | null;
  distanceKm?: number | null;
  /** Repo-relative path e.g. `frames/one/day_01/s000000_t00-00-00.jpg` */
  frame?: string | null;
};

type ItineraryDay = {
  day: number;
  youtube?: string | null;
  events: ItineraryEvent[];
};

type ItineraryRoot = {
  days: ItineraryDay[];
};

function youtubeLinkAtSeconds(url: string, seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  return `${url}${url.includes("?") ? "&" : "?"}t=${s}`;
}

function formatHms(totalSeconds: number) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return `${hh}:${pad2(mm)}:${pad2(ss)}`;
}

type ItineraryTimeAnchor = {
  seconds: number;
  polyM: number;
  label: string;
};

type TimeWarp = {
  startSeconds: number;
  endSeconds: number;
  totalWarp: number;
  warpAtSeconds: (seconds: number) => number;
  secondsAtWarp: (warp: number) => number;
};

/** Tunable compression curve for anchor intervals (real seconds → slider units). */
type TimeWarpOpts = {
  /** Minimum interval length used when anchors are very close (seconds). */
  minIntervalSeconds?: number;
  /** No compression at or below this duration (default 1h). */
  compressStartSeconds?: number;
  /** Full compression reached at this duration (default 2h). */
  compressFullSeconds?: number;
  /**
   * Slider rate for time beyond `compressStartSeconds` once fully compressed.
   * 0.2 means each extra real second counts as 0.2 slider-seconds.
   */
  maxCompressRate?: number;
};

const DEFAULT_TIME_WARP_OPTS: Required<TimeWarpOpts> = {
  minIntervalSeconds: 20,
  compressStartSeconds: 3600,
  compressFullSeconds: 14400,
  maxCompressRate: 0.7,
};

/**
 * Map a real interval length (seconds) to slider length (warp units).
 *
 * - Δt ≤ 1h: linear (1:1)
 * - 1h → 2h: compression ramps in on the portion above 1h
 * - Δt ≥ 2h: portion above 1h uses `maxCompressRate` (max compression)
 */
function warpIntervalSeconds(dtSeconds: number, opts?: TimeWarpOpts): number {
  const o = { ...DEFAULT_TIME_WARP_OPTS, ...opts };
  const dt = Math.max(o.minIntervalSeconds, dtSeconds);
  const {
    compressStartSeconds: H1,
    compressFullSeconds: H2,
    maxCompressRate: rMax,
  } = o;

  if (dt <= H1) return dt;

  const excess = dt - H1;
  const rampSpan = Math.max(1, H2 - H1);

  // Integrated ramp: rate goes 1 → rMax linearly over [H1, H2].
  const rampWarp = (ex: number) =>
    H1 + ex + ((rMax - 1) * ex * ex) / (2 * rampSpan);

  if (dt < H2) return rampWarp(excess);

  const wAtFull = rampWarp(rampSpan);
  return wAtFull + (dt - H2) * rMax;
}

/** Inverse of `warpIntervalSeconds` for offset within one anchor segment. */
function secondsOffsetAtWarp(
  warpOffset: number,
  maxDtSeconds: number,
  opts?: TimeWarpOpts,
): number {
  const o = { ...DEFAULT_TIME_WARP_OPTS, ...opts };
  const maxDt = Math.max(o.minIntervalSeconds, maxDtSeconds);
  const maxW = warpIntervalSeconds(maxDt, o);
  const target = Math.max(0, Math.min(warpOffset, maxW));

  if (target <= 0) return 0;
  if (target >= maxW) return maxDt;

  let lo = 0;
  let hi = maxDt;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    const w = warpIntervalSeconds(mid, o);
    if (w < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function buildTimeWarp(
  anchors: ItineraryTimeAnchor[],
  opts?: TimeWarpOpts,
): TimeWarp | null {
  if (anchors.length < 2) return null;
  const o = { ...DEFAULT_TIME_WARP_OPTS, ...opts };

  const pts = [...anchors].sort((a, b) => a.seconds - b.seconds);
  const startSeconds = pts[0]!.seconds;
  const endSeconds = pts[pts.length - 1]!.seconds;
  if (!(endSeconds > startSeconds)) return null;

  const t0: number[] = [];
  const t1: number[] = [];
  const w0: number[] = [];
  const w1: number[] = [];

  let cum = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dtRaw = b.seconds - a.seconds;
    const dt = Math.max(o.minIntervalSeconds, dtRaw);
    const dw = warpIntervalSeconds(dt, o);
    t0.push(a.seconds);
    t1.push(b.seconds);
    w0.push(cum);
    cum += dw;
    w1.push(cum);
  }

  const totalWarp = cum;
  if (!(totalWarp > 0)) return null;

  const warpAtSeconds = (seconds: number) => {
    const s = Math.max(startSeconds, Math.min(seconds, endSeconds));
    let i = 0;
    while (i < t1.length - 1 && t1[i]! < s) i++;
    const aT = t0[i]!;
    const bT = t1[i]!;
    const aW = w0[i]!;
    if (bT === aT) return aW;
    const offset = s - aT;
    return aW + warpIntervalSeconds(offset, o);
  };

  const secondsAtWarp = (warp: number) => {
    const w = Math.max(0, Math.min(warp, totalWarp));
    let i = 0;
    while (i < w1.length - 1 && w1[i]! < w) i++;
    const aT = t0[i]!;
    const bT = t1[i]!;
    const aW = w0[i]!;
    const segDt = bT - aT;
    if (segDt <= 0) return aT;
    const offset = secondsOffsetAtWarp(w - aW, segDt, o);
    return aT + offset;
  };

  return { startSeconds, endSeconds, totalWarp, warpAtSeconds, secondsAtWarp };
}

function interpolateAnchors(
  anchors: ItineraryTimeAnchor[],
  t: number,
  pick: "polyM" | "seconds",
  by: "seconds" | "polyM",
): number {
  if (anchors.length === 0) return 0;
  const sorted =
    by === "seconds" ? anchors : [...anchors].sort((a, b) => a.polyM - b.polyM);

  const key = (a: ItineraryTimeAnchor) =>
    by === "seconds" ? a.seconds : a.polyM;
  const val = (a: ItineraryTimeAnchor) =>
    pick === "polyM" ? a.polyM : a.seconds;

  const lo = key(sorted[0]!);
  const hi = key(sorted[sorted.length - 1]!);
  const clamped = Math.max(lo, Math.min(t, hi));

  let a0 = sorted[0]!;
  let a1 = sorted[sorted.length - 1]!;
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!;
    if (key(a) <= clamped) a0 = a;
    if (key(a) >= clamped) {
      a1 = a;
      break;
    }
  }

  const k0 = key(a0);
  const k1 = key(a1);
  if (k0 === k1) return val(a0);
  const u = (clamped - k0) / Math.max(1e-9, k1 - k0);
  return val(a0) + (val(a1) - val(a0)) * u;
}

/**
 * Map `frames/...` paths from itinerary JSON → Vite-bundled asset URLs (files under
 * repo `frames/`, not `public/`). Anything in `public/frames/...` is served at
 * `${import.meta.env.BASE_URL}frames/...` and is handled in `itineraryFrameSrc`.
 */
const ITINERARY_FRAME_URL = (() => {
  const modules = import.meta.glob<string>("../frames/**/*.jpg", {
    eager: true,
    query: "?url",
    import: "default",
  });
  const byJsonPath: Record<string, string> = {};
  for (const [path, url] of Object.entries(modules)) {
    const jsonPath = path.replace(/\\/g, "/").replace(/^\.\.\//, "");
    byJsonPath[jsonPath] = url;
  }
  return byJsonPath;
})();

/** Public/static URL for `frames/...` paths (files in `public/frames/...`). */
function itineraryFramePublicUrl(relativeKey: string): string {
  const key = relativeKey.replace(/^\//, "");
  const baseRaw = import.meta.env.BASE_URL;
  const base = baseRaw.endsWith("/") ? baseRaw : `${baseRaw}/`;
  return `${base}${key}`;
}

function itineraryFrameSrc(
  frame: string | null | undefined,
): string | undefined {
  if (frame == null || typeof frame !== "string" || !frame.trim())
    return undefined;
  const key = frame.trim().replace(/\\/g, "/").replace(/^\//, "");
  const bundled = ITINERARY_FRAME_URL[key];
  if (bundled) return bundled;
  if (key.startsWith("frames/")) return itineraryFramePublicUrl(key);
  return undefined;
}

function normalizeLoose(s: string) {
  return s.toLowerCase().replace(/['’]/g, "").replace(/\s+/g, " ").trim();
}

function finalizeRoute(parsed: LoadedRoute): LoadedRoute {
  if (parsed.points.length < 2)
    throw new Error("Route needs at least 2 points.");
  return { ...parsed, points: withInterpolatedElevations(parsed.points) };
}

const toRad = (deg: number) => (deg * Math.PI) / 180;

const MAP_ICON = (
  <svg
    width="24px"
    height="24px"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      d="M5.7 15C4.03377 15.6353 3 16.5205 3 17.4997C3 19.4329 7.02944 21 12 21C16.9706 21 21 19.4329 21 17.4997C21 16.5205 19.9662 15.6353 18.3 15M12 9H12.01M18 9C18 13.0637 13.5 15 12 18C10.5 15 6 13.0637 6 9C6 5.68629 8.68629 3 12 3C15.3137 3 18 5.68629 18 9ZM13 9C13 9.55228 12.5523 10 12 10C11.4477 10 11 9.55228 11 9C11 8.44772 11.4477 8 12 8C12.5523 8 13 8.44772 13 9Z"
      stroke="#5c69f0"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
);

type BubbleMarkerProps = {
  lon: number;
  lat: number;
  displayName: string;
  timestamp: string | null;
  isSelected: boolean;
  onSelect: (name: string) => void;
};

const BubbleMarker = React.memo(function BubbleMarker({
  lon,
  lat,
  displayName,
  timestamp,
  isSelected,
  onSelect,
}: BubbleMarkerProps) {
  const timeStr = timestamp
    ? timestamp.replace(/^0/, "").replace(/:00$/, "")
    : null;
  
  return (
    <Marker longitude={lon} latitude={lat} anchor="bottom">
      <a.div
        className={`route3d__bubble${isSelected ? " route3d__bubble--selected" : ""}`}
        title={displayName}
        onClick={() => onSelect(displayName)}
      >
        <span className="route3d__bubbleCap">
          <span className="route3d__bubbleCapName">{displayName}</span>
          {timeStr ? (
            <span className="route3d__bubbleTime">{timeStr}</span>
          ) : null}
        </span>
      </a.div>
    </Marker>
  );
});

export function RouteMap3D() {
  const mapRef = useRef<MapRef>(null);
  const [route, setRoute] = useState<LoadedRoute | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** True after fitBounds until the next MapLibre `idle` (tiles + camera settled). */
  const [mapSettling, setMapSettling] = useState(false);
  const [hoverDM, setHoverDM] = useState<number | null>(null);
  /** Scrub position on the day timeline (seconds). Used when time-based slider is active. */
  const [hoverSeconds, setHoverSeconds] = useState(0);
  const [activeCyclethon, setActiveCyclethon] = useState<number | null>(0);
  const [activeRouteKind, setActiveRouteKind] = useState<"all" | "day">("day");
  const [activeDayIndex, setActiveDayIndex] = useState<number>(0); // 0-based day index
  const [itinerary, setItinerary] = useState<ItineraryRoot | null>(null);
  const [itineraryOpen, setItineraryOpen] = useState(false);
  const [followBike, setFollowBike] = useState(true);
  const [elevationProfileOpen, setElevationProfileOpen] = useState(false);
  const [activeEventType, setActiveEventType] = useState<"all" | "stop">("all");
  const [selectedEventIdx, setSelectedEventIdx] = useState<number | null>(null);

  const elevationProps = useSpring({
    opacity: activeRouteKind === "all" ? 0 : 1,
    // Fit content, but never exceed viewport padding (12px left + 12px right).
    maxWidth: "calc(100vw - 24px)",
    width: elevationProfileOpen ? "fit-content" : "200px",
    bodyHeight: elevationProfileOpen ? 150 : 0,
    bodyOpacity: elevationProfileOpen ? 1 : 0,
    bodyY: elevationProfileOpen ? 0 : 4,
    config: { tension: 320, friction: 28 },
  });

  // When true, the next hoverDM change was driven by event selection (not user scrub).
  // Prevents the hover→selection effect from firing back and re-moving the marker.
  const selectionDrivenHoverRef = useRef(false);
  // When true, the next selection change was driven by hoverDM (slider).
  // Prevents the selection→hover effect from snapping the hover position away
  // from the slider-controlled value.
  const hoverDrivenSelectionRef = useRef(false);
  const selectedEventIdxRef = useRef(selectedEventIdx);
  selectedEventIdxRef.current = selectedEventIdx;

  /** True while the track slider is dragged or inertial-scrolling. */
  const sliderScrubbingRef = useRef(false);
  const pendingHoverDmRef = useRef<number | null>(null);
  const hoverDmRafRef = useRef<number | null>(null);
  const pendingSelectionDmRef = useRef<number | null>(null);
  const selectionSyncRafRef = useRef<number | null>(null);
  const pendingDayResetRef = useRef(false);
  const hoverSelectionRef = useRef<
    ((hoverDm: number) => number | null) | null
  >(null);

  const scheduleHoverDm = useCallback((dm: number, markSelectionDriven = false) => {
    if (markSelectionDriven) selectionDrivenHoverRef.current = true;
    pendingHoverDmRef.current = dm;
    if (hoverDmRafRef.current != null) return;
    hoverDmRafRef.current = requestAnimationFrame(() => {
      hoverDmRafRef.current = null;
      const next = pendingHoverDmRef.current;
      if (next == null) return;
      setHoverDM(next);
    });
  }, []);

  const scheduleSelectionFromHover = useCallback((dm: number) => {
    pendingSelectionDmRef.current = dm;
    if (selectionSyncRafRef.current != null) return;
    selectionSyncRafRef.current = requestAnimationFrame(() => {
      selectionSyncRafRef.current = null;
      if (selectionDrivenHoverRef.current) {
        selectionDrivenHoverRef.current = false;
        return;
      }
      const nextDm = pendingSelectionDmRef.current;
      const pick = hoverSelectionRef.current;
      if (nextDm == null || !pick) return;
      const bestIdx = pick(nextDm);
      if (bestIdx !== selectedEventIdxRef.current) {
        hoverDrivenSelectionRef.current = true;
        setSelectedEventIdx(bestIdx);
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      if (hoverDmRafRef.current != null) {
        cancelAnimationFrame(hoverDmRafRef.current);
      }
      if (selectionSyncRafRef.current != null) {
        cancelAnimationFrame(selectionSyncRafRef.current);
      }
    };
  }, []);

  const cyclethon = useMemo(
    () => CYCLETHONS[activeCyclethon ?? 0] ?? null,
    [activeCyclethon],
  );

  const itineraryEnabled = activeRouteKind === "day";

  useEffect(() => {
    const ac = new AbortController();
    (async () => {
      try {
        if (!cyclethon?.itinerary || !itineraryEnabled) {
          setItinerary(null);
          return;
        }
        const res = await fetch(cyclethon.itinerary, { signal: ac.signal });
        if (!res.ok)
          throw new Error(`Could not load itinerary (${res.status}).`);
        const text = await res.text();
        const parsed: unknown = JSON.parse(text);
        const root =
          (parsed && typeof parsed === "object"
            ? (parsed as ItineraryRoot)
            : null) ?? null;
        setItinerary(root);
      } catch (e: unknown) {
        if (e instanceof DOMException && e.name === "AbortError") return;
        // Non-fatal: route viewer still works without itinerary
        setItinerary(null);
      }
    })();
    return () => ac.abort();
  }, [cyclethon, itineraryEnabled]);

  const itineraryDay = useMemo(() => {
    if (!itineraryEnabled) return null;
    return itinerary?.days?.[activeDayIndex] ?? null;
  }, [itinerary, activeDayIndex, itineraryEnabled]);

  const itineraryEvents = useMemo(() => {
    const events = itineraryDay?.events ?? [];
    const mapped = events.map((e, originalIndex) => ({ e, originalIndex }));
    return activeEventType === "stop"
      ? mapped.filter(({ e }) => e.type === "stop")
      : mapped;
  }, [itineraryDay, activeEventType]);

  const selectStopFromBubble = useCallback(
    (bubbleLabelOrName: string) => {
      const events = itineraryDay?.events ?? [];
      if (events.length === 0) return;
      const key = normalizeLoose(bubbleLabelOrName);
      const idx = events.findIndex(
        (e) =>
          (e.type === "stop" || e.type === "driving") &&
          normalizeLoose(e.label) === key,
      );
      if (idx < 0) return;
      setActiveEventType("all");
      setSelectedEventIdx(idx);
    },
    [itineraryDay],
  );

  const stopRouteIndexByEvent = useMemo(() => {
    const events = itineraryDay?.events ?? [];
    if (!route || events.length === 0) return [];

    const bubbleIndexByLabel = new Map<string, number>();
    for (const b of route.bubbles) {
      if (b.routePointIndex == null) continue;
      const key = normalizeLoose(b.label ?? b.name);
      if (!bubbleIndexByLabel.has(key))
        bubbleIndexByLabel.set(key, b.routePointIndex);
    }

    return events.map((e) => {
      if (e.type !== "stop") return null;
      return bubbleIndexByLabel.get(normalizeLoose(e.label)) ?? null;
    });
  }, [itineraryDay, route]);

  const stopLikeRouteIndexByEvent = useMemo(() => {
    const events = itineraryDay?.events ?? [];
    if (!route || events.length === 0) return [];

    const nearestRouteIndex = (lat: number, lon: number): number | null => {
      const pts = route.points;
      if (!pts.length) return null;
      let bestIdx = 0;
      let bestD = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]!;
        const d = haversineMeters({ lat, lon }, p);
        if (d < bestD) {
          bestD = d;
          bestIdx = i;
        }
      }
      return bestIdx;
    };

    const bubbleIndexByLabel = new Map<string, number>();
    for (const b of route.bubbles) {
      const idx =
        b.routePointIndex ??
        (b.lat != null && b.lon != null
          ? nearestRouteIndex(b.lat, b.lon)
          : null);
      if (idx == null) continue;
      const key = normalizeLoose(b.label ?? b.name);
      if (!bubbleIndexByLabel.has(key)) bubbleIndexByLabel.set(key, idx);
    }

    const resolve = (label: string): number | null => {
      const key = normalizeLoose(label);
      if (bubbleIndexByLabel.has(key)) return bubbleIndexByLabel.get(key)!;
      const stripped = key.replace(/\s+back$/, "");
      if (stripped !== key && bubbleIndexByLabel.has(stripped))
        return bubbleIndexByLabel.get(stripped)!;
      return null;
    };

    return events.map((e) => {
      if (e.type !== "stop" && e.type !== "driving") return null;
      return resolve(e.label);
    });
  }, [itineraryDay, route]);

  const eventRanges = useMemo(() => {
    const events = itineraryDay?.events ?? [];
    if (!route || events.length === 0) return [];

    const n = events.length;
    const prevStop = new Array<number | null>(n);
    const nextStop = new Array<number | null>(n);

    let last: number | null = null;
    for (let i = 0; i < n; i++) {
      const idx = stopRouteIndexByEvent[i] ?? null;
      if (idx != null) last = idx;
      prevStop[i] = last;
    }
    last = null;
    for (let i = n - 1; i >= 0; i--) {
      const idx = stopRouteIndexByEvent[i] ?? null;
      if (idx != null) last = idx;
      nextStop[i] = last;
    }

    return events.map((e, i) =>
      e.type === "cycling"
        ? { startIndex: prevStop[i], endIndex: nextStop[i] }
        : { startIndex: null, endIndex: null },
    );
  }, [itineraryDay, route, stopRouteIndexByEvent]);

  const selectedRange = useMemo(() => {
    if (selectedEventIdx == null) return null;
    const e = itineraryDay?.events?.[selectedEventIdx] ?? null;
    if (!e || e.type !== "cycling") return null;
    const r = eventRanges[selectedEventIdx];
    if (!r || r.startIndex == null || r.endIndex == null) return null;
    const a = Math.max(
      0,
      Math.min(
        route?.points.length ? route.points.length - 1 : 0,
        r.startIndex,
      ),
    );
    const b = Math.max(
      0,
      Math.min(route?.points.length ? route.points.length - 1 : 0, r.endIndex),
    );
    const start = Math.min(a, b);
    const end = Math.max(a, b);
    if (!route || end - start < 2) return null;
    return { start, end };
  }, [selectedEventIdx, eventRanges, route, itineraryDay]);

  const selectedSegmentsGeo = useMemo(() => {
    if (!route || !selectedRange) return null;
    const pts = route.points.slice(selectedRange.start, selectedRange.end + 1);
    if (pts.length < 2) return null;
    return routeSegmentsGeoJson(pts);
  }, [route, selectedRange]);

  const selectedStopKey = useMemo(() => {
    const e = itineraryDay?.events?.[selectedEventIdx ?? -1] ?? null;
    if (!e || (e.type !== "stop" && e.type !== "driving")) return null;
    return normalizeLoose(e.label);
  }, [itineraryDay, selectedEventIdx]);

  const itineraryItemByEventIdxRef = useRef(new Map<number, HTMLLIElement>());
  const setItineraryItemRef = useCallback(
    (eventIdx: number) => (el: HTMLLIElement | null) => {
      const m = itineraryItemByEventIdxRef.current;
      if (!el) m.delete(eventIdx);
      else m.set(eventIdx, el);
    },
    [],
  );

  useEffect(() => {
    if (!itineraryOpen || selectedEventIdx == null) return;
    const e = itineraryDay?.events?.[selectedEventIdx] ?? null;
    if (!e || (e.type !== "stop" && e.type !== "driving")) return;
    requestAnimationFrame(() => {
      const el =
        itineraryItemByEventIdxRef.current.get(selectedEventIdx) ?? null;
      el?.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "smooth",
      });
    });
  }, [itineraryOpen, selectedEventIdx, itineraryDay]);

  const loadRoute = useCallback(
    async (
      cyclethonIndex: number,
      selection: { kind: "all" } | { kind: "day"; dayIndex: number },
      opts?: { signal?: AbortSignal },
    ) => {
      const signal = opts?.signal;
      setError(null);
      setRoute(null);
      setHoverDM(null);
      setActiveCyclethon(cyclethonIndex ?? null);

      const cycle = CYCLETHONS[cyclethonIndex];
      if (!cycle) {
        setActiveCyclethon(null);
        setError("Invalid Cyclethon selection.");
        setMapSettling(false);
        return;
      }

      let url: string;
      if (selection.kind === "all") {
        setActiveRouteKind("all");
        url = cycle.all;
      } else {
        const d = Math.max(
          0,
          Math.min(selection.dayIndex, cycle.routes.length - 1),
        );
        setActiveRouteKind("day");
        setActiveDayIndex(d);
        setHoverDM(null);
        url = cycle.routes[d]!;
      }

      try {
        const res = await fetch(url, { signal });
        if (!res.ok) throw new Error(`Could not load ${url} (${res.status}).`);
        const text = await res.text();
        const parsed = parseRouteFile(url, text);
        setRoute(finalizeRoute(parsed));
      } catch (e: unknown) {
        if (e instanceof DOMException && e.name === "AbortError") return;
        setActiveCyclethon(null);
        setError(e instanceof Error ? e.message : "Failed to load day JSON.");
        setMapSettling(false);
      }
    },
    [],
  );

  useEffect(() => {
    const ac = new AbortController();
    void loadRoute(
      activeCyclethon ?? 0,
      activeRouteKind === "all"
        ? { kind: "all" }
        : { kind: "day", dayIndex: activeDayIndex },
      { signal: ac.signal },
    );
    return () => ac.abort();
  }, [loadRoute, activeCyclethon, activeRouteKind, activeDayIndex]);

  const profileInfo = useMemo(
    () => (route ? computeProfile(route.points) : null),
    [route],
  );

  const itineraryStops = useMemo(() => {
    const events = itineraryDay?.events ?? [];
    const stopsKm: number[] = [];
    const stopLabelsKm: Record<number, string> = {};
    if (!profileInfo) return { stopsKm, stopLabelsKm };
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (e.type !== "stop" && e.type !== "driving") continue;
      const routeIdx =
        stopRouteIndexByEvent[i] ?? stopLikeRouteIndexByEvent[i] ?? null;
      if (routeIdx == null) continue;
      const pm = profileInfo.profile[routeIdx]?.polyM;
      if (pm == null) continue;
      const km = pm / 1000;
      stopsKm.push(km);
      stopLabelsKm[km] = e.label;
    }
    return { stopsKm, stopLabelsKm };
  }, [
    itineraryDay,
    profileInfo,
    stopRouteIndexByEvent,
    stopLikeRouteIndexByEvent,
  ]);

  const itineraryTimeAnchors = useMemo((): ItineraryTimeAnchor[] => {
    const events = itineraryDay?.events ?? [];
    if (!profileInfo || events.length === 0) return [];

    const anchors: ItineraryTimeAnchor[] = [];
    for (let i = 0; i < events.length; i++) {
      const e = events[i]!;
      if (!Number.isFinite(e.seconds)) continue;

      let polyM: number | null = null;
      if (e.type === "stop" || e.type === "driving") {
        const routeIdx =
          stopRouteIndexByEvent[i] ?? stopLikeRouteIndexByEvent[i] ?? null;
        if (routeIdx != null) {
          polyM = profileInfo.profile[routeIdx]?.polyM ?? null;
        }
      } else if (e.type === "cycling") {
        const r = eventRanges[i];
        const startIdx = r?.startIndex;
        if (startIdx != null) {
          polyM = profileInfo.profile[startIdx]?.polyM ?? null;
        }
      }
      if (polyM == null) continue;
      anchors.push({ seconds: e.seconds, polyM, label: e.label });
    }

    anchors.sort((a, b) => a.seconds - b.seconds);
    const dedup: ItineraryTimeAnchor[] = [];
    for (const a of anchors) {
      const last = dedup[dedup.length - 1];
      if (last && last.seconds === a.seconds) continue;
      dedup.push(a);
    }
    return dedup;
  }, [
    itineraryDay,
    profileInfo,
    stopRouteIndexByEvent,
    stopLikeRouteIndexByEvent,
    eventRanges,
  ]);

  const timeSliderEnabled =
    itineraryEnabled && itineraryTimeAnchors.length >= 2;

  const timeWarp = useMemo(() => {
    if (!timeSliderEnabled) return null;
    return buildTimeWarp(itineraryTimeAnchors, {
      minIntervalSeconds: 20,
      compressStartSeconds: 3600, // 1h: compression starts
      compressFullSeconds: 7200, // 2h: max compression
      maxCompressRate: 0.2, // tune strength above 1h once fully compressed
    });
  }, [timeSliderEnabled, itineraryTimeAnchors]);

  const polyMAtSeconds = useCallback(
    (seconds: number) =>
      interpolateAnchors(itineraryTimeAnchors, seconds, "polyM", "seconds"),
    [itineraryTimeAnchors],
  );

  const secondsAtPolyM = useCallback(
    (polyM: number) =>
      interpolateAnchors(itineraryTimeAnchors, polyM, "seconds", "polyM"),
    [itineraryTimeAnchors],
  );

  const warpedStops = useMemo(() => {
    if (!timeWarp)
      return { stops: [] as number[], labels: {} as Record<number, string> };
    const stops: number[] = [];
    const labels: Record<number, string> = {};
    for (const a of itineraryTimeAnchors) {
      const w = timeWarp.warpAtSeconds(a.seconds);
      stops.push(w);
      labels[w] = a.label;
    }
    return { stops, labels };
  }, [itineraryTimeAnchors, timeWarp]);

  useEffect(() => {
    pendingDayResetRef.current = true;
  }, [activeCyclethon, activeDayIndex]);

  const hoverSelection = useMemo(() => {
    const events = itineraryDay?.events ?? [];
    if (!route || !profileInfo || events.length === 0) return null;

    const stops: Array<{ routeIdx: number; eventIdx: number }> = [];
    for (let i = 0; i < events.length; i++) {
      if (events[i].type !== "stop" && events[i].type !== "driving") continue;
      const routeIdx =
        stopRouteIndexByEvent[i] ?? stopLikeRouteIndexByEvent[i] ?? null;
      if (routeIdx != null) stops.push({ routeIdx, eventIdx: i });
    }
    stops.sort((a, b) => a.routeIdx - b.routeIdx);

    const cycling: Array<{ start: number; end: number; eventIdx: number }> = [];
    for (let i = 0; i < events.length; i++) {
      if (events[i].type !== "cycling") continue;
      const r = eventRanges[i];
      if (!r || r.startIndex == null || r.endIndex == null) continue;
      const start = Math.min(r.startIndex, r.endIndex);
      const end = Math.max(r.startIndex, r.endIndex);
      cycling.push({ start, end, eventIdx: i });
    }

    const STOP_TOL = 15;

    const nearestStopEventIdx = (hoverIdx: number): number | null => {
      if (stops.length === 0) return null;

      // binary search insertion point
      let lo = 0;
      let hi = stops.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (stops[mid]!.routeIdx < hoverIdx) lo = mid + 1;
        else hi = mid;
      }

      const candidates = [];
      if (lo < stops.length) candidates.push(stops[lo]!);
      if (lo - 1 >= 0) candidates.push(stops[lo - 1]!);

      let best: { routeIdx: number; eventIdx: number } | null = null;
      let bestD = Infinity;
      for (const c of candidates) {
        const d = Math.abs(hoverIdx - c.routeIdx);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      return best && bestD <= STOP_TOL ? best.eventIdx : null;
    };

    const cyclingEventIdxAt = (hoverIdx: number): number | null => {
      for (const seg of cycling) {
        if (hoverIdx >= seg.start && hoverIdx <= seg.end) return seg.eventIdx;
      }
      return null;
    };

    return (hoverDm: number) => {
      const hoverIdx = routeIndexAtDistance(profileInfo.profile, hoverDm);
      return nearestStopEventIdx(hoverIdx) ?? cyclingEventIdxAt(hoverIdx);
    };
  }, [
    itineraryDay,
    route,
    profileInfo,
    stopRouteIndexByEvent,
    stopLikeRouteIndexByEvent,
    eventRanges,
  ]);

  hoverSelectionRef.current = hoverSelection;

  useEffect(() => {
    if (!pendingDayResetRef.current) return;
    if (!timeSliderEnabled || !timeWarp || !profileInfo || !route) return;
    pendingDayResetRef.current = false;
    const s = timeWarp.startSeconds;
    selectionDrivenHoverRef.current = true;
    setHoverSeconds(s);
    scheduleHoverDm(polyMAtSeconds(s), true);
  }, [
    activeCyclethon,
    activeDayIndex,
    timeSliderEnabled,
    timeWarp,
    profileInfo,
    route,
    polyMAtSeconds,
    scheduleHoverDm,
  ]);

  // When selecting an event, move the hover marker:
  // - stop: jump to the stop location (if we can resolve it)
  // - cycling: jump to the middle of the highlighted segment
  useEffect(() => {
    if (selectedEventIdx == null || !route || !profileInfo) return;
    if (hoverDrivenSelectionRef.current) {
      hoverDrivenSelectionRef.current = false;
      return;
    }
    const e = itineraryDay?.events?.[selectedEventIdx] ?? null;
    if (!e) return;

    if (e.type === "stop" || e.type === "driving") {
      const routeIdx =
        stopRouteIndexByEvent[selectedEventIdx] ??
        stopLikeRouteIndexByEvent[selectedEventIdx] ??
        null;
      if (routeIdx == null) return;
      const pm = profileInfo.profile[routeIdx]?.polyM ?? null;
      if (pm != null) {
        if (Number.isFinite(e.seconds)) setHoverSeconds(e.seconds);
        scheduleHoverDm(pm, true);
      }
      return;
    }

    // cycling
    if (!selectedRange) return;
    const mid = Math.floor((selectedRange.start + selectedRange.end) / 2);
    const pm = profileInfo.profile[mid]?.polyM ?? null;
    if (pm != null) {
      if (timeSliderEnabled) setHoverSeconds(secondsAtPolyM(pm));
      scheduleHoverDm(pm, true);
    }
  }, [
    selectedEventIdx,
    itineraryDay,
    route,
    profileInfo,
    selectedRange,
    stopRouteIndexByEvent,
    stopLikeRouteIndexByEvent,
    timeSliderEnabled,
    secondsAtPolyM,
    scheduleHoverDm,
  ]);

  // When hoverDM changes (user scrub / slider), select the matching event (throttled).
  useEffect(() => {
    if (hoverDM == null) return;
    scheduleSelectionFromHover(hoverDM);
  }, [hoverDM, scheduleSelectionFromHover]);

  const waypointMarkers = useMemo((): WaypointMarker[] => {
    if (!route || !profileInfo) return [];
    return route.bubbles
      .filter((b) => b.routePointIndex != null)
      .map((b) => ({
        name: b.label ?? b.name,
        dM: profileInfo.profile[b.routePointIndex!]?.dM ?? 0,
        timestamp: b.timestamp,
      }))
      .sort((a, b) => a.dM - b.dM);
  }, [route, profileInfo]);

  const segmentsGeo = useMemo(
    () => (route ? routeSegmentsGeoJson(route.points) : null),
    [route],
  );
  const endsGeo = useMemo(
    () => (route ? endpointsGeoJson(route.points) : null),
    [route],
  );

  const hoverPoint = useMemo(() => {
    if (
      !route ||
      !profileInfo ||
      hoverDM == null ||
      profileInfo.totalPolyM <= 0
    )
      return null;
    return pointAtDistanceAlongRoute(
      route.points,
      hoverDM,
      profileInfo.totalPolyM,
    );
  }, [route, profileInfo, hoverDM]);

  const bicycleLayerRef = useRef<BicycleLayer | null>(null);
  const suvLayerRef = useRef<SuvLayer | null>(null);

  const ensureBicycleLayer = useCallback(() => {
    const ml = mapRef.current?.getMap();
    if (!ml) return;

    let layer = bicycleLayerRef.current;
    if (!layer) {
      layer = new BicycleLayer(bicycleGlbUrl);
      bicycleLayerRef.current = layer;
    }

    if (!ml.getLayer(layer.id)) {
      // Put it at the top so it draws over the route line.
      ml.addLayer(layer);
    }
  }, []);

  const ensureSuvLayer = useCallback(() => {
    const ml = mapRef.current?.getMap();
    if (!ml) return;

    let layer = suvLayerRef.current;
    if (!layer) {
      layer = new SuvLayer(suvGlbUrl);
      suvLayerRef.current = layer;
    }

    if (!ml.getLayer(layer.id)) {
      ml.addLayer(layer);
    }
  }, []);

  const applyVehicleHighZoomScale = useCallback((zoom: number) => {
    const scale = highZoomSizeScale(zoom);
    bicycleLayerRef.current?.setHighZoomScale(scale);
    suvLayerRef.current?.setHighZoomScale(scale);
  }, []);

  // Create the custom 3-D layer once the map is ready.
  useEffect(() => {
    ensureBicycleLayer();
    ensureSuvLayer();
    const ml = mapRef.current?.getMap();
    return () => {
      const bike = bicycleLayerRef.current;
      const suv = suvLayerRef.current;
      if (ml) {
        try {
          if (bike && ml.getLayer(bike.id)) ml.removeLayer(bike.id);
        } catch {
          // ignore
        }
        try {
          if (suv && ml.getLayer(suv.id)) ml.removeLayer(suv.id);
        } catch {
          // ignore
        }
      }
      bicycleLayerRef.current = null;
      suvLayerRef.current = null;
    };
  }, [ensureBicycleLayer, ensureSuvLayer]);

  // Keep the active 3D vehicle in sync with the hover point.
  useEffect(() => {
    if (hoverPoint) {
      const isDetour = hoverPoint.pointType === "detour";
      const bike = bicycleLayerRef.current;
      const suv = suvLayerRef.current;
      if (!bike || !suv) return;

      // Prefer terrain elevation (keeps the model above the 3D mesh),
      // fall back to route elevation if terrain isn't ready.
      const ml = mapRef.current?.getMap();
      const terrainAlt =
        ml?.queryTerrainElevation?.([hoverPoint.lon, hoverPoint.lat]) ?? null;
      const alt = (terrainAlt ?? hoverPoint.ele ?? 0) + 5;

      // Orientation: compute heading + slope from the route segment at hover index.
      let yaw = 0;
      let pitch = 0;
      if (route && profileInfo && hoverDM != null) {
        const idx = routeIndexAtDistance(profileInfo.profile, hoverDM);
        const i0 = Math.max(0, Math.min(route.points.length - 2, idx));
        const a = route.points[i0];
        const b = route.points[i0 + 1];

        const dLon = toRad(b.lon - a.lon);
        const lat1 = toRad(a.lat);
        const lat2 = toRad(b.lat);
        const y = Math.sin(dLon) * Math.cos(lat2);
        const x =
          Math.cos(lat1) * Math.sin(lat2) -
          Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
        yaw = Math.atan2(y, x); // radians clockwise from north

        const horiz = Math.max(1, haversineMeters(a, b));
        const dEle = (b.ele ?? 0) - (a.ele ?? 0);
        pitch = Math.atan2(dEle, horiz);
      }

      if (isDetour) {
        suv.setPose(hoverPoint.lon, hoverPoint.lat, alt, yaw, pitch, 0);
        bike.setPosition(null, null);
      } else {
        bike.setPose(hoverPoint.lon, hoverPoint.lat, alt, yaw, pitch, 0);
        suv.setPosition(null, null);
      }
    } else {
      bicycleLayerRef.current?.setPosition(null, null);
      suvLayerRef.current?.setPosition(null, null);
    }
  }, [hoverPoint, route, profileInfo, hoverDM]);

  // Camera follow: keep the bike near the screen center while scrubbing.
  // Uses `easeTo` (not `flyTo`) so we don't zoom out/in between updates;
  // skips during fit-bounds settle and short-circuits sub-pixel moves.
  const lastFollowRef = useRef<{ lon: number; lat: number } | null>(null);
  useEffect(() => {
    if (!followBike) return;
    if (mapSettling) return;
    if (sliderScrubbingRef.current) return;
    if (!hoverPoint) return;
    const ml = mapRef.current?.getMap();
    if (!ml) return;
    const last = lastFollowRef.current;
    if (
      last &&
      Math.abs(last.lon - hoverPoint.lon) < 1e-6 &&
      Math.abs(last.lat - hoverPoint.lat) < 1e-6
    ) {
      return;
    }
    lastFollowRef.current = { lon: hoverPoint.lon, lat: hoverPoint.lat };
    ml.easeTo({
      center: [hoverPoint.lon, hoverPoint.lat],
      duration: 240,
      essential: true,
    });
  }, [hoverPoint, followBike, mapSettling]);

  const activeCyclists = useMemo(() => {
    if (!route || !profileInfo || hoverDM == null || !hoverPoint) return [];
    const idx = routeIndexAtDistance(profileInfo.profile, hoverDM);
    return route.cyclists.filter(
      (c) => idx >= c.startIndex && idx <= c.endIndex,
    );
  }, [route, profileInfo, hoverDM, hoverPoint]);

  useEffect(() => {
    if (!route) setMapSettling(false);
  }, [route]);

  useLayoutEffect(() => {
    if (!route) return;
    const map = mapRef.current?.getMap();
    if (!map) return;

    setMapSettling(true);
    // Reset bounds while we animate to the new route.
    // We'll clamp to the new view once the camera settles.
    try {
      map.setMaxBounds(null);
    } catch {
      // ignore
    }
    let b = boundsFor(route.points);
    for (const w of route.bubbles) {
      b = {
        minLon: Math.min(b.minLon, w.lon),
        minLat: Math.min(b.minLat, w.lat),
        maxLon: Math.max(b.maxLon, w.lon),
        maxLat: Math.max(b.maxLat, w.lat),
      };
    }
    try {
      map.fitBounds(
        [
          [b.minLon, b.minLat],
          [b.maxLon, b.maxLat],
        ],
        { padding: 72, duration: FIT_BOUNDS_MS, maxZoom: 15 },
      );
    } catch {
      setMapSettling(false);
      return;
    }

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      // After switching routes, lock panning to the current viewport.
      // This matches the "nice framing" you see immediately after the route change.
      try {
        map.setMaxBounds(map.getBounds());
      } catch {
        // ignore
      }
      window.clearTimeout(safetyTimer);
      map.off("moveend", onMoveEnd);
      map.off("idle", onIdle);
      setMapSettling(false);
    };

    // `idle` can fire while the camera is still animating; `moveend` is a more
    // reliable "view is final" signal for setting max bounds.
    const onMoveEnd = () => finish();
    const onIdle = () => finish();
    map.once("moveend", onMoveEnd);
    map.once("idle", onIdle);
    const safetyTimer = window.setTimeout(finish, MAP_SETTLE_SAFETY_MS);

    return () => {
      finished = true;
      window.clearTimeout(safetyTimer);
      map.off("moveend", onMoveEnd);
      map.off("idle", onIdle);
    };
  }, [route]);

  const awaitingRouteOrMap = (route === null && error === null) || mapSettling;

  // const onPickFile = useCallback(async (file: File) => {
  //   setError(null);
  //   setRoute(null);
  //   setHoverDM(null);
  //   try {
  //     const text = await file.text();
  //     const parsed = parseRouteFile(file.name, text);
  //     setRoute(finalizeRoute(parsed));
  //   } catch (e: unknown) {
  //     setError(e instanceof Error ? e.message : "Failed to parse file.");
  //     setMapSettling(false);
  //   }
  // }, []);

  const { lineColorExpr, selectedLineColorExpr } = useMemo(() => {
    if (!profileInfo)
      return { lineColorExpr: null, selectedLineColorExpr: null };
    const base = buildRouteLineColorExpression(
      profileInfo.minEle,
      profileInfo.maxEle,
    );
    return {
      lineColorExpr: base,
      selectedLineColorExpr: selectedRouteLineColorExpr(
        base as maplibregl.ExpressionSpecification,
      ),
    };
  }, [profileInfo]);

  return (
    <div className="route3d">
      <div className="route3d__topbar">
        <div className="route3d__topbarMain">
          <div className="route3d__title">Cyclethon</div>
          <CircleButtonDropdown<number>
            caption=""
            ariaLabel="Select cyclethon"
            triggerTitle="Select cyclethon"
            value={activeCyclethon}
            placeholder="?"
            options={CYCLETHONS.map((c, index) => ({
              value: index,
              label: c.label ?? `${index + 1}`,
            }))}
            onChange={(index) => {
              setActiveCyclethon(index);
              setActiveRouteKind("day");
              setActiveDayIndex((prev) =>
                Math.max(
                  0,
                  Math.min(prev, CYCLETHONS[index].routes.length - 1),
                ),
              );
              setSelectedEventIdx(null);
            }}
          />
          {activeCyclethon !== null ? (
            <>
              <div className="vertical-line" aria-hidden />
              <CircleButtonDropdown<DaySelection>
                caption="Day"
                ariaLabel="Select day or all route"
                triggerTitle="Select day or all route"
                value={
                  activeRouteKind === "all"
                    ? ("all" as DaySelection)
                    : activeDayIndex
                }
                options={
                  [
                    { value: "all", label: "All" },
                    ...CYCLETHONS[activeCyclethon].routes.map((_, index) => ({
                      value: index as DaySelection,
                      label: `${index + 1}`,
                    })),
                  ] as CircleButtonOption<DaySelection>[]
                }
                onChange={(v) => {
                  if (v === "all") {
                    void loadRoute(activeCyclethon, { kind: "all" });
                  } else {
                    void loadRoute(activeCyclethon, {
                      kind: "day",
                      dayIndex: v,
                    });
                  }
                }}
              />
            </>
          ) : null}
          <button
            type="button"
            className={`font-bebas route3d__Btn${itineraryOpen ? " route3d__Btn--active" : ""} `}
            onClick={() => setItineraryOpen((v) => !v)}
            title="Toggle itinerary drawer"
            disabled={!itineraryEnabled}
          >
            Itinerary
          </button>
          <button
            type="button"
            className={`font-bebas route3d__Btn${followBike ? " route3d__Btn--active" : ""} `}
            onClick={() => setFollowBike((v) => !v)}
            title={followBike ? "Stop following bike" : "Follow bike"}
            aria-pressed={followBike}
          >
            Follow
          </button>
          {/* <label className="route3d__file">
            <input
              type="file"
              accept=".json,.gpx,application/json,application/gpx+xml,text/xml,application/xml"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onPickFile(f);
                e.currentTarget.value = "";
              }}
            />
            Load file…
          </label> */}
          <a
            href={route?.youtube ?? itineraryDay?.youtube ?? ""}
            target="_blank"
            rel="noopener noreferrer"
          >
            Youtube
          </a>
        </div>
        {route && route.people.length > 0 ? (
          <div className="route3d__peopleBar">
            <span className="route3d__peopleBarLabel" id="route-people-heading">
              People
            </span>
            <ul
              className="route3d__peopleList"
              aria-labelledby="route-people-heading"
            >
              {route.people.map((p, i) => (
                <li key={`${p.name}-${i}`} className="route3d__peopleItem">
                  <span className="route3d__peopleName">{p.name}</span>
                  {p.role ? (
                    <span className="route3d__peopleRole">{p.role}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      {error && <div className="route3d__error">{error}</div>}

      <div className="route3d__stage">
        <div className="route3d__map" aria-busy={awaitingRouteOrMap}>
          <MapGL
            ref={mapRef}
            mapLib={maplibregl}
            mapStyle={MAP_STYLE}
            initialViewState={INITIAL_VIEW}
            style={{ width: "100%", height: "100%" }}
            onLoad={() => {
              ensureBicycleLayer();
              ensureSuvLayer();
              const z = mapRef.current?.getZoom?.();
              if (typeof z === "number" && Number.isFinite(z)) {
                applyVehicleHighZoomScale(z);
              }
            }}
            onZoomEnd={(e) => {
              console.log("onZoomEnd", e.viewState.zoom);
              applyVehicleHighZoomScale(e.viewState.zoom);
            }}
            dragRotate
            pitchWithRotate
            maxPitch={85}
          >
            <NavigationControl visualizePitch position="top-right" />

            {segmentsGeo && lineColorExpr && (
              <Source id="route-segments" type="geojson" data={segmentsGeo}>
                <Layer
                  id="route-line"
                  type="line"
                  paint={{
                    "line-color":
                      lineColorExpr as maplibregl.ExpressionSpecification,
                    "line-width": 7,
                    "line-opacity": 1,
                    "line-dasharray": [10, 2.4],
                  }}
                  layout={{
                    "line-cap": "round",
                    "line-join": "round",
                  }}
                />
              </Source>
            )}

            {selectedSegmentsGeo && selectedLineColorExpr && (
              <Source
                id="route-selected"
                type="geojson"
                data={selectedSegmentsGeo}
              >
                <Layer
                  id="route-selected-line"
                  type="line"
                  paint={{
                    "line-color":
                      selectedLineColorExpr as maplibregl.ExpressionSpecification,
                    "line-width": 12,
                    "line-opacity": 1,
                  }}
                  layout={{
                    "line-cap": "round",
                    "line-join": "round",
                  }}
                />
              </Source>
            )}

            {endsGeo && (
              <Source id="route-ends" type="geojson" data={endsGeo}>
                <Layer
                  id="route-endpoints"
                  type="circle"
                  paint={{
                    "circle-radius": 1,
                    "circle-color": [
                      "match",
                      ["get", "kind"],
                      "start",
                      "#34c759",
                      "end",
                      "#0a84ff",
                      "#888888",
                    ],
                    "circle-stroke-width": 2,
                    "circle-stroke-color": "#0b0b0b",
                  }}
                />
              </Source>
            )}

            {hoverPoint && activeCyclists.length > 0 && (
              <Marker
                longitude={hoverPoint.lon}
                latitude={hoverPoint.lat}
                anchor="right"
                offset={[-20, 20]}
              >
                <div className="route3d__cyclistBadges">
                  {activeCyclists.map((c) =>
                    c.image ? (
                      <div
                        key={c.alias}
                        className="route3d__cyclistBadge"
                        title={c.alias}
                      >
                        <img
                          src={c.image}
                          alt={c.alias}
                          className="route3d__cyclistBadgeImg"
                        />
                      </div>
                    ) : (
                      <div
                        key={c.alias}
                        className="route3d__cyclistBadge route3d__cyclistBadge--circle"
                        title={c.alias}
                      >
                        <span className="route3d__cyclistBadgeInitial">
                          {c.alias[0]}
                        </span>
                      </div>
                    ),
                  )}
                </div>
              </Marker>
            )}

            {route?.bubbles.map((b, i) => (
              <BubbleMarker
                key={`${b.name}-${i}`}
                lon={b.lon}
                lat={b.lat}
                displayName={b.label ?? b.name}
                timestamp={b.timestamp}
                isSelected={
                  selectedStopKey != null &&
                  normalizeLoose(b.label ?? b.name) === selectedStopKey
                }
                onSelect={selectStopFromBubble}
              />
            ))}
          </MapGL>
          {awaitingRouteOrMap ? (
            <div className="route3d__loadingOverlay" aria-live="polite">
              <div className="route3d__loadingCard">
                <div className="route3d__loadingSpinner" aria-hidden />
                <p className="route3d__loadingText">
                  {route === null && error === null
                    ? "Loading route…"
                    : "Updating map…"}
                </p>
              </div>
            </div>
          ) : null}
        </div>

        {itineraryOpen ? (
          <aside className="route3d__drawer" aria-label="Itinerary">
            <div className="route3d__drawerHeader">
              <div className="route3d__drawerTitle">
                {itineraryDay
                  ? `Day ${itineraryDay.day} Itinerary`
                  : "Itinerary"}
              </div>
              <div className="route3d__drawerControls">
                <button
                  type="button"
                  className={`route3d__drawerTab${activeEventType === "stop" ? " route3d__drawerTab--active" : ""}`}
                  onClick={() => setActiveEventType("stop")}
                >
                  Stops
                </button>
                <button
                  type="button"
                  className={`route3d__drawerTab${activeEventType === "all" ? " route3d__drawerTab--active" : ""}`}
                  onClick={() => setActiveEventType("all")}
                >
                  All
                </button>
              </div>
            </div>

            <div className="route3d__drawerBody">
              {itineraryEvents.length === 0 ? (
                <div className="route3d__drawerEmpty">
                  No itinerary events loaded for this day.
                </div>
              ) : (
                <ul className="route3d__drawerList">
                  {itineraryEvents.map(({ e, originalIndex }) => {
                    const url = route?.youtube ?? itineraryDay?.youtube ?? null;
                    const youtubeHref = url
                      ? youtubeLinkAtSeconds(url, e.seconds)
                      : null;
                    const isSelected = selectedEventIdx === originalIndex;
                    const frameSrc = itineraryFrameSrc(e.frame);
                    return (
                      <li
                        key={`${e.timestamp}-${originalIndex}`}
                        className={`route3d__drawerItem${isSelected ? " route3d__drawerItem--selected" : ""}`}
                        ref={setItineraryItemRef(originalIndex)}
                      >
                        {frameSrc && youtubeHref ? (
                          <a
                            href={youtubeHref}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <img
                              className="route3d__drawerThumb"
                              src={frameSrc}
                              alt=""
                              loading="lazy"
                              decoding="async"
                            />
                          </a>
                        ) : frameSrc ? (
                          <img
                            className="route3d__drawerThumb"
                            src={frameSrc}
                            alt=""
                            loading="lazy"
                            decoding="async"
                          />
                        ) : null}
                        <div className="route3d__drawerItemMain">
                          {youtubeHref ? (
                            e.type === "cycling" ? (
                              <div
                                className={`route3d__drawerLinkCycling`}
                                onClick={() =>
                                  setSelectedEventIdx(originalIndex)
                                }
                                title="Highlight cycling segment"
                                role="button"
                                tabIndex={0}
                                onKeyDown={(ev) => {
                                  if (ev.key === "Enter" || ev.key === " ")
                                    setSelectedEventIdx(originalIndex);
                                }}
                              >
                                <span className="route3d__drawerTime">
                                  {e.timestamp}
                                </span>
                                <span>--- Cycling {e.distanceKm}km ---</span>
                                <a
                                  href={""}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={`Open at map location otherwise lat, lon`}
                                >
                                  {MAP_ICON}
                                </a>
                              </div>
                            ) : (
                              <div
                                className={`route3d__drawerLink`}
                                title={`Open at ${e.timestamp}`}
                                onClick={() =>
                                  setSelectedEventIdx(originalIndex)
                                }
                              >
                                <span className="route3d__drawerTime">
                                  {e.timestamp}
                                </span>
                                <span className="route3d__drawerLabel">
                                  {e.label}
                                </span>
                                <a
                                  href={""}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                  }}
                                  title={`Open at map location otherwise lat, lon`}
                                >
                                  {MAP_ICON}
                                </a>
                              </div>
                            )
                          ) : (
                            <div className="route3d__drawerLink route3d__drawerLink--disabled">
                              <span className="route3d__drawerTime">
                                {e.timestamp}
                              </span>
                              <span className="route3d__drawerLabel">
                                {e.label}
                              </span>
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </aside>
        ) : null}

        <a.div
          className={`route3d__profile${elevationProfileOpen ? " route3d__profile--open" : ""}`}
          onClick={() => setElevationProfileOpen(!elevationProfileOpen)}
          style={{
            opacity: elevationProps.opacity,
            maxWidth: elevationProps.maxWidth,
            width: elevationProps.width,
          }}
        >
          <div className={`route3d__profileHeader`}>
            {profileInfo
              ? `${formatKm(profileInfo.totalDistM)}${profileInfo.totalPolyM > profileInfo.totalDistM + 100 ? ` (${formatKm(profileInfo.totalPolyM)} incl. detour)` : ""} | ${formatM(profileInfo.minEle)} - ${formatM(profileInfo.maxEle)}`
              : "Load a route to see stats"}
            <svg fill="#000000" width="24px" height="24px" viewBox="0 0 24 24">
              <rect
                width="24"
                height="24"
                transform="rotate(180 12 12)"
                opacity="0"
              />
              <path d="M18 7.05a1 1 0 0 0-1-1L9 6a1 1 0 0 0 0 2h5.56l-8.27 8.29a1 1 0 0 0 0 1.42 1 1 0 0 0 1.42 0L16 9.42V15a1 1 0 0 0 1 1 1 1 0 0 0 1-1z" />
            </svg>
          </div>
          <a.div
            className="route3d__profileBody"
            style={{
              height: elevationProps.bodyHeight,
              opacity: elevationProps.bodyOpacity,
              transform: elevationProps.bodyY.to((y) => `translateY(${y}px)`),
              pointerEvents: elevationProfileOpen ? "auto" : "none",
            }}
          >
            <div>
              {profileInfo ? (
                <ElevationProfile
                  profile={profileInfo.profile}
                  minEle={profileInfo.minEle}
                  maxEle={profileInfo.maxEle}
                  totalDistM={profileInfo.totalDistM}
                  hoverDM={
                    hoverDM != null
                      ? polyMToRouteM(profileInfo.profile, hoverDM)
                      : null
                  }
                  waypointMarkers={waypointMarkers}
                />
              ) : null}
            </div>
          </a.div>
        </a.div>

        {activeRouteKind !== "all" && (
          <div className="route3d__slider">
            {profileInfo && profileInfo.totalPolyM > 0 && (
              <div className="route3d__profileSliderRow">
                {timeSliderEnabled && timeWarp ? (
                  <TrackSlider
                    min={0}
                    max={timeWarp.totalWarp}
                    value={timeWarp.warpAtSeconds(hoverSeconds)}
                    displayValue={hoverSeconds}
                    formatDisplayValue={formatHms}
                    onScrubChange={(scrubbing) => {
                      sliderScrubbingRef.current = scrubbing;
                    }}
                    onChange={(w) => {
                      const s = timeWarp.secondsAtWarp(w);
                      setHoverSeconds(s);
                      scheduleHoverDm(polyMAtSeconds(s), true);
                    }}
                    stops={warpedStops.stops}
                    stopLabels={warpedStops.labels}
                    snapThreshold={Math.max(2, timeWarp.totalWarp * 0.01)}
                    zoom={1.2}
                    trackLengthPx={1024}
                    unit=""
                  />
                ) : (
                  <TrackSlider
                    min={0}
                    max={profileInfo.totalPolyM / 1000}
                    value={(hoverDM ?? 0) / 1000}
                    displayValue={
                      hoverDM != null
                        ? polyMToRouteM(profileInfo.profile, hoverDM) / 1000
                        : 0
                    }
                    onScrubChange={(scrubbing) => {
                      sliderScrubbingRef.current = scrubbing;
                    }}
                    onChange={(km) => scheduleHoverDm(km * 1000)}
                    stops={itineraryStops.stopsKm}
                    stopLabels={itineraryStops.stopLabelsKm}
                    zoom={1.2}
                    unit={"km"}
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
