import type { RoutePoint } from "./parsers";

type GeoJsonLine = {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    properties: Record<string, unknown>;
    geometry: { type: "LineString"; coordinates: number[][] };
  }>;
};

type GeoJsonPoint = {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    properties: Record<string, unknown>;
    geometry: { type: "Point"; coordinates: number[] };
  }>;
};

/** One LineString per segment so `line-color` can use property `ele` (segment midpoint elevation). */
export function routeSegmentsGeoJson(points: RoutePoint[]): GeoJsonLine {
  const features: GeoJsonLine["features"] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const ele = ((a.ele ?? 0) + (b.ele ?? 0)) / 2;
    const pointType =
      a.pointType === "detour" || b.pointType === "detour"
        ? "detour"
        : a.pointType === "drive" || b.pointType === "drive"
          ? "drive"
          : (a.pointType ?? b.pointType ?? "main");
    features.push({
      type: "Feature",
      properties: { ele, pointType },
      geometry: {
        type: "LineString",
        coordinates: [
          [a.lon, a.lat],
          [b.lon, b.lat],
        ],
      },
    });
  }
  return { type: "FeatureCollection", features };
}

export function endpointsGeoJson(points: RoutePoint[]): GeoJsonPoint {
  if (points.length < 2) return { type: "FeatureCollection", features: [] };
  const start = points[0];
  const end = points[points.length - 1];
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { kind: "start" },
        geometry: { type: "Point", coordinates: [start.lon, start.lat] },
      },
      {
        type: "Feature",
        properties: { kind: "end" },
        geometry: { type: "Point", coordinates: [end.lon, end.lat] },
      },
    ],
  };
}

export function hoverPointGeoJson(point: RoutePoint | null): GeoJsonPoint {
  if (!point) return { type: "FeatureCollection", features: [] };
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Point", coordinates: [point.lon, point.lat] },
      },
    ],
  };
}
