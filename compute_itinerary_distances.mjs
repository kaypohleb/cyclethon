/**
 * Compute distances for itinerary cycling segments using day route JSON.
 *
 * Adds to each `type:"cycling"` event:
 *   - startKm, endKm, distanceKm
 *
 * Also fills `day.totalDistance` if it is null and the route has distances.
 *
 * Usage examples:
 *   node compute_itinerary_distances.mjs --itinerary traindata/two/itenary.json --day-json-template "traindata/two/json/Cyclethon 2 (Day {day}).json"
 *   node compute_itinerary_distances.mjs --itinerary traindata/one/itenary.json --day-json-template "traindata/one/json/Cyclethon 1 (Day {day}).json"
 *
 * Options:
 *   --itinerary <path>              Path to itenary.json
 *   --day-json-template <template>  Template path with "{day}" placeholder (1-based day number)
 *   --precision <n>                 Decimal places for km fields (default 3)
 */

import fs from "node:fs/promises";
import path from "node:path";

function normalizeLoose(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function roundTo(value, decimals) {
  if (value == null || !Number.isFinite(value)) return null;
  const p = 10 ** decimals;
  return Math.round(value * p) / p;
}

function parseArgs(argv) {
  const args = { itinerary: null, dayJsonTemplate: null, precision: 3 };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--itinerary") args.itinerary = argv[++i] ?? null;
    else if (a === "--day-json-template") args.dayJsonTemplate = argv[++i] ?? null;
    else if (a === "--precision") args.precision = Number(argv[++i] ?? "3");
  }
  if (!args.itinerary || !args.dayJsonTemplate) {
    throw new Error(
      "Missing required args.\n\n" +
        "Example:\n" +
        '  node compute_itinerary_distances.mjs --itinerary traindata/two/itenary.json --day-json-template "traindata/two/json/Cyclethon 2 (Day {day}).json"\n',
    );
  }
  if (!Number.isFinite(args.precision) || args.precision < 0 || args.precision > 6) {
    throw new Error("--precision must be a number between 0 and 6.");
  }
  return args;
}

async function loadJson(absPath) {
  return JSON.parse(await fs.readFile(absPath, "utf8"));
}

function resolveTemplate(absRoot, template, dayNumber) {
  const filled = template.replaceAll("{day}", String(dayNumber));
  return path.isAbsolute(filled) ? filled : path.join(absRoot, filled);
}

async function main() {
  const repoRoot = process.cwd();
  const { itinerary, dayJsonTemplate, precision } = parseArgs(process.argv);

  const itinPath = path.isAbsolute(itinerary) ? itinerary : path.join(repoRoot, itinerary);
  const itin = await loadJson(itinPath);

  let daysUpdated = 0;
  let cyclingEventsUpdated = 0;

  for (let dayIdx = 0; dayIdx < (itin.days?.length ?? 0); dayIdx++) {
    const day = itin.days[dayIdx];
    const dayNumber = day.day ?? dayIdx + 1;
    const dayJsonPath = resolveTemplate(repoRoot, dayJsonTemplate, dayNumber);

    let dayJson;
    try {
      dayJson = await loadJson(dayJsonPath);
    } catch {
      continue;
    }

    const routePoints = dayJson?.routes?.[0]?.points ?? [];
    const waypoints = dayJson?.waypoints ?? [];
    const lastKm = routePoints.length ? routePoints[routePoints.length - 1]?.distanceKm : null;

    const stopKmByLabel = new Map();
    for (const w of waypoints) {
      if (w?.routePointIndex == null) continue;
      const idx = w.routePointIndex;
      const km = routePoints[idx]?.distanceKm;
      if (km == null) continue;
      const key = normalizeLoose(w.label ?? w.name);
      if (!stopKmByLabel.has(key)) stopKmByLabel.set(key, km);
    }

    const events = day.events ?? [];
    const stopKmAtIndex = (eventIndex) => {
      const e = events[eventIndex];
      if (!e || e.type !== "stop") return null;
      const key = normalizeLoose(e.label);
      if (stopKmByLabel.has(key)) return stopKmByLabel.get(key);
      if (eventIndex === 0) return 0;
      if (eventIndex === events.length - 1) return lastKm;
      return null;
    };

    let anyUpdatedThisDay = false;

    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (!e || e.type !== "cycling") continue;

      let prevStop = null;
      for (let j = i - 1; j >= 0; j--) {
        if (events[j]?.type === "stop") {
          prevStop = j;
          break;
        }
      }
      let nextStop = null;
      for (let j = i + 1; j < events.length; j++) {
        if (events[j]?.type === "stop") {
          nextStop = j;
          break;
        }
      }

      const startKm = prevStop != null ? stopKmAtIndex(prevStop) : null;
      const endKm = nextStop != null ? stopKmAtIndex(nextStop) : null;
      const distKm = startKm != null && endKm != null ? Math.max(0, endKm - startKm) : null;

      e.startKm = roundTo(startKm, precision);
      e.endKm = roundTo(endKm, precision);
      e.distanceKm = roundTo(distKm, precision);

      anyUpdatedThisDay = true;
      cyclingEventsUpdated++;
    }

    if (day.totalDistance == null && lastKm != null) {
      day.totalDistance = roundTo(lastKm, precision);
      anyUpdatedThisDay = true;
    }

    if (anyUpdatedThisDay) daysUpdated++;
  }

  await fs.writeFile(itinPath, JSON.stringify(itin, null, 2) + "\n", "utf8");
  // eslint-disable-next-line no-console
  console.log(
    `Updated ${daysUpdated} day(s); processed ${cyclingEventsUpdated} cycling event(s) in ${itinPath}`,
  );
}

await main();

