#!/usr/bin/env node

/**
 * mergeDay.js
 *
 * Merges day2.json (main cycle route) with day2Drive.json (lunch drive detour).
 *
 * Strategy:
 *   1. Find the point in the main cycle route nearest to the FIRST point of the drive.
 *   2. Find the point in the main cycle route nearest to the LAST point of the drive.
 *   3. Splice the drive route into the main cycle route between those two nearest points.
 *   4. Merge all other top-level arrays (people, cyclists, tracks, waypoints) by
 *      concatenating and de-duplicating on lat/lon (or name for waypoints).
 *   5. Write the merged result to day2_merged.json.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── helpers ──────────────────────────────────────────────────────────────────

/** Haversine distance in metres between two {lat, lon} objects */
function haversine(a, b) {
  const R = 6_371_000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const c =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLon * sinLon;
  return R * 2 * Math.atan2(Math.sqrt(c), Math.sqrt(1 - c));
}

/** Return the index of the point in `points` closest to `target` */
function nearestIndex(points, target) {
  let best = Infinity;
  let idx = 0;
  for (let i = 0; i < points.length; i++) {
    const d = haversine(points[i], target);
    if (d < best) {
      best = d;
      idx = i;
    }
  }
  return idx;
}

/** Re-index an array of route points so `index` is sequential from `startIndex` */
function reindex(points, startIndex = 0) {
  return points.map((p, i) => ({ ...p, index: startIndex + i }));
}

// ── load files ────────────────────────────────────────────────────────────────

const trainJsonDir = path.join(__dirname, "traindata", "json");
const argMain = process.argv[2];
const argDrive = process.argv[3];
const argOut = process.argv[4];

const defaultMain = path.join(trainJsonDir, "day2.json");
const defaultDrive = path.join(trainJsonDir, "day2Drive.json");

/** Resolve CLI paths relative to cwd; defaults are absolute under repo. */
const dayPath = argMain ? path.resolve(process.cwd(), argMain) : defaultMain;
const drivePath = argDrive ? path.resolve(process.cwd(), argDrive) : defaultDrive;

const mainStem = path.basename(dayPath, path.extname(dayPath));
const outPath = argOut
  ? path.resolve(process.cwd(), argOut)
  : path.join(path.dirname(dayPath), `${mainStem}_merged.json`);

const main = JSON.parse(fs.readFileSync(dayPath, "utf8"));
const drive = JSON.parse(fs.readFileSync(drivePath, "utf8"));

// ── merge routes ──────────────────────────────────────────────────────────────

const mainRoute  = main.routes[0];
const driveRoute = drive.routes[0];

const mainPts  = mainRoute.points;
const drivePts = driveRoute.points;

const driveStart = drivePts[0];
const driveEnd   = drivePts[drivePts.length - 1];

const nearStart = nearestIndex(mainPts, driveStart);
const nearEnd   = nearestIndex(mainPts, driveEnd);

// Ensure we always splice in forward direction
const insertAfter = Math.min(nearStart, nearEnd);
const resumeFrom  = Math.max(nearStart, nearEnd);

console.log(`Drive start snapped to main route index ${nearStart}  ` +
  `(${haversine(mainPts[nearStart], driveStart).toFixed(1)} m away)`);
console.log(`Drive end   snapped to main route index ${nearEnd}  ` +
  `(${haversine(mainPts[nearEnd], driveEnd).toFixed(1)} m away)`);
console.log(`Splicing drive after index ${insertAfter}, resuming from ${resumeFrom}`);

// Build the merged point sequence:
//   mainPts[0..insertAfter] + drivePts[0..n] + mainPts[resumeFrom..end]
const before = mainPts.slice(0, insertAfter + 1);
const after  = mainPts.slice(resumeFrom);

const driveTagged = drivePts.map((p) => ({ ...p, pointType: p.pointType || "drive" }));

const mergedPts = [
  ...reindex(before, 0),
  ...reindex(driveTagged, before.length),
  ...reindex(after, before.length + driveTagged.length),
];

const mergedRoute = {
  ...mainRoute,
  name: mainRoute.name,
  points: mergedPts,
};

// ── merge other arrays ────────────────────────────────────────────────────────

/**
 * Concatenate two arrays and remove duplicates.
 * Dedup key: for waypoints use `name`; for everything else use `lat+lon`.
 */
function mergeArray(a, b, keyFn) {
  const seen = new Set(a.map(keyFn));
  const extras = b.filter((item) => !seen.has(keyFn(item)));
  return [...a, ...extras];
}

const latLonKey = (p) => `${p.lat},${p.lon}`;
const nameKey   = (p) => p.name ?? latLonKey(p);

const merged = {
  source:   main.source,          // keep primary source
  name:     main.name,
  people:   mergeArray(main.people,   drive.people,   nameKey),
  cyclists: mergeArray(main.cyclists, drive.cyclists, nameKey),
  routes:   [mergedRoute],         // single merged route
  tracks:   mergeArray(main.tracks,   drive.tracks,   latLonKey),
  waypoints: mergeArray(main.waypoints, drive.waypoints, nameKey),
};

// ── write output ──────────────────────────────────────────────────────────────

fs.writeFileSync(outPath, JSON.stringify(merged, null, 2), 'utf8');

console.log(`\nDone! Merged file written to: ${outPath}`);
console.log(`  Main cycle points : ${mainPts.length}`);
console.log(`  Drive points      : ${drivePts.length}`);
console.log(`  Merged points     : ${mergedPts.length}`);
console.log(`  Waypoints         : ${merged.waypoints.length}`);
