# cyclethon

## App

Only install tesseract if you want to run the scripts to get the money raised and goala mount

```bash
npm install
npm run dev
```

## Scripts

### Update a day after editing a GPX (recommended)

Rebuilds:
- the day JSON in `traindata/<one|two>/json/`
- the combined JSON (`1_combined.json` / `2_combined.json`)
- cycling distances in `traindata/<one|two>/itenary.json`

```bash
node ./scripts/update_day.mjs "traindata/one/Cyclethon 1 (Day 4).gpx"
node ./scripts/update_day.mjs "traindata/two/Cyclethon 2 (Day 7).gpx"
```

### Merge a detour GPX into its day

Splices a round-trip detour (e.g. lunch drive) into the matching day JSON at the nearest route point. Detour segments are tagged `pointType: "detour"` and excluded from cumulative distance/elevation. Also rebuilds the combined JSON and recomputes itinerary distances.

```bash
node ./scripts/merge_detour.mjs "traindata/one/Cyclethon 1 (Day 2 Detour).gpx"
```

### Convert ONE GPX → JSON

```bash
node ./scripts/gpx_to_json.js "traindata/one/Cyclethon 1 (Day 4).gpx" "traindata/one/json/Cyclethon 1 (Day 4).json"
node ./scripts/gpx_to_json.js "traindata/two/Cyclethon 2 (Day 7).gpx" "traindata/two/json/Cyclethon 2 (Day 7).json"
```

### Convert a GPX folder → all day JSONs + combined.json

Also enriches waypoints with `routePointIndex` + timestamp fields when `--itinerary` is provided.

```bash
node ./scripts/gpx_folder_to_json.js traindata/one traindata/one/json --itinerary=traindata/one/itenary.json
node ./scripts/gpx_folder_to_json.js traindata/two traindata/two/json --itinerary=traindata/two/itenary.json
```

Note: `gpx_folder_to_json.js` writes `combined.json`; the app expects `1_combined.json` / `2_combined.json`.

### Recompute itinerary cycling distances

Adds/updates `startKm`, `endKm`, `distanceKm` on `type:"cycling"` events (and fills `day.totalDistance` when possible).

```bash
node ./scripts/compute_itinerary_distances.mjs --itinerary traindata/one/itenary.json --day-json-template "traindata/one/json/Cyclethon 1 (Day {day}).json"
node ./scripts/compute_itinerary_distances.mjs --itinerary traindata/two/itenary.json --day-json-template "traindata/two/json/Cyclethon 2 (Day {day}).json"
```

### Patch itinerary event frames from `frames/`

```bash
node ./scripts/patch_itinerary_frames.mjs one
node ./scripts/patch_itinerary_frames.mjs two
```

### Grab frames from YouTube videos at itinerary timestamps

Requires `yt-dlp` + `ffmpeg` on PATH.

```bash
node ./scripts/grab_video_frames.js traindata/one/itenary.json
node ./scripts/grab_video_frames.js traindata/one/itenary.json --day 4
node ./scripts/grab_video_frames.js traindata/two/itenary.json --day 7 --stops-only
node ./scripts/grab_video_frames.js traindata/two/itenary.json --day 7 --cycling-only
node ./scripts/grab_video_frames.js traindata/two/itenary.json --day 7 --all-events
```

### Grab thumbnails for each itinerary day’s YouTube video

Requires `yt-dlp` on PATH.

```bash
node ./scripts/grab_video_thumbnails.js traindata/one/itenary.json
node ./scripts/grab_video_thumbnails.js traindata/two/itenary.json --day 7
```

### If you have a new/updated detour GPX

1) **Put it here** (name must include `Detour` so it’s auto-detected):  
`traindata/<one|two>/Cyclethon <N> (Day <D> Detour).gpx`

2) **Run the day update** (this rebuilds day JSONs + combined + itinerary, then auto-merges detours):

```bash
node ./scripts/update_day.mjs "traindata/one/Cyclethon 1 (Day 2).gpx"
# or for cyclethon 2:
node ./scripts/update_day.mjs "traindata/two/Cyclethon 2 (Day 2).gpx"
```

That’s it.

### If you only want to re-merge the detour (no full rebuild)

```bash
node ./scripts/merge_detour.mjs "traindata/one/Cyclethon 1 (Day 2 Detour).gpx"
# or
node ./scripts/merge_detour.mjs "traindata/two/Cyclethon 2 (Day 2 Detour).gpx"
```