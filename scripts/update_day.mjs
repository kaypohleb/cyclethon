#!/usr/bin/env node
/**
 * update_day.mjs
 *
 * Given an updated GPX file for a day, update:
 *  - that day's JSON in `traindata/<one|two>/json/`
 *  - the combined JSON (`1_combined.json` / `2_combined.json`)
 *  - the itinerary cycling distances in `traindata/<one|two>/itenary.json`
 *
 * Usage:
 *   node update_day.mjs "traindata/one/Cyclethon 1 (Day 4).gpx"
 *   node update_day.mjs "traindata/two/Cyclethon 2 (Day 7).gpx"
 *
 * Notes:
 * - This script re-runs the folder pipeline (exports all days) because the combined
 *   file depends on overlap stitching across day boundaries.
 * - `gpx_folder_to_json.js` writes `combined.json`; we rename it to the file name
 *   used by the app (`1_combined.json` / `2_combined.json`).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const NODE = process.execPath;

function die(message) {
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
}

function run(script, args, label) {
  process.stdout.write(`\n── ${label} ──\n`);
  process.stdout.write(`  $ node ${script} ${args.join(" ")}\n`);
  execFileSync(NODE, [script, ...args], { cwd: ROOT, stdio: "inherit" });
}

const gpxArg = process.argv[2] ?? null;
if (!gpxArg) {
  process.stdout.write(
    "Usage: node update_day.mjs <gpx-file>\n\n" +
      "Example:\n" +
      '  node update_day.mjs "traindata/one/Cyclethon 1 (Day 4).gpx"\n' +
      '  node update_day.mjs "traindata/two/Cyclethon 2 (Day 7).gpx"\n',
  );
  process.exit(1);
}

const gpxPath = path.resolve(ROOT, gpxArg);
if (!fs.existsSync(gpxPath)) die(`GPX file not found: ${gpxPath}`);

const rel = path.relative(ROOT, gpxPath).replace(/\\/g, "/");
const cycleMatch = rel.match(/^traindata\/(one|two)\//);
if (!cycleMatch) {
  die(`GPX must be under traindata/one/ or traindata/two/. Got: ${rel}`);
}
const cycle = cycleMatch[1]; // "one" | "two"
const cycleNum = cycle === "one" ? 1 : 2;

const dayMatch = path.basename(gpxPath).match(/\(Day\s+(\d+)\)/i);
if (!dayMatch) die(`Could not detect day number from filename: ${path.basename(gpxPath)}`);
const dayNum = Number.parseInt(dayMatch[1], 10);

process.stdout.write(`Cyclethon: ${cycleNum} (${cycle})\n`);
process.stdout.write(`Day:       ${dayNum}\n`);
process.stdout.write(`GPX:       ${rel}\n`);

const gpxFolder = path.join("traindata", cycle);
const jsonFolder = path.join("traindata", cycle, "json");
const itineraryPath = path.join("traindata", cycle, "itenary.json");
const combinedName = `${cycleNum}_combined.json`;
const dayJsonTemplate = `traindata/${cycle}/json/Cyclethon ${cycleNum} (Day {day}).json`;

// 1) Re-export day JSONs + rebuild combined.json
run(
  "./scripts/gpx_folder_to_json.js",
  [gpxFolder, jsonFolder, `--itinerary=${itineraryPath}`],
  "Convert GPX → day JSONs + combined.json",
);

// 1b) Rename combined.json to {1,2}_combined.json.
const generatedCombined = path.join(ROOT, jsonFolder, "combined.json");
const targetCombined = path.join(ROOT, jsonFolder, combinedName);

if (!fs.existsSync(generatedCombined)) {
  die(`Expected ${path.join(jsonFolder, "combined.json")} to be created, but it was not.`);
}

// Preserve any extra top-level keys (e.g. "youtube") from the existing combined file.
if (fs.existsSync(targetCombined)) {
  try {
    const existing = JSON.parse(fs.readFileSync(targetCombined, "utf8"));
    const fresh = JSON.parse(fs.readFileSync(generatedCombined, "utf8"));
    const pipelineKeys = new Set([
      "source",
      "name",
      "people",
      "cyclists",
      "routes",
      "tracks",
      "waypoints",
    ]);
    for (const k of Object.keys(existing)) {
      if (!pipelineKeys.has(k) && !(k in fresh)) fresh[k] = existing[k];
    }
    fs.writeFileSync(generatedCombined, JSON.stringify(fresh, null, 2) + "\n", "utf8");
  } catch {
    // Non-fatal; proceed with rename.
  }
}

fs.renameSync(generatedCombined, targetCombined);
process.stdout.write(`\nRenamed combined.json → ${combinedName}\n`);

// 2) Recompute itinerary distances using the updated day JSONs.
run(
  "./scripts/compute_itinerary_distances.mjs",
  ["--itinerary", itineraryPath, "--day-json-template", dayJsonTemplate],
  "Recompute itinerary distances",
);

// 3) Auto-detect and merge any detour GPXs in the folder.
const detourFiles = fs.readdirSync(path.join(ROOT, gpxFolder))
  .filter((f) => /detour/i.test(f) && f.toLowerCase().endsWith(".gpx"))
  .sort();

if (detourFiles.length > 0) {
  for (const df of detourFiles) {
    const detourRel = path.join(gpxFolder, df);
    run(
      "./scripts/merge_detour.mjs",
      [detourRel],
      `Merge detour: ${df}`,
    );
  }
} else {
  process.stdout.write("\nNo detour GPXs found.\n");
}

process.stdout.write("\n✓ All done.\n");

