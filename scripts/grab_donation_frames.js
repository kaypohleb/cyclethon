#!/usr/bin/env node
/**
 * grab_donation_frames.js
 *
 * Grab full-resolution JPEG frames from a YouTube VOD on a schedule.
 * Fetches a fresh stream URL per frame to avoid expiry, and uses
 * ffmpeg input-side seek with a short duration cap for speed.
 *
 * Requires: yt-dlp, ffmpeg
 *
 * Usage:
 *   node scripts/grab_donation_frames.js <youtube-url> [options]
 *
 * Options:
 *   --start <time>       First sample (seconds, MM:SS, or HH:MM:SS). Default: 0
 *   --end <time>         Last sample, inclusive. Required if yt-dlp has no duration.
 *   --interval <sec>     Seconds between samples. Default: 60
 *   --limit <n>          Max number of samples from --start
 *   --output-dir <path>  Folder for frames + manifest (default: frames/donation_<timestamp>)
 *   --cookies <file>     Netscape cookies for yt-dlp
 *   --cookies-from-browser [name]
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { performance } from "node:perf_hooks";
import { runYtdlpYoutubeRequest } from "./lib/ytdlp_sleep.js";

const execFileAsync = promisify(execFile);

const JPEG_QUALITY = "2";
const FFMPEG_TIMEOUT_MS = 120_000;
const RETRY_STEP_SEC = 10;
const MAX_ATTEMPTS = 3;
const INTERVAL_DEFAULT = 60;
const TARGET_HEIGHT = 720;

// How many seconds ffmpeg is allowed to read past the seek point before
// giving up. Keeps each grab fast — we only need one frame.
const FFMPEG_READ_WINDOW_SEC = 30;

const YOUTUBE_CLIENTS = ["android", "android_vr", "tv_embedded", "web_embedded", "mweb"];

// ─── Time helpers ─────────────────────────────────────────────────────────────

function parseTime(s, flag) {
  const raw = String(s ?? "").trim();
  if (!raw) throw new Error(`${flag} requires a value`);
  if (/^\d+$/.test(raw)) return parseInt(raw, 10);
  const p = raw.split(":").map((x) => Number(x.trim()));
  if (p.length === 2 && p.every(Number.isFinite)) return p[0] * 60 + p[1];
  if (p.length === 3 && p.every(Number.isFinite)) return p[0] * 3600 + p[1] * 60 + p[2];
  throw new Error(`Invalid ${flag}: ${s}`);
}

function fmtTime(sec) {
  const s = Math.max(0, Math.trunc(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

function tsToFilename(ts) { return ts.replace(/:/g, "-"); }
function padSeconds6(n)   { return String(Math.max(0, Math.trunc(n))).padStart(6, "0"); }

// ─── Tool resolution ──────────────────────────────────────────────────────────

function localExe(name) {
  if (process.platform !== "win32") return null;
  const p = join(process.cwd(), `${name}.exe`);
  return existsSync(p) ? p : null;
}

async function resolveTool(name) {
  const local = localExe(name);
  if (local) {
    try { await execFileAsync(local, name === "ffmpeg" ? ["-version"] : ["--version"]); return local; }
    catch { /* fall through */ }
  }
  return name;
}

async function requireTool(name) {
  const t = await resolveTool(name);
  try { await execFileAsync(t, name === "ffmpeg" ? ["-version"] : ["--version"]); return t; }
  catch { throw new Error(`${name} not found on PATH`); }
}

function normalizeUrl(raw) {
  try {
    const u = new URL(String(raw).trim());
    if (u.hostname === "youtu.be") return `${u.origin}${u.pathname}`;
    if (/youtube\.com$/i.test(u.hostname.replace(/^www\./, "")) || u.hostname === "m.youtube.com") {
      u.searchParams.delete("si");
      u.searchParams.delete("feature");
      return u.toString();
    }
  } catch { /* keep */ }
  return String(raw).trim();
}

// ─── yt-dlp helpers ───────────────────────────────────────────────────────────

async function ytdlpDuration(ytdlp, url, extra) {
  try {
    const { stdout } = await runYtdlpYoutubeRequest(() =>
      execFileAsync(ytdlp,
        ["--dump-single-json", "--no-playlist", "--skip-download", ...extra, url],
        { windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 120_000 }),
    );
    const d = Number(JSON.parse(stdout).duration);
    return Number.isFinite(d) && d > 0 ? Math.floor(d) : null;
  } catch { return null; }
}

function clientArgs(client, extra) {
  return client ? ["--extractor-args", `youtube:player_client=${client}`, ...extra] : extra;
}

/**
 * Get a fresh direct stream URL for the given seek position.
 * yt-dlp is called fresh each time so the signed URL never expires.
 * We try multiple clients until one works.
 */
async function getFreshStreamUrl(ytdlp, url, ytdlpExtra) {
  const clients = [...YOUTUBE_CLIENTS, null];
  let lastErr = "";

  for (const client of clients) {
    const tag = client ?? "default";
    try {
      const args = [
        "-f", `bestvideo[height<=${TARGET_HEIGHT}][ext=mp4]/bestvideo[height<=${TARGET_HEIGHT}]/bestvideo`,
        "--get-url",
        "--no-playlist",
        ...clientArgs(client, ytdlpExtra),
        url,
      ];
      const { stdout } = await runYtdlpYoutubeRequest(() =>
        execFileAsync(ytdlp, args, {
          windowsHide: true, maxBuffer: 10 * 1024 * 1024, timeout: 60_000,
        }),
      );
      const streamUrl = stdout.trim().split("\n").map((s) => s.trim()).filter(Boolean)[0];
      if (streamUrl) return { streamUrl, client: tag };
      lastErr = `${tag}: empty URL`;
    } catch (e) {
      lastErr = `${tag}: ${e.message?.split("\n")[0] ?? e}`;
    }
  }
  return { streamUrl: null, lastErr };
}

/**
 * Grab one frame from a direct stream URL using ffmpeg.
 *
 * Key flags:
 *   -ss <seek>   INPUT-side seek — ffmpeg jumps to the nearest keyframe before
 *                the target, then decodes forward. Much faster than output-side.
 *   -t <window>  Stop reading after this many seconds. Without this ffmpeg
 *                would buffer the entire remaining stream looking for a keyframe.
 *   -vframes 1   Output exactly one frame then exit.
 */
async function grabFrame(ffmpeg, streamUrl, seekSec, outputPath) {
  const args = [
    "-hide_banner", "-loglevel", "error", "-nostdin",
    "-rw_timeout", "30000000",          // 30 s socket timeout (µs)
    "-ss", String(seekSec),             // input-side seek (fast)
    "-i", streamUrl,
    "-t", String(FFMPEG_READ_WINDOW_SEC), // bail out after window
    "-an",
    "-vframes", "1",
    "-q:v", JPEG_QUALITY,
    "-y", outputPath,
  ];

  await execFileAsync(ffmpeg, args, {
    timeout: FFMPEG_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
}

async function probeImageSize(ffmpeg, imagePath) {
  try {
    await execFileAsync(ffmpeg, ["-hide_banner", "-i", imagePath],
      { windowsHide: true, maxBuffer: 512 * 1024, timeout: 15_000 });
  } catch (e) {
    const m = (e.stderr?.toString() ?? "").match(/(\d{2,5})x(\d{2,5})/);
    if (m) return { width: Number(m[1]), height: Number(m[2]) };
  }
  return null;
}

// ─── CLI ──────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const o = { url: null, start: 0, end: null, interval: INTERVAL_DEFAULT, limit: null, outputDir: null, ytdlpExtra: [] };
  const pos = [];
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--start")    { o.start    = parseTime(argv[++i], "--start"); continue; }
    if (a === "--end")      { o.end      = parseTime(argv[++i], "--end");   continue; }
    if (a === "--interval") { o.interval = Number(argv[++i]);               continue; }
    if (a === "--limit")    { o.limit    = Number(argv[++i]);               continue; }
    if (a === "--output-dir") { o.outputDir = argv[++i];                    continue; }
    if (a === "--cookies-from-browser") {
      const v = argv[i + 1];
      if (v && !v.startsWith("--")) { i++; o.ytdlpExtra.push("--cookies-from-browser", v); }
      else o.ytdlpExtra.push("--cookies-from-browser", "chrome");
      continue;
    }
    if (a === "--cookies") {
      const v = argv[++i];
      if (!existsSync(v)) throw new Error(`Cookies not found: ${v}`);
      o.ytdlpExtra.push("--cookies", v);
      continue;
    }
    pos.push(a);
  }
  if (pos[0]) o.url = pos[0];
  return o;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const cfg = parseArgs(process.argv);
  if (!cfg.url) {
    console.error("Usage: node scripts/grab_donation_frames.js <youtube-url> [--start T] [--end T] [--interval 60] [--output-dir dir]");
    process.exit(1);
  }
  if (!Number.isFinite(cfg.interval) || cfg.interval <= 0) throw new Error("--interval must be positive");

  const url = normalizeUrl(cfg.url);
  const runStamp = new Date().toISOString().replace(/T/, "_").replace(/:/g, "-").slice(0, 19);
  const outDir = cfg.outputDir ?? join("frames", `donation_${runStamp}`);

  if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  console.log(`Output: ${outDir}`);

  console.log("Checking yt-dlp and ffmpeg…");
  const ytdlp = await requireTool("yt-dlp");
  const ffmpeg = await requireTool("ffmpeg");

  const ytDur = await ytdlpDuration(ytdlp, url, cfg.ytdlpExtra);
  if (ytDur != null) console.log(`Duration: ${fmtTime(ytDur)} (${ytDur}s)`);
  else console.log("Duration: unknown — use --end");

  if (ytDur == null && cfg.end == null) throw new Error("Pass --end when yt-dlp cannot read duration");

  const endAbs   = cfg.end != null && ytDur != null ? Math.min(cfg.end, ytDur) : cfg.end ?? ytDur;
  const startAbs = cfg.start;
  if (startAbs >= endAbs) throw new Error("--start must be before --end");

  const maxSlots  = Math.floor((endAbs - startAbs) / cfg.interval) + 1;
  const slotCount = cfg.limit != null && cfg.limit > 0 ? Math.min(cfg.limit, maxSlots) : maxSlots;

  console.log(`Grabbing ${slotCount} frame(s): ${fmtTime(startAbs)} → ${fmtTime(endAbs)}, every ${cfg.interval}s (target ${TARGET_HEIGHT}p)\n`);

  const runStarted = performance.now();
  const slots = [];

  for (let i = 0; i < slotCount; i++) {
    const schedSec = startAbs + i * cfg.interval;
    const schedTs  = fmtTime(schedSec);
    const slotT0   = performance.now();
    const attempts = [];

    for (let a = 0; a < MAX_ATTEMPTS; a++) {
      const seekSec = schedSec + a * RETRY_STEP_SEC;
      if (seekSec > endAbs) {
        attempts.push({ attemptIndex: a, seekSeconds: seekSec, skipped: true, reason: "past --end" });
        break;
      }
      const seekTs    = fmtTime(seekSec);
      const filename  = `s${padSeconds6(seekSec)}_t${tsToFilename(seekTs)}_a${a}.jpg`;
      const imagePath = join(outDir, filename);

      if (a === 0) process.stdout.write(`  [${i + 1}/${slotCount}] ${schedTs}  `);
      else         process.stdout.write(`       +${a * RETRY_STEP_SEC}s (${seekTs})  `);

      // Fresh URL per frame — avoids signed URL expiry on long VODs
      process.stdout.write("(getting URL…) ");
      const { streamUrl, client, lastErr } = await getFreshStreamUrl(ytdlp, url, cfg.ytdlpExtra);
      if (!streamUrl) {
        const msg = `Could not resolve stream URL: ${lastErr}`;
        attempts.push({ attemptIndex: a, seekSeconds: seekSec, seekTimestamp: seekTs, ok: false, error: msg });
        console.log(`✗  ${msg}`);
        break;
      }
      process.stdout.write("(grabbing frame…) ");

      const t0 = performance.now();
      try {
        await grabFrame(ffmpeg, streamUrl, seekSec, imagePath);
        const grabMs = Math.round(performance.now() - t0);
        attempts.push({ attemptIndex: a, seekSeconds: seekSec, seekTimestamp: seekTs, imagePath: filename, grabMs, ok: true, client });
        console.log(`✓  ${filename}  (${grabMs}ms)`);

        if (i === 0 && a === 0) {
          const dim = await probeImageSize(ffmpeg, imagePath);
          if (dim) {
            console.log(`       saved frame size: ${dim.width}x${dim.height}`);
            if (dim.height < TARGET_HEIGHT) console.warn(`       warning: frame height < ${TARGET_HEIGHT}`);
          }
        }
        break;
      } catch (err) {
        const msg = err.stderr?.toString?.()?.trim()?.split("\n").pop() ?? err.message;
        attempts.push({ attemptIndex: a, seekSeconds: seekSec, seekTimestamp: seekTs, imagePath: filename, grabMs: Math.round(performance.now() - t0), ok: false, error: msg });
        console.log(`✗  ${msg}`);
      }
    }

    slots.push({
      slotIndex: i,
      scheduledSeconds: schedSec,
      scheduledTimestamp: schedTs,
      timeTakenMs: Math.round(performance.now() - slotT0),
      attempts,
      imagePath: attempts.find((x) => x.ok)?.imagePath ?? null,
    });
  }

  const manifest = {
    youtubeUrl: url,
    generatedAt: new Date().toISOString(),
    mode: "fresh-url-per-frame",
    targetHeight: TARGET_HEIGHT,
    intervalSeconds: cfg.interval,
    startSeconds: startAbs,
    endSeconds: endAbs,
    ytDlpDurationSeconds: ytDur,
    outputDir: outDir,
    totalGrabMs: Math.round(performance.now() - runStarted),
    slots,
  };

  const manifestPath = join(outDir, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  console.log(`\nDone. Manifest: ${manifestPath}`);
  console.log(`Next: node scripts/ocr_donation_amounts.js "${manifestPath}"`);
}

main().catch((e) => {
  console.error("\nFatal:", e.message);
  process.exit(1);
});