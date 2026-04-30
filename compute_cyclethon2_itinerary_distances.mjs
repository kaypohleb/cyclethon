import fs from "node:fs/promises";
import path from "node:path";

function normalizeLoose(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function roundKm(km) {
  if (km == null || !Number.isFinite(km)) return null;
  return Math.round(km * 1000) / 1000; // metre precision
}

async function loadJson(p) {
  return JSON.parse(await fs.readFile(p, "utf8"));
}

async function main() {
  const repoRoot = process.cwd();
  const itinPath = path.join(repoRoot, "traindata", "two", "itenary.json");
  const itin = await loadJson(itinPath);

  for (let dayIdx = 0; dayIdx < (itin.days?.length ?? 0); dayIdx++) {
    const day = itin.days[dayIdx];
    const dayNumber = day.day ?? dayIdx + 1;
    const dayJsonPath = path.join(
      repoRoot,
      "traindata",
      "two",
      "json",
      `Cyclethon 2 (Day ${dayNumber}).json`,
    );

    let dayJson;
    try {
      dayJson = await loadJson(dayJsonPath);
    } catch {
      // If the day route JSON is missing, skip distance enrichment for that day.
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
      // Fallbacks for start/end stops that don't have explicit waypoints in GPX.
      if (eventIndex === 0) return 0;
      if (eventIndex === events.length - 1) return lastKm;
      return null;
    };

    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (!e || e.type !== "cycling") continue;

      // Find bounding stops.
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
      const distKm =
        startKm != null && endKm != null ? Math.max(0, endKm - startKm) : null;

      e.startKm = roundKm(startKm);
      e.endKm = roundKm(endKm);
      e.distanceKm = roundKm(distKm);
    }

    // Optional: fill day.totalDistance if we can.
    if (day.totalDistance == null && lastKm != null) {
      day.totalDistance = roundKm(lastKm);
    }
  }

  await fs.writeFile(itinPath, JSON.stringify(itin, null, 2) + "\n", "utf8");
  // eslint-disable-next-line no-console
  console.log(`Updated cycling distances in ${itinPath}`);
}

await main();

