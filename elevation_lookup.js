#!/usr/bin/env node
/**
 * elevation_lookup.js
 *
 * Reads coordinates in [longitude, latitude, z] format (space/comma separated),
 * queries the Open Elevation API, and writes results to a CSV file.
 *
 * Usage:
 *   node elevation_lookup.js <input_file> [options]
 *
 * Options:
 *   --limit <n>       Only process the first N coordinates (default: all)
 *   --batch <n>       Number of coordinates per API request (default: 100)
 *   --output <file>   Output JSON filename (default: elevation_results.json)
 *   --delay <ms>      Delay between API requests in ms (default: 200)
 *
 * Examples:
 *   node elevation_lookup.js coords.txt
 *   node elevation_lookup.js coords.txt --limit 50
 *   node elevation_lookup.js coords.txt --limit 100 --output results.csv --batch 50
 */

const fs = require("fs");
const path = require("path");
const https = require("https");

// ── Argument parsing ────────────────────────────────────────────────────────

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = {
    inputFile: null,
    limit: Infinity,
    batchSize: 100,
    outputFile: "elevation_results.json",
    delay: 200,
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--limit":
        opts.limit = parseInt(args[++i], 10);
        break;
      case "--batch":
        opts.batchSize = parseInt(args[++i], 10);
        break;
      case "--output":
        opts.outputFile = args[++i];
        break;
      case "--delay":
        opts.delay = parseInt(args[++i], 10);
        break;
      default:
        if (!args[i].startsWith("--")) opts.inputFile = args[i];
    }
  }

  return opts;
}

// ── Coordinate parser ────────────────────────────────────────────────────────

/**
 * Parses lines in "longitude,latitude[,z]" or whitespace-separated format.
 * Swaps to {lat, lng} for the API call.
 */
function parseCoordinates(text, limit) {
  const coords = [];

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;

    // Split on comma and/or whitespace
    const parts = line.split(/[\s,]+/).filter(Boolean);
    if (parts.length < 2) continue;

    const lng = parseFloat(parts[0]);
    const lat = parseFloat(parts[1]);

    if (isNaN(lat) || isNaN(lng)) continue;

    coords.push({ lat, lng });
    if (coords.length >= limit) break;
  }

  return coords;
}

// ── API call ─────────────────────────────────────────────────────────────────

function fetchElevation(locations) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ locations });

    const options = {
      hostname: "api.open-elevation.com",
      path: "/api/v1/lookup",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    };

    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          const json = JSON.parse(data);
          if (json.results) resolve(json.results);
          else reject(new Error(`Unexpected API response: ${data}`));
        } catch (e) {
          reject(new Error(`JSON parse error: ${e.message}\nBody: ${data}`));
        }
      });
    });

    req.on("error", reject);
    req.setTimeout(30000, () => {
      req.destroy();
      reject(new Error("Request timed out"));
    });

    req.write(body);
    req.end();
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function chunk(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

// ── JSON writer ───────────────────────────────────────────────────────────────

function buildJson(results) {
  const data = results.map((r, i) => ({
    index: i + 1,
    latitude: r.latitude,
    longitude: r.longitude,
    elevation_m: r.elevation,
  }));
  return JSON.stringify(data, null, 2) + "\n";
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs();

  if (!opts.inputFile) {
    console.error(
      "Usage: node elevation_lookup.js <input_file> [--limit N] [--batch N] [--output FILE] [--delay MS]"
    );
    process.exit(1);
  }

  if (!fs.existsSync(opts.inputFile)) {
    console.error(`File not found: ${opts.inputFile}`);
    process.exit(1);
  }

  const text = fs.readFileSync(opts.inputFile, "utf8");
  const coords = parseCoordinates(text, opts.limit);

  if (coords.length === 0) {
    console.error("No valid coordinates found in input file.");
    process.exit(1);
  }

  console.log(`Parsed ${coords.length} coordinate(s).`);
  console.log(
    `Querying Open Elevation API in batches of ${opts.batchSize} (delay: ${opts.delay}ms)…\n`
  );

  const batches = chunk(coords, opts.batchSize);
  const allResults = [];

  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    const batchNum = i + 1;
    process.stdout.write(
      `  Batch ${batchNum}/${batches.length} (${batch.length} points)… `
    );

    try {
      const results = await fetchElevation(batch);
      allResults.push(...results);
      console.log(`✓  (${results.length} elevations received)`);
    } catch (err) {
      console.error(`✗  ERROR: ${err.message}`);
      // Push placeholders so row numbers stay aligned
      for (const c of batch) {
        allResults.push({ latitude: c.lat, longitude: c.lng, elevation: "N/A" });
      }
    }

    if (i < batches.length - 1) await sleep(opts.delay);
  }

  const json = buildJson(allResults);
  fs.writeFileSync(opts.outputFile, json, "utf8");

  console.log(`\nDone! ${allResults.length} rows written to: ${opts.outputFile}`);
}

main().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
