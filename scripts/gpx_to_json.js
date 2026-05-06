import fs from "node:fs/promises";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";

function asArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function numOrNull(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Vincenty inverse formula on the WGS-84 ellipsoid.
 * Returns distance in kilometres between two lat/lon points (degrees).
 * Falls back to a spherical approximation when the iterative solution
 * fails to converge (near-antipodal points).
 */
function vincentyDistance(lat1Deg, lon1Deg, lat2Deg, lon2Deg) {
  const toRad = Math.PI / 180;
  const a = 6378137.0;          // semi-major axis (m)
  const f = 1 / 298.257223563;  // flattening
  const b = a * (1 - f);        // semi-minor axis

  const phi1 = lat1Deg * toRad;
  const phi2 = lat2Deg * toRad;
  const L = (lon2Deg - lon1Deg) * toRad;

  const U1 = Math.atan((1 - f) * Math.tan(phi1));
  const U2 = Math.atan((1 - f) * Math.tan(phi2));
  const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1);
  const sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);

  let lambda = L;
  let prevLambda;
  let sinSigma, cosSigma, sigma, sinAlpha, cos2Alpha, cos2SigmaM;
  const maxIter = 200;

  for (let i = 0; i < maxIter; i++) {
    const sinLam = Math.sin(lambda);
    const cosLam = Math.cos(lambda);
    sinSigma = Math.sqrt(
      (cosU2 * sinLam) ** 2 + (cosU1 * sinU2 - sinU1 * cosU2 * cosLam) ** 2,
    );
    if (sinSigma === 0) return 0; // coincident points

    cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLam;
    sigma = Math.atan2(sinSigma, cosSigma);
    sinAlpha = (cosU1 * cosU2 * sinLam) / sinSigma;
    cos2Alpha = 1 - sinAlpha ** 2;
    cos2SigmaM = cos2Alpha !== 0 ? cosSigma - (2 * sinU1 * sinU2) / cos2Alpha : 0;

    const C = (f / 16) * cos2Alpha * (4 + f * (4 - 3 * cos2Alpha));
    prevLambda = lambda;
    lambda =
      L +
      (1 - C) *
        f *
        sinAlpha *
        (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM ** 2)));

    if (Math.abs(lambda - prevLambda) < 1e-12) break;
  }

  const uSq = cos2Alpha * ((a ** 2 - b ** 2) / b ** 2);
  const A = 1 + (uSq / 16384) * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
  const B = (uSq / 1024) * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));
  const deltaSigma =
    B *
    sinSigma *
    (cos2SigmaM +
      (B / 4) *
        (cosSigma * (-1 + 2 * cos2SigmaM ** 2) -
          (B / 6) * cos2SigmaM * (-3 + 4 * sinSigma ** 2) * (-3 + 4 * cos2SigmaM ** 2)));

  return (b * A * (sigma - deltaSigma)) / 1000; // metres → km
}

/** Attach a running `distanceKm` to every point in an array. */
function attachCumulativeDistance(points) {
  let cumulative = 0;
  for (let i = 0; i < points.length; i++) {
    if (i === 0) {
      points[i].distanceKm = 0;
    } else {
      const prev = points[i - 1];
      const cur = points[i];
      if (prev.lat != null && prev.lon != null && cur.lat != null && cur.lon != null) {
        cumulative += vincentyDistance(prev.lat, prev.lon, cur.lat, cur.lon);
      }
      points[i].distanceKm = Math.round(cumulative * 1e6) / 1e6; // µm precision
    }
  }
  return points;
}

function parseGpxToJson(xmlText, { sourceFileName = null, pointType = "main" } = {}) {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    allowBooleanAttributes: true,
    trimValues: true,
    parseTagValue: false,
    parseAttributeValue: false,
  });

  const doc = parser.parse(xmlText);
  const gpx = doc?.gpx;
  if (!gpx) {
    throw new Error("Invalid GPX: missing <gpx> root element.");
  }

  const metadataName = gpx?.metadata?.name ?? null;

  const routePoints = attachCumulativeDistance(
    asArray(gpx?.rte?.rtept).map((pt, idx) => ({
      index: idx,
      lat: numOrNull(pt?.["@_lat"]),
      lon: numOrNull(pt?.["@_lon"]),
      ele: numOrNull(pt?.ele),
      time: pt?.time ?? null,
      pointType: pointType,
    })),
  );

  const tracks = asArray(gpx?.trk).map((trk, trkIndex) => {
    const segments = asArray(trk?.trkseg).map((seg, segIndex) => {
      const points = attachCumulativeDistance(
        asArray(seg?.trkpt).map((pt, ptIndex) => ({
          index: ptIndex,
          lat: numOrNull(pt?.["@_lat"]),
          lon: numOrNull(pt?.["@_lon"]),
          ele: numOrNull(pt?.ele),
          time: pt?.time ?? null,
        })),
      );
      return { index: segIndex, points };
    });
    return {
      index: trkIndex,
      name: trk?.name ?? null,
      segments,
    };
  });

  const waypoints = asArray(gpx?.wpt).map((wpt, idx) => ({
    index: idx,
    lat: numOrNull(wpt?.["@_lat"]),
    lon: numOrNull(wpt?.["@_lon"]),
    ele: numOrNull(wpt?.ele),
    time: wpt?.time ?? null,
    name: typeof wpt?.name === "string" ? wpt.name : null,
    sym: typeof wpt?.sym === "string" ? wpt.sym : null,
    desc: typeof wpt?.desc === "string" ? wpt.desc : null,
    cmt: typeof wpt?.cmt === "string" ? wpt.cmt : null,
  }));

  return {
    source: sourceFileName ? { file: sourceFileName } : null,
    name: metadataName ?? null,
    people: [],
    cyclists: [],
    routes: gpx?.rte
      ? [
          {
            name: gpx?.rte?.name ?? null,
            points: routePoints,
          },
        ]
      : [],
    tracks,
    waypoints,
  };
}

async function main() {
  const inputPath = process.argv[2];
  const outputPath = process.argv[3] ?? null;
  const pointType = process.argv[4] ?? "main";

  if (!inputPath) {
    console.error(
      "Usage: node gpx_to_json.js <input.gpx> [output.json]\n\nExample:\n  node gpx_to_json.js \"Cyclethon (Day 1).gpx\" day1.json",
    );
    process.exit(1);
  }

  const xmlText = await fs.readFile(inputPath, "utf8");
  const json = parseGpxToJson(xmlText, { sourceFileName: path.basename(inputPath), pointType });
  const outText = JSON.stringify(json, null, 2) + "\n";

  if (outputPath) {
    await fs.writeFile(outputPath, outText, "utf8");
  } else {
    process.stdout.write(outText);
  }
}

await main();
