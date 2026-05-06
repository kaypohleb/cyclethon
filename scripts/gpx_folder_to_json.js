#!/usr/bin/env node

/**
 * gpx_folder_to_json.js
 *
 * Processes every .gpx file in a folder:
 *   1. Converts each file individually → <name>.json  (in an output subdir)
 *   2. Produces a single combined.json that stitches all routes end-to-end.
 *
 * At the junction between consecutive files the script detects overlapping
 * start/end points (within a configurable threshold), deduplicates them, and
 * promotes the junction point to a waypoint.
 *
 * Usage:
 *   node gpx_folder_to_json.js <inputFolder> [outputFolder] [--threshold=50] [--itinerary=path]
 *
 * The threshold (metres) controls how close two points must be to count as
 * "the same place".  Default is 50 m.
 *
 * When --itinerary is provided, each waypoint is enriched with:
 *   - routePointIndex  (nearest route point, skipped for lunch-travel detours)
 *   - timestamp / seconds / label  (from matching itinerary event)
 */

import fs from "node:fs/promises";
import fss from "node:fs";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";

// ── shared helpers (duplicated from gpx_to_json.js so this script is standalone) ─

function asArray(v) {
  if (!v) return [];
  return Array.isArray(v) ? v : [v];
}

function numOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function vincentyDistance(lat1Deg, lon1Deg, lat2Deg, lon2Deg) {
  const toRad = Math.PI / 180;
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const b = a * (1 - f);

  const phi1 = lat1Deg * toRad;
  const phi2 = lat2Deg * toRad;
  const L = (lon2Deg - lon1Deg) * toRad;

  const U1 = Math.atan((1 - f) * Math.tan(phi1));
  const U2 = Math.atan((1 - f) * Math.tan(phi2));
  const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1);
  const sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);

  let lambda = L, prevLambda;
  let sinSigma, cosSigma, sigma, sinAlpha, cos2Alpha, cos2SigmaM;

  for (let i = 0; i < 200; i++) {
    const sinLam = Math.sin(lambda);
    const cosLam = Math.cos(lambda);
    sinSigma = Math.sqrt(
      (cosU2 * sinLam) ** 2 + (cosU1 * sinU2 - sinU1 * cosU2 * cosLam) ** 2,
    );
    if (sinSigma === 0) return 0;
    cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLam;
    sigma = Math.atan2(sinSigma, cosSigma);
    sinAlpha = (cosU1 * cosU2 * sinLam) / sinSigma;
    cos2Alpha = 1 - sinAlpha ** 2;
    cos2SigmaM = cos2Alpha !== 0 ? cosSigma - (2 * sinU1 * sinU2) / cos2Alpha : 0;

    const C = (f / 16) * cos2Alpha * (4 + f * (4 - 3 * cos2Alpha));
    prevLambda = lambda;
    lambda =
      L +
      (1 - C) * f * sinAlpha *
        (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM ** 2)));
    if (Math.abs(lambda - prevLambda) < 1e-12) break;
  }

  const uSq = cos2Alpha * ((a ** 2 - b ** 2) / b ** 2);
  const A = 1 + (uSq / 16384) * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
  const B = (uSq / 1024) * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));
  const deltaSigma =
    B * sinSigma *
    (cos2SigmaM +
      (B / 4) *
        (cosSigma * (-1 + 2 * cos2SigmaM ** 2) -
          (B / 6) * cos2SigmaM * (-3 + 4 * sinSigma ** 2) * (-3 + 4 * cos2SigmaM ** 2)));

  return (b * A * (sigma - deltaSigma)) / 1000;
}

/** Distance in metres (for threshold comparisons). */
function vincentyMetres(a, b) {
  return vincentyDistance(a.lat, a.lon, b.lat, b.lon) * 1000;
}

function attachCumulativeDistance(points, startKm = 0) {
  let cumulative = startKm;
  for (let i = 0; i < points.length; i++) {
    if (i === 0 && startKm === 0) {
      points[i].distanceKm = 0;
    } else if (i === 0) {
      points[i].distanceKm = Math.round(startKm * 1e6) / 1e6;
    } else {
      const prev = points[i - 1];
      const cur = points[i];
      if (prev.lat != null && prev.lon != null && cur.lat != null && cur.lon != null) {
        cumulative += vincentyDistance(prev.lat, prev.lon, cur.lat, cur.lon);
      }
      points[i].distanceKm = Math.round(cumulative * 1e6) / 1e6;
    }
  }
  return points;
}

// ── GPX parser ──────────────────────────────────────────────────────────────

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
  if (!gpx) throw new Error("Invalid GPX: missing <gpx> root element.");

  const metadataName = gpx?.metadata?.name ?? null;

  const routePoints = attachCumulativeDistance(
    asArray(gpx?.rte?.rtept).map((pt, idx) => ({
      index: idx,
      lat: numOrNull(pt?.["@_lat"]),
      lon: numOrNull(pt?.["@_lon"]),
      ele: numOrNull(pt?.ele),
      time: pt?.time ?? null,
      pointType,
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
    return { index: trkIndex, name: trk?.name ?? null, segments };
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
      ? [{ name: gpx?.rte?.name ?? null, points: routePoints }]
      : [],
    tracks,
    waypoints,
  };
}

// ── waypoint enrichment (itinerary + route-point matching) ──────────────────

function findNearestRoutePointIndex(routePoints, lat, lon) {
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < routePoints.length; i++) {
    const pt = routePoints[i];
    if (pt.lat == null || pt.lon == null) continue;
    const d = vincentyMetres(pt, { lat, lon });
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function normalizeName(name) {
  if (!name) return "";
  return name
    .toLowerCase()
    .replace(/[''ʼ]/g, "")
    .replace(/[-–—\s]+/g, " ")
    .trim();
}

function editDistance(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => {
    const row = new Array(n + 1);
    row[0] = i;
    return row;
  });
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

/**
 * Match a waypoint name to the best itinerary event.
 * Uses three passes: exact → substring → fuzzy word overlap.
 * Returns { event, eventIndex } or null.
 */
function matchWaypointToEvent(waypointName, events) {
  if (!waypointName || !events) return null;
  const normWpt = normalizeName(waypointName);

  // Pass 1: exact normalized match
  for (let i = 0; i < events.length; i++) {
    if (normalizeName(events[i].label) === normWpt) return { event: events[i], eventIndex: i };
  }
  // Pass 2: substring containment
  for (let i = 0; i < events.length; i++) {
    const normEvt = normalizeName(events[i].label);
    if (normEvt.includes(normWpt) || normWpt.includes(normEvt)) {
      return { event: events[i], eventIndex: i };
    }
  }
  // Pass 3: fuzzy word overlap (handles typos like "Teshio" vs "Tenshio")
  const wptWords = normWpt.split(" ").filter((w) => w.length > 1);
  for (let i = 0; i < events.length; i++) {
    const evtWords = normalizeName(events[i].label).split(" ").filter((w) => w.length > 1);
    const matched = wptWords.filter((ww) =>
      evtWords.some((ew) => editDistance(ww, ew) <= 2),
    ).length;
    const needed = Math.ceil(Math.min(wptWords.length, evtWords.length) * 0.6);
    if (matched >= 2 && matched >= needed) {
      return { event: events[i], eventIndex: i };
    }
  }
  return null;
}

/**
 * Returns a Set of event indices that fall between (inclusive)
 * "Lunch Travel" and "Lunch Travel Back" for a given day's events.
 */
function getLunchTravelExclusions(events) {
  const excluded = new Set();
  let inZone = false;
  for (let i = 0; i < events.length; i++) {
    if (events[i].label === "Lunch Travel") inZone = true;
    if (inZone) excluded.add(i);
    if (events[i].label === "Lunch Travel Back") inZone = false;
  }
  return excluded;
}

/**
 * Enrich an array of waypoints using itinerary events and route points.
 *  - Assigns `routePointIndex` (nearest route point), skipped for lunch-zone events.
 *  - Assigns `timestamp`, `seconds`, `label` from matching itinerary event.
 */
function enrichWaypoints(waypoints, routePoints, dayEvents) {
  const excluded = dayEvents ? getLunchTravelExclusions(dayEvents) : new Set();

  return waypoints.map((wpt) => {
    const enriched = { ...wpt };
    const match = dayEvents ? matchWaypointToEvent(wpt.name, dayEvents) : null;

    if (match) {
      enriched.timestamp = match.event.timestamp;
      enriched.seconds = match.event.seconds;
      enriched.label = match.event.label;
    }

    const inLunchZone = match && excluded.has(match.eventIndex);

    if (!inLunchZone && wpt.lat != null && wpt.lon != null && routePoints.length > 0) {
      enriched.routePointIndex = findNearestRoutePointIndex(routePoints, wpt.lat, wpt.lon);
    } else {
      enriched.routePointIndex = null;
    }

    return enriched;
  });
}

// ── overlap / stitching logic ───────────────────────────────────────────────

/**
 * Given the tail of the previous route and the head of the next route,
 * find how many points overlap (within `thresholdM` metres).
 * Returns the number of points to trim from the START of `nextPts`.
 */
function countOverlap(prevPts, nextPts, thresholdM) {
  const tailLen = Math.min(prevPts.length, 30);
  const headLen = Math.min(nextPts.length, 30);
  const tail = prevPts.slice(-tailLen);

  let bestTrimStart = 0;

  for (let offset = 0; offset < headLen; offset++) {
    const nextPt = nextPts[offset];
    const match = tail.some(
      (tp) => tp.lat != null && nextPt.lat != null && vincentyMetres(tp, nextPt) < thresholdM,
    );
    if (match) {
      bestTrimStart = offset + 1;
    } else {
      break;
    }
  }

  return bestTrimStart;
}

/**
 * Pick the best "junction waypoint" from a set of overlapping points.
 * Prefers the last point of the previous file (it's the actual end-of-day).
 */
function makeJunctionWaypoint(prevJson, nextJson, junctionPt) {
  const prevName = prevJson.name ?? prevJson.source?.file ?? "?";
  const nextName = nextJson.name ?? nextJson.source?.file ?? "?";
  return {
    lat: junctionPt.lat,
    lon: junctionPt.lon,
    ele: junctionPt.ele,
    time: junctionPt.time,
    name: `Junction: ${prevName} → ${nextName}`,
    sym: "junction",
    desc: null,
    cmt: null,
  };
}

// ── main ────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  let thresholdM = 50;
  let itenaryPath = null;
  const positional = [];

  for (const arg of args) {
    const mThresh = arg.match(/^--threshold=(\d+(?:\.\d+)?)$/);
    const mItin = arg.match(/^--itinerary=(.+)$/);
    if (mThresh) {
      thresholdM = Number(mThresh[1]);
    } else if (mItin) {
      itenaryPath = mItin[1];
    } else {
      positional.push(arg);
    }
  }

  const inputFolder = positional[0];
  const outputFolder = positional[1] ?? path.join(inputFolder, "json");

  if (!inputFolder) {
    console.error(
      "Usage: node gpx_folder_to_json.js <inputFolder> [outputFolder] [--threshold=50] [--itinerary=path]\n\n" +
        "Converts every .gpx in <inputFolder> to individual JSON files, then\n" +
        "writes a combined.json that stitches them end-to-end.\n\n" +
        "  --threshold=<metres>    Max distance to treat start/end points as the\n" +
        "                          same location (default 50).\n" +
        "  --itinerary=<path>      JSON file with per-day events to enrich waypoints.",
    );
    process.exit(1);
  }

  let itenary = null;
  if (itenaryPath) {
    itenary = JSON.parse(await fs.readFile(path.resolve(itenaryPath), "utf8"));
    console.log(`Loaded itinerary: ${itenary.days.length} day(s) from ${itenaryPath}`);
  }

  await fs.mkdir(outputFolder, { recursive: true });

  const entries = (await fs.readdir(inputFolder))
    .filter((f) => f.toLowerCase().endsWith(".gpx") && !/detour/i.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  if (entries.length === 0) {
    console.error(`No .gpx files found in ${inputFolder}`);
    process.exit(1);
  }

  console.log(`Found ${entries.length} GPX file(s) in ${inputFolder}`);
  console.log(`Overlap threshold: ${thresholdM} m\n`);

  // ── Step 1: convert each file individually ──

  const parsed = [];

  for (let di = 0; di < entries.length; di++) {
    const file = entries[di];
    const gpxPath = path.join(inputFolder, file);
    const xmlText = await fs.readFile(gpxPath, "utf8");
    const json = parseGpxToJson(xmlText, { sourceFileName: file });

    const dayEvents = itenary?.days[di]?.events ?? null;
    const routePts = json.routes[0]?.points ?? [];
    const stopEvents = dayEvents?.filter((e) => e.type === "stop") ?? null;
    json.waypoints = enrichWaypoints(json.waypoints, routePts, stopEvents);

    parsed.push({ file, json, dayEvents: stopEvents });

    const stem = path.basename(file, path.extname(file));
    const outPath = path.join(outputFolder, `${stem}.json`);
    await fs.writeFile(outPath, JSON.stringify(json, null, 2) + "\n", "utf8");

    const routeLen = routePts.length;
    const trackPtLen = json.tracks.reduce(
      (sum, t) => sum + t.segments.reduce((s, seg) => s + seg.points.length, 0), 0,
    );
    const enrichedCount = json.waypoints.filter((w) => w.routePointIndex != null).length;
    console.log(`  ✓ ${file}  →  ${stem}.json  (${routeLen} route pts, ${trackPtLen} track pts, ${json.waypoints.length} wpts, ${enrichedCount} with routeIdx)`);
  }

  // ── Step 2: stitch into combined.json ──

  const allRoutePts = [];
  const allWaypoints = [];
  const allTracks = [];
  const junctionWaypoints = [];
  let runningDistanceKm = 0;

  for (let fi = 0; fi < parsed.length; fi++) {
    const { json } = parsed[fi];
    const routePts = json.routes[0]?.points ?? [];
    if (routePts.length === 0) continue;

    let trimStart = 0;
    if (fi > 0 && allRoutePts.length > 0) {
      trimStart = countOverlap(allRoutePts, routePts, thresholdM);
      if (trimStart > 0) {
        const junctionPt = allRoutePts[allRoutePts.length - 1];
        const prevJson = parsed[fi - 1].json;
        junctionWaypoints.push(makeJunctionWaypoint(prevJson, json, junctionPt));
        console.log(`\n  ⛓  Junction between "${prevJson.name}" and "${json.name}": trimmed ${trimStart} overlapping point(s)`);
      }
    }

    const ptsToAppend = routePts.slice(trimStart);

    if (allRoutePts.length > 0 && ptsToAppend.length > 0) {
      const lastExisting = allRoutePts[allRoutePts.length - 1];
      const firstNew = ptsToAppend[0];
      if (lastExisting.lat != null && firstNew.lat != null) {
        runningDistanceKm += vincentyDistance(lastExisting.lat, lastExisting.lon, firstNew.lat, firstNew.lon);
      }
    }

    const reindexed = attachCumulativeDistance(
      ptsToAppend.map((pt, i) => ({ ...pt, index: allRoutePts.length + i })),
      runningDistanceKm,
    );

    if (reindexed.length > 0) {
      runningDistanceKm = reindexed[reindexed.length - 1].distanceKm;
    }

    allRoutePts.push(...reindexed);

    for (const wpt of json.waypoints) {
      const isDup = allWaypoints.some(
        (existing) =>
          existing.name === wpt.name ||
          (existing.lat != null && wpt.lat != null && vincentyMetres(existing, wpt) < thresholdM),
      );
      if (!isDup) allWaypoints.push(wpt);
    }

    for (const trk of json.tracks) {
      allTracks.push({ ...trk, index: allTracks.length });
    }
  }

  const junctionDeduped = [];
  for (const jw of junctionWaypoints) {
    const isDup = allWaypoints.some(
      (existing) => existing.lat != null && jw.lat != null && vincentyMetres(existing, jw) < thresholdM,
    );
    if (!isDup) junctionDeduped.push(jw);
  }

  const mergedWaypoints = [...allWaypoints, ...junctionDeduped];

  // Re-compute routePointIndex against the combined route for waypoints that had one.
  // Waypoints that were excluded (lunch zone) keep routePointIndex = null.
  const combinedWaypoints = mergedWaypoints.map((w, i) => {
    const enriched = { ...w, index: i };
    if (w.routePointIndex != null && w.lat != null && w.lon != null && allRoutePts.length > 0) {
      enriched.routePointIndex = findNearestRoutePointIndex(allRoutePts, w.lat, w.lon);
    }
    return enriched;
  });

  const combined = {
    source: { files: parsed.map((p) => p.file) },
    name: "Combined",
    people: [],
    cyclists: [],
    routes: [
      {
        name: "Combined Route",
        points: allRoutePts,
      },
    ],
    tracks: allTracks,
    waypoints: combinedWaypoints,
  };

  const combinedPath = path.join(outputFolder, "combined.json");
  await fs.writeFile(combinedPath, JSON.stringify(combined, null, 2) + "\n", "utf8");

  console.log(`\n──────────────────────────────────`);
  console.log(`Combined route: ${allRoutePts.length} points, ${combinedWaypoints.length} waypoints`);
  console.log(`Total distance: ${runningDistanceKm.toFixed(2)} km`);
  console.log(`Written to: ${combinedPath}`);
}

await main();
