#!/usr/bin/env node
/**
 * grab_video_thumbnails.js
 * Download YouTube thumbnails for each video listed in an itinerary JSON.
 *
 * Requirements:
 *   - yt-dlp  (https://github.com/yt-dlp/yt-dlp)
 *
 * YouTube-facing yt-dlp calls are spaced by 10s (see scripts/lib/ytdlp_sleep.js) to limit 429s.
 *
 * Usage:
 *   node grab_video_thumbnails.js <path/to/itenary.json> [--day <n>]
 *
 * Output:
 *   thumbnails/itinerary_<timestamp>/day_XX_<videoTitle>/thumbnail.<ext>
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { existsSync, mkdirSync, readFileSync } from "fs";
import { join } from "path";
import { runYtdlpYoutubeRequest } from "./lib/ytdlp_sleep.js";

const execFileAsync = promisify(execFile);

const OUTPUT_DIR = "thumbnails";

function inferCycleFromItineraryPath(p) {
  const s = String(p ?? "").toLowerCase();
  if (s.includes("\\one\\") || s.includes("/one/")) return 1;
  if (s.includes("\\two\\") || s.includes("/two/")) return 2;
  return null;
}

function parseArgs(argv) {
  const args = { itineraryPath: null, day: null };
  const positional = [];
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--day") {
      const v = argv[i + 1];
      i++;
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid --day value: ${v}`);
      args.day = n;
      continue;
    }
    positional.push(a);
  }
  if (positional.length > 0) args.itineraryPath = positional[0];
  return args;
}

function loadItinerary(path) {
  const raw = readFileSync(path, "utf8");
  const data = JSON.parse(raw);
  if (!data || !Array.isArray(data.days)) {
    throw new Error("Itinerary JSON must have a top-level { days: [...] }.");
  }
  return data;
}

function localToolPath(name) {
  if (process.platform !== "win32") return null;
  const localExe = join(process.cwd(), `${name}.exe`);
  return existsSync(localExe) ? localExe : null;
}

async function resolveTool(name) {
  const local = localToolPath(name);
  if (local) {
    try {
      await execFileAsync(local, ["--version"]);
      return local;
    } catch {
      // fall back
    }
  }
  return name;
}

async function requireTool(name) {
  const tool = await resolveTool(name);
  try {
    await execFileAsync(tool, ["--version"]);
  } catch {
    throw new Error(
      `"${name}" not found. Install it and make sure it is on your PATH.\n` +
        "  → https://github.com/yt-dlp/yt-dlp#installation",
    );
  }
  return tool;
}

function sanitizePathSegment(s) {
  return String(s).trim().replace(/[\\/:*?"<>|]/g, "_").slice(0, 120) || "video";
}

async function main() {
  const { itineraryPath, day } = parseArgs(process.argv);
  if (!itineraryPath) {
    console.error("Usage: node grab_video_thumbnails.js <path/to/itenary.json> [--day <n>]");
    process.exit(1);
  }

  console.log("Checking dependencies…");
  const ytdlp = await requireTool("yt-dlp");

  const cycle = inferCycleFromItineraryPath(itineraryPath);

  const runStamp = new Date()
    .toISOString()
    .replace(/T/, "_")
    .replace(/:/g, "-")
    .slice(0, 19);
  const runDir = join(OUTPUT_DIR, `itinerary_${runStamp}`);
  mkdirSync(runDir, { recursive: true });
  console.log(`Output folder: ${runDir}\n`);

  const itinerary = loadItinerary(itineraryPath);
  const selectedDays = itinerary.days.filter((d) => (day ? d.day === day : true));
  if (selectedDays.length === 0) {
    throw new Error(day ? `No day ${day} found in itinerary.` : "No days found in itinerary.");
  }

  let passed = 0;
  let failed = 0;

  for (const d of selectedDays) {
    const youtubeUrl = d.youtube;
    if (!youtubeUrl) {
      console.log(`Day ${d.day}: no youtube url, skipping.`);
      continue;
    }

    let videoTitle = `day_${d.day}`;
    try {
      const { stdout } = await runYtdlpYoutubeRequest(() =>
        execFileAsync(ytdlp, ["--get-title", "--no-playlist", youtubeUrl]),
      );
      videoTitle = sanitizePathSegment(stdout.trim());
    } catch {
      videoTitle = sanitizePathSegment(videoTitle);
    }

    const dayDir = join(runDir, `day_${String(d.day).padStart(2, "0")}_${videoTitle}`);
    mkdirSync(dayDir, { recursive: true });

    const day2 = String(d.day).padStart(2, "0");
    const prefix = cycle ? `c${cycle}_d${day2}` : `d${day2}`;
    const outTemplate = join(dayDir, `${prefix}_thumbnail.%(ext)s`);

    process.stdout.write(`Day ${d.day}: downloading thumbnail… `);
    try {
      await runYtdlpYoutubeRequest(() =>
        execFileAsync(
          ytdlp,
          [
            "--no-playlist",
            "--skip-download",
            "--write-thumbnail",
            "--convert-thumbnails",
            "jpg",
            "-o",
            outTemplate,
            youtubeUrl,
          ],
          { windowsHide: true, maxBuffer: 10 * 1024 * 1024, timeout: 120000 },
        ),
      );
      console.log("✓");
      passed++;
    } catch (err) {
      console.log("✗  FAILED");
      console.error(`         ${err.message?.split("\n")[0]}`);
      failed++;
    }
  }

  console.log(`\nDone. ${passed} succeeded, ${failed} failed.`);
  console.log(`Thumbnails saved to: ${join(process.cwd(), runDir)}/`);
}

main().catch((err) => {
  console.error("\nFatal error:", err.message);
  process.exit(1);
});

