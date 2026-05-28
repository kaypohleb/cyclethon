import { XMLParser } from "fast-xml-parser";

export type RoutePoint = {
  pointType: string;
  lat: number;
  lon: number;
  ele: number | null;
  time: string | null;
};

/** Map caption bubble for a waypoint (lat/lon + label + enrichment). */
export type RouteNameBubble = {
  name: string;
  lat: number;
  lon: number;
  routePointIndex: number | null;
  timestamp: string | null;
  seconds: number | null;
  label: string | null;
};

export type RoutePerson = {
  name: string | null;
  alias: string;
  role: string | null;
  image: string | null;
};

export type RouteCyclist = {
  alias: string;
  startIndex: number;
  endIndex: number;
  image: string | null;
  name: string | null;
};

export type LoadedRoute = {
  name: string | null;
  youtube: string | null;
  points: RoutePoint[];
  people: RoutePerson[];
  cyclists: RouteCyclist[];
  bubbles: RouteNameBubble[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function numOrNull(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function extractPoint(pt: Record<string, unknown>): RoutePoint | null {
  const lat = Number(pt["@_lat"]);
  const lon = Number(pt["@_lon"]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    pointType: typeof pt.pointType === "string" ? pt.pointType : "main",
    lat,
    lon,
    ele: numOrNull(pt.ele),
    time: typeof pt.time === "string" ? pt.time : null,
  };
}

function parseCyclistsFromDayJson(obj: Record<string, unknown>): RouteCyclist[] {
  const raw = Array.isArray(obj.cyclists) ? (obj.cyclists as unknown[]) : [];
  return raw
    .map((cUnknown) => {
      const c = isRecord(cUnknown) ? cUnknown : {};
      const alias = typeof c.alias === "string" ? c.alias : null;
      if (!alias) return null;
      // Accept both camelCase variants used across JSON files
      const startIndex =
        numOrNull(c.startIndex) ?? numOrNull(c.startIdx) ?? 0;
      const endIndex =
        numOrNull(c.endIndex) ?? numOrNull(c.endIdx) ?? 0;
      const image = typeof c.image === "string" ? c.image : null;
      const name = typeof c.name === "string" ? c.name : null;
      return { alias, startIndex, endIndex, image, name };
    })
    .filter((c): c is RouteCyclist => c !== null);
}

function parsePeopleFromDayJson(obj: Record<string, unknown>): RoutePerson[] {
  const peopleRaw = Array.isArray(obj.people) ? (obj.people as unknown[]) : [];
  return peopleRaw
    .map((pUnknown) => {
      const p = isRecord(pUnknown) ? pUnknown : {};
      const name = typeof p.name === "string" ? p.name : null;
      const alias =
        (typeof p.alias === "string" ? p.alias : null) ??
        (typeof p.name === "string"
          ? p.name.toLowerCase().replace(/\s+/g, "_")
          : null);
      if (!alias) return null;
      const role = typeof p.role === "string" ? p.role : null;
      const image = typeof p.image === "string" ? p.image : null;
      return { name, alias, role, image };
    })
    .filter((p): p is RoutePerson => p !== null);
}

/** Root-level `waypoints` from day JSON (GPX-derived + itinerary enrichment). */
function parseWaypointBubbles(obj: Record<string, unknown>): RouteNameBubble[] {
  const raw = Array.isArray(obj.waypoints) ? (obj.waypoints as unknown[]) : [];
  return raw
    .map((wUnknown) => {
      const w = isRecord(wUnknown) ? wUnknown : {};
      const lat = numOrNull(w.lat);
      const lon = numOrNull(w.lon);
      const name = typeof w.name === "string" ? w.name.trim() : "";
      if (lat == null || lon == null || !name) return null;
      return {
        name,
        lat,
        lon,
        routePointIndex: typeof w.routePointIndex === "number" ? w.routePointIndex : null,
        timestamp: typeof w.timestamp === "string" ? w.timestamp : null,
        seconds: typeof w.seconds === "number" ? w.seconds : null,
        label: typeof w.label === "string" ? w.label : null,
      };
    })
    .filter((b): b is RouteNameBubble => b !== null);
}

export function parseDayJson(text: string): LoadedRoute {
  const objUnknown: unknown = JSON.parse(text);
  const obj = isRecord(objUnknown) ? objUnknown : {};
  const routes = Array.isArray(obj.routes) ? (obj.routes as unknown[]) : [];
  const route = isRecord(routes[0]) ? (routes[0] as Record<string, unknown>) : null;
  const pointsRaw = route && Array.isArray(route.points) ? (route.points as unknown[]) : [];

  const mapped = pointsRaw.map((pUnknown) => {
    const p = isRecord(pUnknown) ? pUnknown : {};
    return {
      pointType: typeof p.pointType === "string" ? p.pointType : "main",
      lat: numOrNull(p.lat),
      lon: numOrNull(p.lon),
      ele: numOrNull(p.ele),
      time: typeof p.time === "string" ? p.time : null,
    };
  });

  const points = mapped
    .filter((p) => typeof p.lat === "number" && typeof p.lon === "number")
    .map((p) => ({ pointType: p.pointType as string, lat: p.lat as number, lon: p.lon as number, ele: p.ele, time: p.time }));

  const people = parsePeopleFromDayJson(obj);
  const cyclists = parseCyclistsFromDayJson(obj);
  const bubbles = parseWaypointBubbles(obj);

  return {
    name:
      (typeof route?.name === "string" ? route.name : null) ??
      (typeof obj.name === "string" ? obj.name : null),
    youtube: typeof obj.youtube === "string" ? obj.youtube : null,
    points,
    people,
    cyclists,
    bubbles,
  };
}

function waypointLabelFromGpxName(wname: unknown): string {
  if (typeof wname === "string") {
    const t = wname.trim();
    return t || "Waypoint";
  }
  if (isRecord(wname) && typeof wname["#text"] === "string") {
    const t = String(wname["#text"]).trim();
    return t || "Waypoint";
  }
  return "Waypoint";
}

function parseGpxWaypointBubbles(gpx: Record<string, unknown>): RouteNameBubble[] {
  return asArray(gpx.wpt as unknown)
    .map((wUnknown) => {
      const w = isRecord(wUnknown) ? wUnknown : null;
      if (!w) return null;
      const pt = extractPoint(w as Record<string, unknown>);
      if (!pt) return null;
      const bubble: RouteNameBubble = {
        name: waypointLabelFromGpxName(w.name),
        lat: pt.lat,
        lon: pt.lon,
        routePointIndex: null,
        timestamp: null,
        seconds: null,
        label: null,
      };
      return bubble;
    })
    .filter((b): b is RouteNameBubble => b !== null);
}

export function parseGpx(text: string): LoadedRoute {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    allowBooleanAttributes: true,
    trimValues: true,
    parseTagValue: false,
    parseAttributeValue: false,
  });

  const parsed = parser.parse(text);
  const doc = isRecord(parsed) ? (parsed as Record<string, unknown>) : {};
  const gpx = isRecord(doc.gpx) ? (doc.gpx as Record<string, unknown>) : null;
  if (!gpx) throw new Error("Invalid GPX: missing <gpx> root element.");

  const metadata = isRecord(gpx.metadata) ? (gpx.metadata as Record<string, unknown>) : null;
  const metadataName = typeof metadata?.name === "string" ? metadata.name : null;

  // Try <rte> / <rtept> first
  const rte = isRecord(gpx.rte) ? (gpx.rte as Record<string, unknown>) : null;
  const rteName = (typeof rte?.name === "string" ? rte.name : null) ?? metadataName ?? null;
  const rtePoints = asArray(rte?.rtept as unknown)
    .map((pt) => (isRecord(pt) ? extractPoint(pt as Record<string, unknown>) : null))
    .filter((p): p is RoutePoint => p !== null);

  if (rtePoints.length) {
    return { name: rteName, youtube: null, points: rtePoints, people: [], cyclists: [], bubbles: parseGpxWaypointBubbles(gpx) };
  }

  // Fallback: first <trk> / <trkseg> / <trkpt>
  const trk = asArray(gpx.trk as unknown)[0];
  const trkRec = isRecord(trk) ? (trk as Record<string, unknown>) : null;
  const seg = asArray(trkRec?.trkseg as unknown)[0];
  const segRec = isRecord(seg) ? (seg as Record<string, unknown>) : null;
  const trkPoints = asArray(segRec?.trkpt as unknown)
    .map((pt) => (isRecord(pt) ? extractPoint(pt as Record<string, unknown>) : null))
    .filter((p): p is RoutePoint => p !== null);

  const trkName = trkRec && typeof trkRec.name === "string" ? trkRec.name : null;
  if (trkPoints.length) {
    return {
      name: trkName ?? metadataName ?? null,
      youtube: null,
      points: trkPoints,
      people: [],
      cyclists: [],
      bubbles: parseGpxWaypointBubbles(gpx),
    };
  }

  throw new Error("No route points found in GPX (expected <rtept> or <trkpt>).");
}

export function parseRouteFile(fileName: string, text: string): LoadedRoute {
  return fileName.toLowerCase().endsWith(".gpx") ? parseGpx(text) : parseDayJson(text);
}
