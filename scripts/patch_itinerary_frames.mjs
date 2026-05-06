#!/usr/bin/env node
/**
 * Sync ev.frame in itenary.json from frames/<one|two>/day_XX/sSSSSSS_tHH-MM-SS.jpg
 * Usage: node patch_itinerary_frames.mjs one
 *        node patch_itinerary_frames.mjs two
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";

const cycle = process.argv[2] ?? "two";
if (cycle !== "one" && cycle !== "two") {
  console.error("Usage: node patch_itinerary_frames.mjs <one|two>");
  process.exit(1);
}

const root = process.cwd();
const framesRoot = join(root, "frames", cycle);
const itPath = join(root, "traindata", cycle, "itenary.json");

/** @type {Map<string, string>} key "day|seconds" -> posix path */
const byDaySec = new Map();

if (existsSync(framesRoot)) {
  for (const ent of readdirSync(framesRoot, { withFileTypes: true })) {
    if (!ent.isDirectory() || !/^day_\d{2}$/.test(ent.name)) continue;
    const dayNum = parseInt(ent.name.slice(4), 10);
    const dpath = join(framesRoot, ent.name);
    for (const f of readdirSync(dpath)) {
      if (!f.endsWith(".jpg") || f === "thumbnail.jpg") continue;
      const m = f.match(/^s(\d{6})_t\d{2}-\d{2}-\d{2}\.jpg$/);
      if (!m) continue;
      const sec = parseInt(m[1], 10);
      const rel = join("frames", cycle, ent.name, f).split("\\").join("/");
      const key = `${dayNum}|${sec}`;
      if (!byDaySec.has(key)) byDaySec.set(key, rel);
    }
  }
}

const data = JSON.parse(readFileSync(itPath, "utf8"));
let set = 0;
let cleared = 0;

for (const d of data.days ?? []) {
  const dayNum = d.day;
  for (const ev of d.events ?? []) {
    const sec = Math.trunc(Number(ev.seconds));
    if (!Number.isFinite(sec)) continue;
    const key = `${dayNum}|${sec}`;
    const rel = byDaySec.get(key);
    if (rel) {
      ev.frame = rel;
      set++;
    } else if ("frame" in ev) {
      delete ev.frame;
      cleared++;
    }
  }
}

writeFileSync(itPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
console.log(`Cycle ${cycle}: indexed ${byDaySec.size} frame files under frames/${cycle}/`);
console.log(`Set ev.frame on ${set} events; removed stale frame on ${cleared} events.`);
