import type { RoutePoint } from "./parsers";

export type ProfilePoint = {
  /** Route distance in meters, excluding detour segments. */
  dM: number;
  /** Full polyline distance in meters, including detour segments. */
  polyM: number;
  eleM: number;
};

export type ProfileInfo = {
  profile: ProfilePoint[];
  minEle: number;
  maxEle: number;
  /** Route-only distance (excludes detour). */
  totalDistM: number;
  /** Full polyline distance (includes detour). */
  totalPolyM: number;
};

export function clamp01(x: number) {
  return Math.max(0, Math.min(1, x));
}

export function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

export function haversineMeters(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const s1 = Math.sin(dLat / 2);
  const s2 = Math.sin(dLon / 2);
  const h = s1 * s1 + Math.cos(lat1) * Math.cos(lat2) * s2 * s2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function boundsFor(points: RoutePoint[]) {
  let minLon = Infinity,
    minLat = Infinity,
    maxLon = -Infinity,
    maxLat = -Infinity;
  for (const p of points) {
    minLon = Math.min(minLon, p.lon);
    minLat = Math.min(minLat, p.lat);
    maxLon = Math.max(maxLon, p.lon);
    maxLat = Math.max(maxLat, p.lat);
  }
  return { minLon, minLat, maxLon, maxLat };
}

export function computeProfile(points: RoutePoint[]): ProfileInfo {
  let minEle = Infinity;
  let maxEle = -Infinity;
  let routeDist = 0;
  let polyDist = 0;
  const profile: ProfilePoint[] = [];

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const ele = p.ele ?? 0;
    const isDetour = p.pointType === "detour";
    const prevDetour = i > 0 && points[i - 1].pointType === "detour";
    if (i > 0) {
      const seg = haversineMeters(points[i - 1], p);
      polyDist += seg;
      if (!isDetour && !prevDetour) routeDist += seg;
    }
    if (!isDetour) {
      minEle = Math.min(minEle, ele);
      maxEle = Math.max(maxEle, ele);
    }
    profile.push({ dM: routeDist, polyM: polyDist, eleM: ele });
  }

  if (!Number.isFinite(minEle)) minEle = 0;
  if (!Number.isFinite(maxEle)) maxEle = 0;
  return { profile, minEle, maxEle, totalDistM: routeDist, totalPolyM: polyDist };
}

/** Fill null elevations by linear interpolation; if none exist, use distance-along-route as a pseudo elevation for coloring. */
export function withInterpolatedElevations(points: RoutePoint[]): RoutePoint[] {
  const n = points.length;
  if (n === 0) return points;

  const hasAny = points.some((p) => p.ele != null);
  if (!hasAny) {
    let dist = 0;
    const cum: number[] = points.map((p, i) => {
      if (i > 0) dist += haversineMeters(points[i - 1], p);
      return dist;
    });
    const maxD = cum[n - 1] || 1;
    return points.map((p, i) => ({ ...p, ele: (cum[i] / maxD) * 5000 }));
  }

  const raw = points.map((p) => p.ele);
  const filled = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    if (raw[i] != null) {
      filled[i] = raw[i] as number;
      continue;
    }
    let j = i - 1;
    while (j >= 0 && raw[j] == null) j--;
    let k = i + 1;
    while (k < n && raw[k] == null) k++;
    if (j < 0 && k >= n) filled[i] = 0;
    else if (j < 0) filled[i] = raw[k] as number;
    else if (k >= n) filled[i] = raw[j] as number;
    else filled[i] = (raw[j] as number) + ((raw[k] as number) - (raw[j] as number)) * ((i - j) / (k - j));
  }
  return points.map((p, i) => ({ ...p, ele: filled[i] }));
}

function rgb(r: number, g: number, b: number, a = 255): [number, number, number, number] {
  return [Math.round(r), Math.round(g), Math.round(b), Math.round(a)];
}

const ELEV_STOPS: Array<[number, [number, number, number]]> = [
  [0.0, [56, 110, 255]],
  [0.35, [65, 232, 255]],
  [0.6, [255, 232, 120]],
  [0.8, [255, 140, 90]],
  [1.0, [255, 80, 170]],
];

export function elevationColorRgb(elevationM: number, minM: number, maxM: number): [number, number, number] {
  const t = clamp01((elevationM - minM) / Math.max(1e-6, maxM - minM));
  for (let i = 0; i < ELEV_STOPS.length - 1; i++) {
    const [t0, c0] = ELEV_STOPS[i];
    const [t1, c1] = ELEV_STOPS[i + 1];
    if (t >= t0 && t <= t1) {
      const u = (t - t0) / Math.max(1e-6, t1 - t0);
      return [
        Math.round(lerp(c0[0], c1[0], u)),
        Math.round(lerp(c0[1], c1[1], u)),
        Math.round(lerp(c0[2], c1[2], u)),
      ];
    }
  }
  const last = ELEV_STOPS[ELEV_STOPS.length - 1][1];
  return [last[0], last[1], last[2]];
}

export function elevationColor(
  elevationM: number,
  minM: number,
  maxM: number,
): [number, number, number, number] {
  const [r, g, b] = elevationColorRgb(elevationM, minM, maxM);
  return rgb(r, g, b, 235);
}

/** Upper bound for elevation ramps (matches map line when min ≈ max). */
export function elevationRampMax(minEle: number, maxEle: number): number {
  return minEle >= maxEle ? minEle + 0.01 : maxEle;
}

export function elevationColorCssRgb(elevationM: number, minM: number, maxM: number): string {
  const [r, g, b] = elevationColorRgb(elevationM, minM, maxM);
  return `rgb(${r},${g},${b})`;
}

export function elevationColorCssRgba(elevationM: number, minM: number, maxM: number, a: number): string {
  const [r, g, b] = elevationColorRgb(elevationM, minM, maxM);
  return `rgba(${r},${g},${b},${a})`;
}

/** MapLibre `line-color` expression: interpolate by feature property `ele`. */
export function buildLineColorByElevationExpression(minEle: number, maxEle: number): unknown[] {
  const hi = elevationRampMax(minEle, maxEle);
  const span = Math.max(1e-3, hi - minEle);
  const steps = 10;
  const exp: unknown[] = ["interpolate", ["linear"], ["get", "ele"]];
  for (let s = 0; s <= steps; s++) {
    const el = minEle + (span * s) / steps;
    const [r, g, b] = elevationColorRgb(el, minEle, hi);
    exp.push(el, ["rgb", r, g, b]);
  }
  return exp;
}

/** Line color: black for drive, muted gray for detour, else elevation ramp. */
export function buildRouteLineColorExpression(minEle: number, maxEle: number): unknown[] {
  const elev = buildLineColorByElevationExpression(minEle, maxEle);
  return [
    "case",
    ["==", ["get", "pointType"], "drive"], ["rgb", 0, 0, 0],
    ["==", ["get", "pointType"], "detour"], ["rgb", 140, 140, 160],
    elev,
  ];
}

export function formatKm(meters: number) {
  return `${(meters / 1000).toFixed(1)} km`;
}

/**
 * Binary-search the profile array on `polyM` (full polyline distance including
 * detour) and return the index of the closest RoutePoint.
 * The profile index corresponds 1:1 with route.points index.
 */
export function routeIndexAtDistance(profile: ProfilePoint[], polyM: number): number {
  const n = profile.length;
  if (n === 0) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (profile[mid].polyM < polyM) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(profile[lo - 1].polyM - polyM) < Math.abs(profile[lo].polyM - polyM)) {
    return lo - 1;
  }
  return lo;
}

/** Convert a polyline distance (polyM) to route-only distance (dM). */
export function polyMToRouteM(profile: ProfilePoint[], polyM: number): number {
  const idx = routeIndexAtDistance(profile, polyM);
  return profile[idx]?.dM ?? 0;
}

export function formatM(meters: number) {
  return `${Math.round(meters)} m`;
}

/** Closest-point-on-segment parameter in equirectangular space (good for short GPX legs). */
function closestTOnSegmentEquirect(
  q: { lon: number; lat: number },
  a: { lon: number; lat: number },
  b: { lon: number; lat: number },
): number {
  const latRef = ((a.lat + b.lat) / 2) * (Math.PI / 180);
  const k = Math.cos(latRef);
  const ax = a.lon * k;
  const ay = a.lat;
  const bx = b.lon * k;
  const by = b.lat;
  const qx = q.lon * k;
  const qy = q.lat;
  const abx = bx - ax;
  const aby = by - ay;
  const apx = qx - ax;
  const apy = qy - ay;
  const ab2 = abx * abx + aby * aby;
  const t = ab2 < 1e-18 ? 0 : (apx * abx + apy * aby) / ab2;
  return clamp01(t);
}

/** Distance along the polyline (meters) to the closest point to `query` (piecewise linear lat/lon). */
export function distanceAlongRouteToClosestPointM(query: { lon: number; lat: number }, points: RoutePoint[]): number {
  if (points.length < 2) return 0;
  let cum = 0;
  let bestDist = Infinity;
  let bestD = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const segLen = haversineMeters(a, b);
    const t = closestTOnSegmentEquirect(query, a, b);
    const lat = lerp(a.lat, b.lat, t);
    const lon = lerp(a.lon, b.lon, t);
    const dist = haversineMeters(query, { lat, lon });
    if (dist < bestDist) {
      bestDist = dist;
      bestD = cum + t * segLen;
    }
    cum += segLen;
  }
  return bestD;
}

/** Point at `dM` meters along the route (interpolated lat/lon/ele between vertices). */
export function pointAtDistanceAlongRoute(
  points: RoutePoint[],
  dM: number,
  totalDistM: number,
): RoutePoint | null {
  if (points.length === 0) return null;
  if (points.length === 1) return points[0];
  const d = Math.max(0, Math.min(totalDistM, dM));
  let cum = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const segLen = haversineMeters(a, b);
    const nextCum = cum + segLen;
    if (d <= nextCum) {
      const t = segLen < 1e-9 ? 0 : clamp01((d - cum) / segLen);
      const eleA = a.ele ?? 0;
      const eleB = b.ele ?? 0;
      const pointType =
        a.pointType === "drive" || b.pointType === "drive"
          ? "drive"
          : a.pointType === "detour" || b.pointType === "detour"
            ? "detour"
            : "main";
      return {
        lat: lerp(a.lat, b.lat, t),
        lon: lerp(a.lon, b.lon, t),
        ele: lerp(eleA, eleB, t),
        time: null,
        pointType,
      };
    }
    cum = nextCum;
  }
  const end = points[points.length - 1];
  if (!end) return null;
  return {
    lat: end.lat,
    lon: end.lon,
    ele: end.ele ?? 0,
    time: null,
    pointType: end.pointType,
  };
}
