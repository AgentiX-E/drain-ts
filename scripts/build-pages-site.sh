#!/usr/bin/env bash
#
# Assembles the GitHub Pages site into a staging directory.
#
# Both Pages-producing workflows (ci.yml after every push, deploy-full-report.yml
# after a full benchmark run) must publish the SAME site layout. Previously each
# workflow uploaded `path: .` from a fresh checkout, so whichever ran last
# replaced the other's content: the full-report deployment silently removed
# /coverage-report/ and /benchmark-report/2k/ from the site.
#
# Usage:
#   scripts/build-pages-site.sh --out _site \
#     [--coverage DIR] [--full-dir DIR] [--2k-file FILE]
#
#   --out DIR         Output directory (default: _site)
#   --coverage DIR    Copy a vitest HTML coverage report to /coverage-report/
#   --full-dir DIR    Directory containing bench-*.txt from the full benchmark
#   --2k-file FILE    Text output of the Loghub-2k benchmark run
#
# Missing inputs are tolerated: the corresponding report directory is simply
# omitted instead of failing the deployment.
set -euo pipefail

OUT="_site"
COVERAGE_DIR=""
FULL_DIR=""
BENCH_2K_FILE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) OUT="$2"; shift 2 ;;
    --coverage) COVERAGE_DIR="$2"; shift 2 ;;
    --full-dir) FULL_DIR="$2"; shift 2 ;;
    --2k-file) BENCH_2K_FILE="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GENERATED_AT="$(date -u +"%Y-%m-%d %H:%M UTC")"

rm -rf "$OUT"
mkdir -p "$OUT"

# ── Landing page (repository dashboard) ─────────────────────────────────────
if [[ -f "$REPO_ROOT/index.html" ]]; then
  cp "$REPO_ROOT/index.html" "$OUT/index.html"
fi

# ── Coverage report ─────────────────────────────────────────────────────────
COVERAGE_LINK=""
if [[ -n "$COVERAGE_DIR" && -f "$COVERAGE_DIR/index.html" ]]; then
  mkdir -p "$OUT/coverage-report"
  cp -R "$COVERAGE_DIR/." "$OUT/coverage-report/"
  COVERAGE_LINK='<a href="coverage-report/">Test Coverage Report (vitest v8)</a>'
else
  COVERAGE_LINK='<span class="muted">Coverage report not available for this run</span>'
fi

# ── Loghub-2k benchmark report ──────────────────────────────────────────────
BENCH_2K_LINK=""
if [[ -n "$BENCH_2K_FILE" && -f "$BENCH_2K_FILE" ]]; then
  mkdir -p "$OUT/benchmark-report/2k"
  {
    cat <<HTML
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>drain-ts Loghub-2k Benchmark</title>
<style>
  body { font-family: monospace; background: #0d1117; color: #c9d1d9; padding: 2em; }
  h1 { color: #58a6ff; }
  pre { background: #161b22; padding: 1em; border-radius: 6px; overflow-x: auto; }
  a { color: #58a6ff; }
</style></head>
<body>
<h1>drain-ts Loghub-2k Benchmark Report</h1>
<p>16 datasets, 2,000 messages each | Generated on ${GENERATED_AT}</p>
<pre>
HTML
    cat "$BENCH_2K_FILE"
    cat <<'HTML'
</pre>
<p><a href="../">← Back to Reports</a></p>
</body></html>
HTML
  } > "$OUT/benchmark-report/2k/index.html"
  BENCH_2K_LINK='<a href="benchmark-report/2k/">Loghub-2k Benchmark (16 datasets × 2,000 messages)</a>'
else
  BENCH_2K_LINK='<span class="muted">2k benchmark report not available for this run</span>'
fi

# ── Loghub-2.0 full benchmark report ────────────────────────────────────────
FULL_LINK=""
if [[ -n "$FULL_DIR" && -d "$FULL_DIR" ]]; then
  mkdir -p "$OUT/benchmark-report/full"
  COUNT=0
  {
    cat <<HTML
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>drain-ts Loghub-2.0 Full Benchmark</title>
<style>
  body { font-family: monospace; background: #0d1117; color: #c9d1d9; padding: 2em; }
  h1 { color: #58a6ff; }
  pre { background: #161b22; padding: 1em; border-radius: 6px; overflow-x: auto; }
  a { color: #58a6ff; }
</style></head>
<body>
<h1>drain-ts Loghub-2.0 Full Benchmark Report</h1>
<p>All 16 datasets from Loghub-2.0 | Generated on ${GENERATED_AT}</p>
<pre>
HTML
    shopt -s nullglob
    for f in "$FULL_DIR"/bench-*.txt; do
      cat "$f"
      COUNT=$((COUNT + 1))
    done
    shopt -u nullglob
    cat <<HTML
</pre>
<p>${COUNT} of 16 datasets</p>
<p><a href="https://github.com/AgentiX-E/drain-ts/actions/workflows/benchmark-full.yml">Run History</a></p>
</body></html>
HTML
  } > "$OUT/benchmark-report/full/index.html"
  FULL_LINK='<a href="benchmark-report/full/">Loghub-2.0 Full Benchmark (16 datasets)</a>'
else
  FULL_LINK='<span class="muted">Full benchmark report not available yet — run the Benchmark Full workflow</span>'
fi

# ── Reports index ───────────────────────────────────────────────────────────
mkdir -p "$OUT/benchmark-report"
cat > "$OUT/benchmark-report/index.html" <<HTML
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>drain-ts Reports</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #0d1117; color: #c9d1d9; padding: 2em; }
  h1 { color: #58a6ff; }
  a { color: #58a6ff; display: block; margin: 0.5em 0; font-size: 1.2em; }
  .muted { color: #8b949e; display: block; margin: 0.5em 0; }
  .section { margin: 2em 0; }
  .section h2 { color: #8b949e; font-size: 1em; }
</style></head>
<body>
<h1>drain-ts Reports</h1>
<p>Generated on ${GENERATED_AT}</p>
<div class="section">
  <h2>Benchmarks</h2>
  ${BENCH_2K_LINK}
  ${FULL_LINK}
</div>
<div class="section">
  <h2>Coverage</h2>
  ${COVERAGE_LINK}
</div>
<p><small>Automated by GitHub Actions | <a href="https://github.com/AgentiX-E/drain-ts">Source</a></small></p>
</body></html>
HTML

echo "Pages site assembled in ${OUT}/"
find "$OUT" -maxdepth 2 -type d | sort
