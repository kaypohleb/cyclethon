#!/usr/bin/env node
/**
 * grab_video_frames.js
 * Grab frames from YouTube videos at timestamps from an itinerary JSON.
 *
 * Requirements:
 *   - yt-dlp  (https://github.com/yt-dlp/yt-dlp)
 *   - ffmpeg  (https://ffmpeg.org)
 *
 * YouTube-facing yt-dlp calls are spaced by 10s (see scripts/lib/ytdlp_sleep.js) to limit 429s.
 *
 * Usage:
 *   node grab_video_frames.js <path/to/itenary.json> [--day <n>] [--all-events] [--stops-only]
 *                             [--cycling-only] [--cookies-from-browser [browser]] [--cookies <file>]
 *
 * Cookie options run only after anonymous attempts fail, so a broken
 * --cookies-from-browser (e.g. Edge DB locked; see yt-dlp#7271) does not block
 * android/web_embedded fallbacks.
 *
 * If YouTube returns "Sign in" / bot checks: close the browser and retry, or use
 *   --cookies cookies.txt
 * (Netscape format; export via browser extension). Or --cookies-from-browser chrome
 *
 * Defaults:
 *   - grabs `type: "stop"` and `type: "cycling"` events
 *   - `--stops-only` → only stops (old behavior)
 *   - `--cycling-only` → only `type: "cycling"` events
 *   - `--all-events` → every event regardless of type
 *   - processes all days (use --day to restrict)
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { existsSync, mkdirSync, readFileSync } from "fs";
import { join } from "path";
import { runYtdlpYoutubeRequest } from "./lib/ytdlp_sleep.js";

const execFileAsync = promisify(execFile);

// ─── CONFIG ──────────────────────────────────────────────────────────────────

/** Base directory under which a per-run folder will be created. */
const OUTPUT_DIR = "frames";

/**
 * JPEG quality: 1 (best) – 31 (worst).
 * 2 is near-lossless and a good default.
 */
const JPEG_QUALITY = "2";

/**
 * Precise seek mode.
 *
 * false (default) — fast keyframe seek.
 *   Lands on the nearest keyframe, typically within a few seconds of the
 *   requested timestamp. Fastest; downloads minimal data.
 *
 * true — exact seek.
 *   Decodes from the previous keyframe to the exact timestamp.
 *   Slower and downloads a bit more data, but frame-accurate.
 */
const PRECISE_SEEK = false;

// ─── HELPERS ─────────────────────────────────────────────────────────────────

/** Convert any HH:MM:SS / MM:SS / raw-seconds string to "HH-MM-SS" for filenames. */
function tsToFilename(ts) {
  return ts.replace(/:/g, "-");
}

function padSeconds6(n) {
  const v = Math.max(0, Number(n) || 0);
  return String(Math.trunc(v)).padStart(6, "0");
}

function parseTimestampToSeconds(ts) {
  // Accept "HH:MM:SS" or "MM:SS"
  if (typeof ts !== "string") return null;
  const parts = ts.split(":").map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const [a, b, c] = nums;
  if (parts.length === 2) return Math.trunc(a * 60 + b);
  return Math.trunc(a * 3600 + b * 60 + c);
}

/** Strip share tracking and normalize youtu.be / youtube.com URLs for yt-dlp. */
function normalizeYoutubeUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return raw;
  try {
    const u = new URL(raw.trim());
    if (u.hostname === "youtu.be") {
      return `${u.origin}${u.pathname}`;
    }
    if (u.hostname === "www.youtube.com" || u.hostname === "youtube.com" || u.hostname === "m.youtube.com") {
      u.searchParams.delete("si");
      u.searchParams.delete("feature");
      return u.toString();
    }
  } catch {
    /* ignore */
  }
  return raw.trim();
}

/**
 * Ask yt-dlp for a direct media URL ffmpeg can read (video stream).
 * Tries several format strings and extractor fallbacks (YouTube often needs a non-default client).
 */
async function resolveYoutubeStreamUrlOnce(ytdlpPath, youtubeUrl, ytdlpExtra = []) {
  const url = normalizeYoutubeUrl(youtubeUrl);
  const injectExtra = (parts) => {
    const u = parts[parts.length - 1];
    return [...parts.slice(0, -1), ...ytdlpExtra, u];
  };
  const attempts = [
    { label: "best[ext=mp4]/best", args: injectExtra(["-f", "best[ext=mp4]/best", "--get-url", "--no-playlist", url]) },
    {
      label: "bv*+ba/b (video URL = line 1)",
      args: injectExtra(["-f", "bv*+ba/b", "--get-url", "--no-playlist", url]),
    },
    { label: "format 18 (360p mp4)", args: injectExtra(["-f", "18", "--get-url", "--no-playlist", url]) },
    {
      label: "best + android client",
      args: injectExtra([
        "-f",
        "best/bestvideo+bestaudio",
        "--get-url",
        "--no-playlist",
        "--extractor-args",
        "youtube:player_client=android",
        url,
      ]),
    },
    {
      label: "best + web_embedded client",
      args: injectExtra([
        "-f",
        "best/bestvideo+bestaudio",
        "--get-url",
        "--no-playlist",
        "--extractor-args",
        "youtube:player_client=web_embedded",
        url,
      ]),
    },
    // "-f b" = best pre-merged only; avoids yt-dlp warning spam for "-f best"
    { label: "b (pre-merged best)", args: injectExtra(["-f", "b", "--get-url", "--no-playlist", url]) },
  ];

  let lastErr = "";
  for (const { label, args } of attempts) {
    try {
      const { stdout, stderr } = await runYtdlpYoutubeRequest(() =>
        execFileAsync(ytdlpPath, args, {
          windowsHide: true,
          maxBuffer: 10 * 1024 * 1024,
          timeout: 120000,
        }),
      );
      const urls = stdout
        .trim()
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      if (urls.length > 0) {
        return { streamUrl: urls[0], urlUsed: url, attempt: label };
      }
      if (stderr) lastErr = stderr.trim();
    } catch (e) {
      const stderr = e.stderr?.toString?.() ?? "";
      const msg = e.message?.split("\n")[0] ?? String(e);
      lastErr = [stderr.trim(), msg].filter(Boolean).join("\n");
    }
  }
  return { streamUrl: null, urlUsed: url, lastErr: lastErr || "(no stderr)" };
}

/** Try without cookie flags first; only then apply --cookies / --cookies-from-browser. */
async function resolveYoutubeStreamUrl(ytdlpPath, youtubeUrl, ytdlpExtra = []) {
  const pass1 = await resolveYoutubeStreamUrlOnce(ytdlpPath, youtubeUrl, []);
  if (pass1.streamUrl) {
    return { ...pass1, cookiePass: "none" };
  }
  if (ytdlpExtra.length === 0) {
    return { ...pass1, cookiePass: "none" };
  }
  const pass2 = await resolveYoutubeStreamUrlOnce(ytdlpPath, youtubeUrl, ytdlpExtra);
  if (pass2.streamUrl) {
    return { ...pass2, cookiePass: "with cookies" };
  }
  const lastErr =
    `[anonymous attempts]\n${pass1.lastErr}\n\n` +
    `[with ${ytdlpExtra.join(" ")}]\n${pass2.lastErr}`;
  return { streamUrl: null, urlUsed: pass1.urlUsed, lastErr, attempt: null, cookiePass: "failed" };
}

function includeEventForFrames(e, allEvents, stopsOnly, cyclingOnly) {
  if (allEvents) return true;
  if (stopsOnly) return e?.type === "stop";
  if (cyclingOnly) return e?.type === "cycling";
  return e?.type === "stop" || e?.type === "cycling";
}

function parseArgs(argv) {
  const args = {
    itineraryPath: null,
    day: null,
    allEvents: false,
    stopsOnly: false,
    cyclingOnly: false,
    ytdlpExtra: [],
  };
  const positional = [];
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--day") {
      const v = argv[i + 1];
      i++;
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error(`Invalid --day value: ${v}`);
      }
      args.day = n;
      continue;
    }
    if (a === "--cookies-from-browser") {
      const v = argv[i + 1];
      if (v && !v.startsWith("--")) {
        i++;
        args.ytdlpExtra.push("--cookies-from-browser", v);
      } else {
        args.ytdlpExtra.push("--cookies-from-browser", "chrome");
      }
      continue;
    }
    if (a === "--cookies") {
      const v = argv[i + 1];
      if (!v || v.startsWith("--")) {
        throw new Error("--cookies requires a path to a Netscape cookies.txt file");
      }
      i++;
      if (!existsSync(v)) {
        throw new Error(`Cookies file not found: ${v}`);
      }
      args.ytdlpExtra.push("--cookies", v);
      continue;
    }
    if (a === "--all-events") {
      args.allEvents = true;
      args.stopsOnly = false;
      args.cyclingOnly = false;
      continue;
    }
    if (a === "--stops-only") {
      args.stopsOnly = true;
      args.allEvents = false;
      args.cyclingOnly = false;
      continue;
    }
    if (a === "--cycling-only") {
      args.cyclingOnly = true;
      args.stopsOnly = false;
      args.allEvents = false;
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
  // Prefer local binaries in repo root on Windows, but fall back to PATH if the
  // local binary exists but cannot execute (missing DLLs, wrong arch, etc.).
  const local = localToolPath(name);
  if (local) {
    try {
      await execFileAsync(local, name === "ffmpeg" ? ["-version"] : ["--version"]);
      return local;
    } catch {
      // fall back
    }
  }
  return name;
}

/** Resolve the path of a CLI tool, throwing a clear error if missing. */
async function requireTool(name) {
  const tool = await resolveTool(name);
  try {
    await execFileAsync(tool, name === "ffmpeg" ? ["-version"] : ["--version"]);
  } catch {
    throw new Error(
      `"${name}" not found. Install it and make sure it is on your PATH.\n` +
        (name === "yt-dlp"
          ? "  → https://github.com/yt-dlp/yt-dlp#installation"
          : "  → https://ffmpeg.org/download.html"),
    );
  }
}

/**
 * Use ffmpeg to seek to `timestamp` in `streamUrl` and save one JPEG frame.
 *
 * With PRECISE_SEEK = false  →  -ss before -i  (fast keyframe seek)
 * With PRECISE_SEEK = true   →  -ss after  -i  (slow but frame-accurate)
 */
async function grabFrame(streamUrl, timestamp, outputPath) {
  const args = PRECISE_SEEK
    ? [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-rw_timeout",
        "60000000",
        "-i",
        streamUrl,
        "-ss",
        timestamp, // seek AFTER opening (exact but slower)
        "-an",
        "-vframes",
        "1",
        "-q:v", JPEG_QUALITY,
        "-y",
        outputPath,
      ]
    : [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-rw_timeout",
        "60000000",
        "-ss",
        timestamp, // seek BEFORE opening (fast keyframe seek)
        "-i",
        streamUrl,
        "-an",
        "-vframes",
        "1",
        "-q:v", JPEG_QUALITY,
        "-y",
        outputPath,
      ];

  await execFileAsync(await resolveTool("ffmpeg"), args, {
    timeout: 120000,
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
}

// ─── MAIN ────────────────────────────────────────────────────────────────────

async function main() {
  const { itineraryPath, day, allEvents, stopsOnly, cyclingOnly, ytdlpExtra } = parseArgs(process.argv);
  if (!itineraryPath) {
    console.error(
      "Usage: node grab_video_frames.js <path/to/itenary.json> [--day <n>] [--all-events] [--stops-only] [--cycling-only] [--cookies-from-browser [browser]] [--cookies <file>]",
    );
    process.exit(1);
  }

  // Validate dependencies up front.
  console.log("Checking dependencies…");
  await requireTool("yt-dlp");
  const ytdlpPath = await resolveTool("yt-dlp");
  await requireTool("ffmpeg");

  const runStamp = new Date().toISOString().replace(/T/, "_").replace(/:/g, "-").slice(0, 19);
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

    const events = Array.isArray(d.events) ? d.events : [];
    const targets = events
      .filter((e) => includeEventForFrames(e, allEvents, stopsOnly, cyclingOnly))
      .map((e) => {
        const timestamp = typeof e?.timestamp === "string" ? e.timestamp : "";
        const seconds =
          Number.isFinite(Number(e?.seconds)) ? Number(e.seconds) : parseTimestampToSeconds(timestamp);
        return { timestamp, seconds };
      })
      .filter((t) => typeof t.timestamp === "string" && t.timestamp.length > 0 && t.seconds != null);

    if (targets.length === 0) {
      console.log(`Day ${d.day}: no timestamps, skipping.`);
      continue;
    }

    const dayDir = join(runDir, `day_${String(d.day).padStart(2, "0")}`);
    mkdirSync(dayDir, { recursive: true });

    // Resolve stream URL once per day/video — reused for every frame grab.
    console.log(`Day ${d.day}: resolving stream URL (no download)…`);
    const { streamUrl, urlUsed, attempt, lastErr, cookiePass } = await resolveYoutubeStreamUrl(
      ytdlpPath,
      youtubeUrl,
      ytdlpExtra,
    );
    if (!streamUrl) {
      const hint =
        "\n  Tips: run `yt-dlp -U`. If --cookies-from-browser fails (Edge/Chrome DB locked), " +
        "fully quit the browser or use `--cookies cookies.txt` (Netscape format). " +
        "See https://github.com/yt-dlp/yt-dlp/issues/7271";
      const errTail = 6000;
      throw new Error(
        `Day ${d.day}: could not retrieve a stream URL from yt-dlp.\n` +
          `  URL: ${urlUsed}\n` +
          (lastErr ? `  yt-dlp:\n${lastErr.slice(0, errTail)}${lastErr.length > errTail ? "\n…" : ""}\n` : "") +
          hint,
      );
    }
    const cookieNote = cookiePass === "with cookies" ? " + cookies" : "";
    console.log(`Day ${d.day}: stream URL obtained ✓ (${attempt}${cookieNote})`);

    // Grab frames sequentially to avoid hammering the CDN.
    for (const { timestamp: ts, seconds } of targets) {
      const filename = `s${padSeconds6(seconds)}_t${tsToFilename(ts)}.jpg`;
      const outputPath = join(dayDir, filename);
      process.stdout.write(`  Day ${d.day} [${ts}]  Grabbing frame… `);

      try {
        await grabFrame(streamUrl, ts, outputPath);
        console.log(`✓  ${outputPath}`);
        passed++;
      } catch (err) {
        console.log(`✗  FAILED`);
        console.error(`         ${err.message?.split("\n")[0]}`);
        failed++;
      }
    }
  }

  console.log(`\nDone. ${passed} succeeded, ${failed} failed.`);
  console.log(`Frames saved to: ${join(process.cwd(), runDir)}/`);
}

main().catch((err) => {
  console.error("\nFatal error:", err.message);
  process.exit(1);
});