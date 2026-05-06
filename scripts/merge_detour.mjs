#!/usr/bin/env node
/**
 * merge_detour.mjs
 *
 * Merge a detour GPX into its corresponding day JSON.
 *
 * A detour is a round-trip that leaves the main route and returns to the same
 * point (e.g. a lunch drive). Detour points are tagged `pointType: "detour"`
 * and their `distanceKm` is frozen at the insertion point's value so they do
 * NOT inflate the route's total distance or elevation statistics.
 *
 * After merging, the script:
 *   1. Writes the updated day JSON
 *   2. Rebuilds the combined JSON from all day JSONs
 *   3. Recomputes itinerary cycling distances
 *
 * Usage:
 *   node merge_detour.mjs "traindata/one/Cyclethon 1 (Day 2 Detour).gpx"
 *   node merge_detour.mjs "traindata/two/Cyclethon 2 (Day 5 Detour).gpx"
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";

const ROOT = process.cwd();
const NODE = process.execPath;

// ── Helpers ─────────────────────────────────────────────────────────────────

function die(msg) {
  process.stderr.write(`Error: ${msg}\n`);
  process.exit(1);
}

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

function vincentyMetres(a, b) {
  return vincentyDistance(a.lat, a.lon, b.lat, b.lon) * 1000;
}

function findNearestIndex(points, target) {
  let bestIdx = 0;
  let bestD = Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.lat == null || p.lon == null) continue;
    const d = vincentyMetres(p, target);
    if (d < bestD) { bestD = d; bestIdx = i; }
  }
  return { index: bestIdx, distance: bestD };
}

function attachCumulativeDistance(points, startKm = 0) {
  let cumulative = startKm;
  for (let i = 0; i < points.length; i++) {
    if (i === 0) {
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

// ── GPX parsing ─────────────────────────────────────────────────────────────

function parseDetourGpx(xmlText, sourceFileName) {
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

  const routePoints = asArray(gpx?.rte?.rtept).map((pt, idx) => ({
    index: idx,
    lat: numOrNull(pt?.["@_lat"]),
    lon: numOrNull(pt?.["@_lon"]),
    ele: numOrNull(pt?.ele),
    time: pt?.time ?? null,
    pointType: "detour",
  }));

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

  return { routePoints, waypoints, source: sourceFileName };
}

// ── Itinerary matching (for waypoint enrichment) ────────────────────────────

function normalizeName(name) {
  if (!name) return "";
  return name.toLowerCase().replace(/[''ʼ]/g, "").replace(/[-–—\s]+/g, " ").trim();
}

function matchWaypointToEvent(waypointName, events) {
  if (!waypointName || !events) return null;
  const normWpt = normalizeName(waypointName);
  for (let i = 0; i < events.length; i++) {
    if (normalizeName(events[i].label) === normWpt) return { event: events[i], eventIndex: i };
  }
  for (let i = 0; i < events.length; i++) {
    const normEvt = normalizeName(events[i].label);
    if (normEvt.includes(normWpt) || normWpt.includes(normEvt)) {
      return { event: events[i], eventIndex: i };
    }
  }
  return null;
}

// ── Combined JSON rebuild from day JSONs ────────────────────────────────────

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
    if (match) bestTrimStart = offset + 1;
    else break;
  }
  return bestTrimStart;
}

function rebuildCombined(dayJsonPaths, existingCombinedPath, outputPath) {
  const THRESHOLD_M = 50;
  const parsed = [];

  for (const p of dayJsonPaths) {
    const json = JSON.parse(fs.readFileSync(p, "utf8"));
    parsed.push({ file: path.basename(p), json });
  }

  const allRoutePts = [];
  const allWaypoints = [];
  const allTracks = [];
  let runningDistanceKm = 0;

  for (let fi = 0; fi < parsed.length; fi++) {
    const { json } = parsed[fi];
    const routePts = json.routes?.[0]?.points ?? [];
    if (routePts.length === 0) continue;

    let trimStart = 0;
    if (fi > 0 && allRoutePts.length > 0) {
      trimStart = countOverlap(allRoutePts, routePts, THRESHOLD_M);
    }

    const ptsToAppend = routePts.slice(trimStart);

    if (allRoutePts.length > 0 && ptsToAppend.length > 0) {
      const lastExisting = allRoutePts[allRoutePts.length - 1];
      const firstNew = ptsToAppend[0];
      if (
        lastExisting.lat != null && firstNew.lat != null &&
        lastExisting.pointType !== "detour" && firstNew.pointType !== "detour"
      ) {
        runningDistanceKm += vincentyDistance(lastExisting.lat, lastExisting.lon, firstNew.lat, firstNew.lon);
      }
    }

    const reindexed = [];
    let localCum = runningDistanceKm;
    for (let i = 0; i < ptsToAppend.length; i++) {
      const pt = { ...ptsToAppend[i], index: allRoutePts.length + i };
      if (pt.pointType === "detour") {
        pt.distanceKm = Math.round(localCum * 1e6) / 1e6;
      } else {
        if (i > 0) {
          const prev = ptsToAppend[i - 1];
          if (
            prev.lat != null && pt.lat != null &&
            prev.pointType !== "detour"
          ) {
            localCum += vincentyDistance(prev.lat, prev.lon, pt.lat, pt.lon);
          }
        }
        pt.distanceKm = Math.round(localCum * 1e6) / 1e6;
      }
      reindexed.push(pt);
    }

    if (reindexed.length > 0) {
      const lastNonDetour = [...reindexed].reverse().find(p => p.pointType !== "detour");
      if (lastNonDetour) runningDistanceKm = lastNonDetour.distanceKm;
    }

    allRoutePts.push(...reindexed);

    for (const wpt of (json.waypoints ?? [])) {
      const isDup = allWaypoints.some(
        (existing) =>
          existing.name === wpt.name ||
          (existing.lat != null && wpt.lat != null && vincentyMetres(existing, wpt) < THRESHOLD_M),
      );
      if (!isDup) allWaypoints.push(wpt);
    }

    for (const trk of (json.tracks ?? [])) {
      allTracks.push({ ...trk, index: allTracks.length });
    }
  }

  // Recompute routePointIndex for all waypoints against the combined route.
  const combinedWaypoints = allWaypoints.map((w, i) => {
    const enriched = { ...w, index: i };
    if (w.routePointIndex != null && w.lat != null && w.lon != null && allRoutePts.length > 0) {
      enriched.routePointIndex = findNearestIndex(allRoutePts, w).index;
    }
    return enriched;
  });

  const combined = {
    source: { files: parsed.map((p) => p.file) },
    name: "Combined",
    people: [],
    cyclists: [],
    routes: [{ name: "Combined Route", points: allRoutePts }],
    tracks: allTracks,
    waypoints: combinedWaypoints,
  };

  // Preserve extra keys from existing combined (youtube, etc.).
  if (fs.existsSync(existingCombinedPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(existingCombinedPath, "utf8"));
      const pipelineKeys = new Set(["source", "name", "people", "cyclists", "routes", "tracks", "waypoints"]);
      for (const k of Object.keys(existing)) {
        if (!pipelineKeys.has(k) && !(k in combined)) combined[k] = existing[k];
      }
    } catch { /* non-fatal */ }
  }

  fs.writeFileSync(outputPath, JSON.stringify(combined, null, 2) + "\n", "utf8");
  console.log(`Combined route: ${allRoutePts.length} points, ${combinedWaypoints.length} waypoints`);
  console.log(`Total distance: ${runningDistanceKm.toFixed(2)} km`);
  console.log(`Written to: ${outputPath}`);
}

// ── Main ────────────────────────────────────────────────────────────────────

const gpxArg = process.argv[2] ?? null;
if (!gpxArg) {
  console.log(
    "Usage: node merge_detour.mjs <detour-gpx>\n\n" +
    "Example:\n" +
    '  node merge_detour.mjs "traindata/one/Cyclethon 1 (Day 2 Detour).gpx"\n' +
    '  node merge_detour.mjs "traindata/two/Cyclethon 2 (Day 5 Detour).gpx"\n',
  );
  process.exit(1);
}

const gpxPath = path.resolve(ROOT, gpxArg);
if (!fs.existsSync(gpxPath)) die(`Detour GPX not found: ${gpxPath}`);

// Detect cyclethon and day.
const rel = path.relative(ROOT, gpxPath).replace(/\\/g, "/");
const cycleMatch = rel.match(/^traindata\/(one|two)\//);
if (!cycleMatch) die(`GPX must be under traindata/one/ or traindata/two/. Got: ${rel}`);
const cycle = cycleMatch[1];
const cycleNum = cycle === "one" ? 1 : 2;

const dayMatch = path.basename(gpxPath).match(/\(Day\s+(\d+)/i);
if (!dayMatch) die(`Could not detect day number from filename: ${path.basename(gpxPath)}`);
const dayNum = Number.parseInt(dayMatch[1], 10);

const gpxFolder = path.join(ROOT, "traindata", cycle);
const jsonFolder = path.join(ROOT, "traindata", cycle, "json");
const itineraryPath = path.join(ROOT, "traindata", cycle, "itenary.json");
const dayJsonPath = path.join(jsonFolder, `Cyclethon ${cycleNum} (Day ${dayNum}).json`);
const combinedName = `${cycleNum}_combined.json`;
const combinedPath = path.join(jsonFolder, combinedName);
const dayJsonTemplate = `traindata/${cycle}/json/Cyclethon ${cycleNum} (Day {day}).json`;

console.log(`Cyclethon: ${cycleNum} (${cycle})`);
console.log(`Day:       ${dayNum}`);
console.log(`Detour:    ${rel}`);
console.log(`Day JSON:  ${path.relative(ROOT, dayJsonPath)}`);

if (!fs.existsSync(dayJsonPath)) die(`Day JSON not found: ${dayJsonPath}`);

// ── Step 1: Parse detour GPX ────────────────────────────────────────────────

console.log("\n── Parsing detour GPX ──");
const detourXml = fs.readFileSync(gpxPath, "utf8");
const detour = parseDetourGpx(detourXml, path.basename(gpxPath));
console.log(`  ${detour.routePoints.length} route points, ${detour.waypoints.length} waypoints`);

if (detour.routePoints.length === 0) die("Detour GPX has no route points.");

// ── Step 2: Load day JSON ───────────────────────────────────────────────────

const dayJson = JSON.parse(fs.readFileSync(dayJsonPath, "utf8"));
const mainPoints = dayJson.routes[0]?.points ?? [];
if (mainPoints.length === 0) die("Day JSON has no route points.");

// ── Step 3: Find insertion point ────────────────────────────────────────────

const detourStart = detour.routePoints[0];
const detourEnd = detour.routePoints[detour.routePoints.length - 1];

const { index: insertIdx, distance: insertDist } = findNearestIndex(mainPoints, detourStart);
const endCheck = findNearestIndex(mainPoints, detourEnd);

console.log(`\n── Merging detour ──`);
console.log(`  Detour start snapped to main route index ${insertIdx} (${insertDist.toFixed(1)} m away)`);
console.log(`  Detour end   snapped to main route index ${endCheck.index} (${endCheck.distance.toFixed(1)} m away)`);

// The detour should be a round-trip (start ≈ end).
const startEndGap = vincentyMetres(detourStart, detourEnd);
if (startEndGap > 500) {
  console.warn(`  ⚠ Detour start and end are ${startEndGap.toFixed(0)} m apart — expected a round-trip.`);
}

// Freeze distanceKm at the insertion point's value.
const frozenKm = mainPoints[insertIdx].distanceKm;
console.log(`  Frozen distanceKm for detour: ${frozenKm} km (at main route index ${insertIdx})`);

const detourTagged = detour.routePoints.map((pt, i) => ({
  ...pt,
  index: 0,
  pointType: "detour",
  distanceKm: frozenKm,
}));

// Splice: main[0..insertIdx] + detour + main[insertIdx..end]
const before = mainPoints.slice(0, insertIdx + 1);
const after = mainPoints.slice(insertIdx);

const merged = [...before, ...detourTagged, ...after];

// Re-index all points.
for (let i = 0; i < merged.length; i++) merged[i] = { ...merged[i], index: i };

console.log(`  Main points: ${mainPoints.length} → merged: ${merged.length} (+${detourTagged.length} detour)`);

dayJson.routes[0].points = merged;

// ── Step 4: Update waypoint routePointIndex values ──────────────────────────

// Existing waypoints may have routePointIndex that shifted.
const detourInsertOffset = detourTagged.length;
for (const wpt of (dayJson.waypoints ?? [])) {
  if (wpt.routePointIndex == null) continue;
  if (wpt.routePointIndex > insertIdx) {
    wpt.routePointIndex += detourInsertOffset;
  }
}

// Enrich detour waypoints from itinerary.
let itinerary = null;
if (fs.existsSync(itineraryPath)) {
  itinerary = JSON.parse(fs.readFileSync(itineraryPath, "utf8"));
}
const dayEvents = itinerary?.days?.[dayNum - 1]?.events ?? null;

// Some itinerary markers are video-only (e.g. lunch travel/break) and we don't want
// bubbles for them. Skip adding these waypoints from detour GPX, and also remove
// any existing ones (in case the script was run before this rule existed).
const shouldSkipWaypointBubble = (name) => {
  const n = normalizeName(name);
  return n === "lunch travel back";
};

if (dayJson.waypoints) {
  dayJson.waypoints = dayJson.waypoints.filter((w) => !shouldSkipWaypointBubble(w?.name));
  // Re-index after removals (keeps stable ordering for UI keys)
  for (let i = 0; i < dayJson.waypoints.length; i++) dayJson.waypoints[i].index = i;
}

for (const wpt of detour.waypoints) {
  if (shouldSkipWaypointBubble(wpt.name)) continue;
  // Skip duplicates already in the day JSON.
  const isDup = (dayJson.waypoints ?? []).some(
    (existing) =>
      // Only treat as duplicate if it's the *same named* waypoint.
      // We intentionally allow multiple labels at the same location so itinerary
      // events like "Lunch Travel" can resolve even if an existing nearby
      // waypoint uses a different name (e.g. "Lunch Break").
      normalizeName(existing.name) === normalizeName(wpt.name),
  );
  if (isDup) continue;

  const enriched = { ...wpt };
  if (dayEvents) {
    const match = matchWaypointToEvent(wpt.name, dayEvents);
    if (match) {
      enriched.timestamp = match.event.timestamp;
      enriched.seconds = match.event.seconds;
      enriched.label = match.event.label;
    }
  }

  // Find this waypoint's nearest point in the merged route.
  if (wpt.lat != null && wpt.lon != null) {
    enriched.routePointIndex = findNearestIndex(merged, wpt).index;
  } else {
    enriched.routePointIndex = null;
  }

  enriched.index = (dayJson.waypoints ?? []).length;
  if (!dayJson.waypoints) dayJson.waypoints = [];
  dayJson.waypoints.push(enriched);
}

// ── Step 5: Write updated day JSON ──────────────────────────────────────────

fs.writeFileSync(dayJsonPath, JSON.stringify(dayJson, null, 2) + "\n", "utf8");
console.log(`\n  ✓ Updated ${path.relative(ROOT, dayJsonPath)}`);

// ── Step 6: Rebuild combined JSON from all day JSONs ────────────────────────

console.log("\n── Rebuilding combined JSON ──");

// Find all day JSONs (exclude combined, detour, merged, etc.).
const dayJsonFiles = fs.readdirSync(jsonFolder)
  .filter((f) => /^Cyclethon \d+ \(Day \d+\)\.json$/i.test(f))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  .map((f) => path.join(jsonFolder, f));

console.log(`  Found ${dayJsonFiles.length} day JSON(s)`);
rebuildCombined(dayJsonFiles, combinedPath, combinedPath);

// ── Step 7: Recompute itinerary distances ───────────────────────────────────

console.log("\n── Recompute itinerary distances ──");
execFileSync(NODE, [
  "./scripts/compute_itinerary_distances.mjs",
  "--itinerary", itineraryPath,
  "--day-json-template", dayJsonTemplate,
], { cwd: ROOT, stdio: "inherit" });

console.log("\n✓ All done.");
