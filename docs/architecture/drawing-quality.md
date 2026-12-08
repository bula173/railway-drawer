# Drawing quality rounds

Mass check of the drawings the AI / MCP tool core produces. A seeded generator writes thousands of tool sequences
(schematics and scenarios), a headless runner executes them through the same `executeAiTool` core the chat, the MCP
bridge and the remote relay call, and every case is scored with `check_drawing` + `check_layout`. A Playwright pass
renders PNGs (light and dark) for visual review. None of it is part of `npm run test:run` or the app bundle: everything
lives in `scripts/quality/` and runs on demand.

## Pieces

| File | Role |
|---|---|
| `scripts/quality/generator.ts` | Seeded (`mulberry32`) parametric cases. Families: `line-single`, `line-double`, `station`, `junction`, `etcs-l2`, `etcs-l1`, `scen-movement`, `scen-som` (SUBSET-026 Start of Mission), `scen-simulate`, `pkp-numbering`. `generateCases(round, count)`; the same round + count gives the same cases. Round 1 keeps the old skill wording (level crossing `name`, straight radio edge) to measure the baseline. |
| `scripts/quality/quality-run.quality.ts` | Runner (vitest, jsdom). Per case: each call, then `check_drawing` + `check_layout`; calls marked `lintAfter` are linted on the spot. Fault categories: `tool-failed:<tool>`, `tool-exception:<tool>`, `script-warning:<normalised text>`, `route-without-path`, `drawing-error:<rule>`, `layout:<rule>`; reported but not counted: `drawing-warning:*`, `speed-warning:*`, `sim-warning:*`. |
| `scripts/quality/vitest.quality.config.ts` | Separate vitest config (`*.quality.ts`, maxGraph inlined, `--no-experimental-webstorage`). |
| `scripts/quality/run-round.sh` | `run-round.sh ROUND COUNT [SHARDS] [OUT]`: shards in parallel, then `report.ts`. Deletes `OUT/round-ROUND` first. |
| `scripts/quality/report.ts` | `node scripts/quality/report.ts OUT ROUND` -> `summary.txt`, `summary.json`, `faults.csv`, `flagged.json`. |
| `scripts/quality/pick-render.ts` | `node scripts/quality/pick-render.ts OUT ROUND [clean=100] [maxFlagged]` -> `render.json` (all flagged + N random clean; every 5th dark). |
| `scripts/quality/render.qspec.ts` + `playwright.quality.config.ts` | Runs each picked case in the real app (vite) and writes `<id>.png` (`export_drawing`), `<id>-dark.png` (canvas screenshot in dark theme) and `<id>.log`. |
| `scripts/quality/debug.quality.ts` | Replays one case and runs extra tool calls (`QUALITY_DEBUG_ID`, `QUALITY_DEBUG_EXTRA` JSON, `QUALITY_DEBUG_SAVE` to keep the .drawio). |

## Rerun

```bash
# a round (default output .quality/, git-ignored)
scripts/quality/run-round.sh 2 600 7 /tmp/q
cat /tmp/q/round-2/summary.txt

# replay the exact cases of an earlier round on the current code (before / after a fix)
QUALITY_CASES=/tmp/q/round-1/cases.json QUALITY_ROUND=1r QUALITY_COUNT=1000 QUALITY_OUT=/tmp/q \
  npx vitest run -c scripts/quality/vitest.quality.config.ts scripts/quality/quality-run.quality.ts

# one case / some cases
QUALITY_ONLY=r2-0053 QUALITY_ROUND=2 QUALITY_COUNT=600 npx vitest run -c scripts/quality/vitest.quality.config.ts scripts/quality/quality-run.quality.ts

# PNGs of the flagged cases + 100 clean ones (port 3700)
node scripts/quality/pick-render.ts /tmp/q 2 100
QUALITY_RENDER=/tmp/q/round-2/render.json E2E_PORT=3700 npx playwright test -c scripts/quality/playwright.quality.config.ts
```

A long round runs for minutes (about 3 s per case and shard); run it in the background and read `summary.txt`.

## What the rounds changed

- `check_layout` rule `label-crossed` (a connector or drawn line through a label), exemptions for train labels, links
  ending at a train and composed groups.
- Railway Script drawing rules (see [railway-script.md](railway-script.md)): train symbol on the track, RBC band, top
  lane on the page, balise order / pitch / offset from detection points, close detection points spread apart, signal stand-off from balise frames, capped
  points legs, automatic label placement (`src/railway/label-placement.ts`).
- `connect_cells` preset `radio` (RBC–train link routed around labels, re-routed by train moves); `place_on_track`
  keeps clear of labels, points legs and kept trackside items and warns when an explicit `side` is crowded; route search tolerates rounding at piece ends
  (`routes.ts` EPS); the ETCS overlay keeps title, legend, position text and speed dot apart.
