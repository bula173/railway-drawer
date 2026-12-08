#!/bin/bash
# Drawing quality round (docs/architecture/drawing-quality.md):
#   scripts/quality/run-round.sh ROUND COUNT [SHARDS] [OUT]
# runs the round's cases headless in SHARDS parallel vitest processes, then merges the results
# (report.ts) into OUT/round-ROUND (summary.txt, summary.json, faults.csv, flagged.json, cases.json).
set -u
cd "$(dirname "$0")/../.."
R=$1
N=$2
S=${3:-6}
Q=${4:-${QUALITY_OUT:-.quality}}
rm -rf "$Q/round-$R"
mkdir -p "$Q/round-$R"
for i in $(seq 0 $((S - 1))); do
  QUALITY_ROUND=$R QUALITY_COUNT=$N QUALITY_OUT=$Q QUALITY_SHARD=$i/$S npx vitest run -c scripts/quality/vitest.quality.config.ts scripts/quality/quality-run.quality.ts > "$Q/round-$R/shard-$i.log" 2>&1 &
done
wait
node scripts/quality/report.ts "$Q" "$R"
