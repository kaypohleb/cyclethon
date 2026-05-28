#!/usr/bin/env node
/**
 * This script was split into two steps:
 *
 *   1. Grab 1080p frames (HTTP seek, like grab_video_frames.js):
 *      node scripts/grab_donation_frames.js <youtube-url> --start 1:30:00 --end 3:00:00 --interval 60
 *
 *   2. OCR frames → donation_amounts.json:
 *      node scripts/ocr_donation_amounts.js frames/donation_<timestamp>/manifest.json
 */

console.error(
  "grab_donation_amounts.js is now two commands:\n\n" +
    "  node scripts/grab_donation_frames.js <youtube-url> [--start T] [--end T] [--interval 60]\n" +
    "  node scripts/ocr_donation_amounts.js <manifest.json>\n",
);
process.exit(1);
