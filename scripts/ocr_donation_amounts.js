#!/usr/bin/env node
/**
 * ocr_donation_amounts.js
 *
 * OCR donation overlay (Raised / Goal) from frames produced by grab_donation_frames.js.
 *
 * Requires: ffmpeg (for optional crop/upscale), tesseract.js
 *
 * Usage:
 *   node scripts/ocr_donation_amounts.js <manifest.json | frames-dir> [options]
 *
 * Options:
 *   --output <file>     JSON output (default: donation_amounts.json next to manifest)
 *   --no-crop           OCR the full frame (default: crop + upscale top bar for OCR)
 *   --retry-offset <n>  Re-read sibling attempt images in same slot (default: 10, from manifest)
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { performance } from "node:perf_hooks";
import Tesseract from "tesseract.js";

const execFileAsync = promisify(execFile);

const VF_OCR =
  "crop=trunc(iw*0.68):trunc(ih*0.16):0:0,scale=2400:-2:flags=lanczos";

// ─── Parsing ──────────────────────────────────────────────────────────────────

function parseDonation(text) {
  const block = text.replace(/\r/g, "\n");
  const raisedM = block.match(/\b[Rr]aised\b\s*([£$¥€]\s*[\d,]+(?:\.\d{2})?)/);
  const goalM = block.match(/\b[Gg]oal\b\s*([£$¥€]\s*[\d,]+(?:\.\d{2})?)/);
  if (raisedM && goalM) {
    return {
      raised: raisedM[1].replace(/\s+/g, ""),
      goal: goalM[1].replace(/\s+/g, ""),
    };
  }
  const all = [...text.replace(/\n/g, " ").matchAll(/[£$¥€][\d,]+(?:\.\d{2})?/g)].map((m) => m[0]);
  if (all.length >= 2) return { raised: all[0], goal: all[1] };
  return { raised: null, goal: null };
}

function moneyNum(s) {
  if (!s) return null;
  const n = parseFloat(s.replace(/[£$¥€,\s]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function parseOk(raised, goal) {
  return raised != null && goal != null;
}

async function resolveFfmpeg() {
  const local = process.platform === "win32" ? join(process.cwd(), "ffmpeg.exe") : null;
  if (local && existsSync(local)) return local;
  return "ffmpeg";
}

/** Prepare image for OCR: optional crop/upscale via ffmpeg to a temp jpg. */
async function imageForOcr(ffmpeg, srcPath, tmpPath, useCrop) {
  if (!useCrop) return srcPath;
  await execFileAsync(
    ffmpeg,
    [
      "-hide_banner", "-loglevel", "error", "-nostdin",
      "-i", srcPath, "-an", "-vf", VF_OCR,
      "-frames:v", "1", "-q:v", "2", "-y", tmpPath,
    ],
    { windowsHide: true, timeout: 60_000 },
  );
  return tmpPath;
}

function loadManifest(inputPath) {
  const p = inputPath.endsWith(".json") ? inputPath : join(inputPath, "manifest.json");
  if (!existsSync(p)) {
    throw new Error(`Manifest not found: ${p}`);
  }
  const m = JSON.parse(readFileSync(p, "utf8"));
  if (!Array.isArray(m.slots)) {
    throw new Error("manifest.json must contain a slots array");
  }
  return { manifest: m, manifestPath: p, framesDir: m.outputDir ?? dirname(p) };
}

function parseArgs(argv) {
  const o = { input: null, output: null, useCrop: true };
  const pos = [];
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--output") { o.output = argv[++i]; continue; }
    if (a === "--no-crop") { o.useCrop = false; continue; }
    pos.push(a);
  }
  if (pos[0]) o.input = pos[0];
  return o;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const cfg = parseArgs(process.argv);
  if (!cfg.input) {
    console.error(
      "Usage: node scripts/ocr_donation_amounts.js <manifest.json | frames-dir> [--output file.json] [--no-crop]",
    );
    process.exit(1);
  }

  const { manifest, manifestPath, framesDir } = loadManifest(cfg.input);
  const output =
    cfg.output ?? join(dirname(manifestPath), "donation_amounts.json");
  const ffmpeg = await resolveFfmpeg();

  console.log(`Frames: ${framesDir}`);
  console.log(`Slots: ${manifest.slots.length}`);
  console.log(`OCR: ${cfg.useCrop ? "crop top bar + upscale" : "full frame"}\n`);

  const worker = await Tesseract.createWorker("eng");
  const runStarted = performance.now();
  const results = [];

  for (const slot of manifest.slots) {
    const schedTs = slot.scheduledTimestamp;
    const schedSec = slot.scheduledSeconds;
    const slotT0 = performance.now();
    const ocrAttempts = [];

    const tries = (slot.attempts ?? []).filter((a) => a.ok && a.imagePath && existsSync(a.imagePath));
    if (tries.length === 0) {
      results.push({
        scheduledTimestamp: schedTs,
        scheduledSeconds: schedSec,
        timeTakenMs: 0,
        parseSucceeded: false,
        raised: null,
        goal: null,
        raisedNumeric: null,
        goalNumeric: null,
        imagePath: null,
        attempts: [{ error: "no frame file" }],
      });
      console.log(`  ${schedTs}  (no frame)`);
      continue;
    }

    process.stdout.write(`  ${schedTs}  `);

    for (const t of tries) {
      const src = join(framesDir, t.imagePath);
      const ocrTmp = join(framesDir, `_ocr_${slot.slotIndex}_a${t.attemptIndex}.jpg`);

      const t0 = performance.now();
      try {
        const ocrInput = await imageForOcr(ffmpeg, src, ocrTmp, cfg.useCrop);
        const { data: { text } } = await worker.recognize(ocrInput);
        const ocrMs = Math.round(performance.now() - t0);
        const { raised, goal } = parseDonation(text);
        const ok = parseOk(raised, goal);
        ocrAttempts.push({
          attemptIndex: t.attemptIndex,
          seekSeconds: t.seekSeconds,
          seekTimestamp: t.seekTimestamp,
          imagePath: src,
          ocrMs,
          parseSucceeded: ok,
          raised,
          goal,
          raisedNumeric: moneyNum(raised),
          goalNumeric: moneyNum(goal),
          rawOcrText: text.trim(),
        });
        if (ok) {
          console.log(`✓  ${raised} / ${goal}  (${ocrMs}ms)`);
          break;
        }
      } catch (err) {
        ocrAttempts.push({
          attemptIndex: t.attemptIndex,
          imagePath: src,
          parseSucceeded: false,
          error: err.message?.split("\n")[0] ?? String(err),
        });
      }
    }

    const win = ocrAttempts.find((a) => a.parseSucceeded);
    if (!win) console.log("… no parse");

    results.push({
      scheduledTimestamp: schedTs,
      scheduledSeconds: schedSec,
      timeTakenMs: Math.round(performance.now() - slotT0),
      imagePath: win?.imagePath ?? tries[0]?.imagePath ?? null,
      attempts: ocrAttempts,
      raised: win?.raised ?? null,
      goal: win?.goal ?? null,
      raisedNumeric: win?.raisedNumeric ?? null,
      goalNumeric: win?.goalNumeric ?? null,
      parseSucceeded: Boolean(win),
      resolvedSeekTimestamp: win?.seekTimestamp ?? null,
      resolvedSeekSeconds: win?.seekSeconds ?? null,
    });
  }

  await worker.terminate();

  const out = {
    ...manifest,
    ocrGeneratedAt: new Date().toISOString(),
    ocrCropOverlay: cfg.useCrop,
    totalOcrMs: Math.round(performance.now() - runStarted),
    frames: results,
  };
  delete out.slots;

  writeFileSync(output, JSON.stringify(out, null, 2));
  console.log(`\nDone → ${output}`);
}

main().catch((e) => {
  console.error("\nFatal:", e.message);
  process.exit(1);
});
