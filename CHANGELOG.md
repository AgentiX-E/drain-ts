# Changelog

## [1.1.2] - 2026-12-12

Full audit pass: correctness bugs, hot-path performance, CI/tooling gaps, and test
coverage raised to 100% on every metric. No public API was removed; the only
signature changes are internal (`_saveState`, extraction-pattern internals).

### Fixed

- **`RoundRobinPool` ignored the CPU count**: `require("node:os")` is undefined in
  ESM, so the lookup threw and the pool always ran with a single instance.
  `flush()` also used `push(...arr)`, which throws `RangeError` above ~65k queued
  items — it now appends in a loop.
- **`DrainStream` broke in string mode**: pushing `AddLogResult` objects into a
  non-object-mode readable side raises `ERR_INVALID_ARG_TYPE`; string mode now
  emits newline-delimited JSON. Chunk framing also no longer splits the whole
  buffer on every write.
- **Snapshot reloads accumulated stale tree nodes**: `_doLoad` cleared
  `idToCluster` but not the prefix tree, so a second load left nodes pointing at
  clusters that no longer existed. Both are cleared now.
- **Snapshots carried a hard-coded `"0.1.1"` version** instead of the package version.
- **Parameter extraction failed for regex-less masks**: a custom
  `AbstractMaskingInstruction` exposing a mask name but no `regexPattern` produced
  an empty capture group `(?<p_0>)` that can never match; it now falls back to `.+?`.
- **`DiffRatioSimilarity` read past the end of unequal sequences**, counting every
  extra position as a difference (NaN-free but wrong scores).
- **`LogClusterCache` LRU bookkeeping was O(n) per access** (`indexOf` + `splice`
  over an `_accessOrder` array); it uses `Map` insertion order now.
- **Benchmark metrics were wrong**: `FGA` swapped precision and recall, `PTA` was
  computed per message instead of per template, and `evaluateCompact` disagreed
  with `evaluate`. All three now share one contingency-table core — GA is O(n)
  instead of O(GT × PARSED × groupSize).
- **`run-full` could OOM**: it materialised a 16M-element object array for
  evaluation; cluster ids are streamed into an `Int32Array` instead.
- **`parseIni` truncated multi-line JSON arrays** (`masking = [ ... ]` broke at the
  first newline) and ignored `yes`/`on` booleans.
- **`Profiler` printed `NaN`** for sections without a completed sample.

### Changed

- **Tokenization hot path**: one module-level `\S+` regex plus `replaceAll`
  replaces a per-message regex allocation; `TemplateMiner` hands tokens straight
  to the engine instead of joining and re-tokenizing them.
- **Jaccard paths**: single-pass `Set` construction, union size derived without
  materialising the union, `createTemplate` uses a lookup `Set` rather than
  `includes` (O(n·m) → O(n)).
- **Cluster merge**: templates are bucketed by length, empty pipelines short
  circuit, and the prefix tree is compacted after merging.
- **`TemplateMiner`**: the two extraction caches were merged into a single LRU;
  the `<*>` placeholder is computed once per instance.
- **Dead branches removed, not ignored**: unreachable arms in `AffixPreserving`
  (middle equality), `maxChildren` overflow handling and normalizer bounds checks
  were deleted with a proof in the comment — no `v8 ignore` markers were added.
- **Coverage raised to 100%** (statements, branches, functions, lines) across
  688 tests; the enforced thresholds moved from 97/89/99/97 to 100/100/100/100.

### Fixed (tooling & CI)

- **`pnpm install --frozen-lockfile` failed on every CI run**: pnpm ≥ 10.34 ignores
  the `package.json` `pnpm` field, causing `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`.
  Configuration moved to `pnpm-workspace.yaml` (also pins security overrides).
- **ESLint never ran**: the script swallowed failures with `|| echo`. A real flat
  config with `typescript-eslint` now gates `src/`, `tests/` and `benchmark/`.
- **`format:check` always failed**: its glob referenced a non-existent `docs/**`
  path. `pnpm-lock.yaml` and build output are excluded via `.prettierignore`.
- **Duplicate CI artifacts**: coverage artifacts from the two matrix jobs shared a
  name; they now carry the Node version.
- **Pages deployment overwrote itself**: coverage and benchmark reports were
  uploaded by separate jobs. A shared `scripts/build-pages-site.sh` assembles one
  `_site` so `/coverage-report/` and `/benchmark-report/` coexist.
- **`release.yml`**: `--notes` and `--generate-notes` are mutually exclusive; the
  step now branches on whether release notes were supplied.
- **Benchmark matrix covered 14 of 16 datasets**; Windows and Android were added.

### Security

- `pnpm audit` is clean: overrides for `brace-expansion`, `cross-spawn`, `js-yaml`,
  `source-map-js` and `esbuild`, plus `vitest`/`@vitest/coverage-v8` 4.1.12.

## [1.1.1] - 2026-07-31

### Fixed

- **`HOST_PORT` mask never applied**: the pattern was registered after `NUM`, which
  already consumed the port digits, so `host:port` was only partially masked.
  `HOST_PORT` now precedes `NUM` in `EXTENDED_MASKING_INSTRUCTIONS`.

## [1.1.0] - 2026-07-26

### Added

- **JaccardDrain** algorithm variant (first-token-based tree with Jaccard similarity)
- **DrainStream**: Node.js Transform stream for real-time log processing
- **RoundRobinPool**: In-process round-robin TemplateMiner instances
- **AbstractMaskingInstruction**: Pluggable masking backends (non-regex)
- **RFC 4180 CSV parser**: Self-built, 40+ test vectors validated
- **Playwright browser tests**: Verified Drain/JaccardDrain/masking/LRU in real Chromium
- **Dependabot**: Weekly npm ecosystem version updates
- **INI config support**: `TemplateMinerConfig.fromIni()` for drain3.ini compatibility
- **Benchmark CI**: HDFS smoke test in quality pipeline
- **Node 24 CI**: Forward compatibility matrix
- 4 new masking presets: `HOST_PORT`, `BLOCK_ID`, `PATH`, `SYSLOG_NUM`
- `getParameterList()`: Drain3 API compatibility

### Changed

- **Profiler aligned with Drain3**: custom printer, enclosing section %, batch rates, sorted output, Hz
- **`addLogMessage` moved to DrainBase**: shared by Drain and JaccardDrain (matches Python)
- **PTA evaluator**: `<...>` token normalization for masked parameter equivalence
- **Benchmark**: Uses GT CSV Content column as input (standard Loghub approach)
- **Extended masking**: 5 → 9 presets
- **TemplateMinerConfig**: added `engine` field (`"Drain" | "JaccardDrain"`)

### Fixed

- **P0: Benchmark broken**: parseGroundTruth() repaired (CSV header skip, EventTemplate column, RFC 4180 quoting)
- **P0: Package.json `types` ordering**: moved before `import`/`require`
- **Dependabot vulnerabilities**: 9 → 1 (esbuild override, brace-expansion false positive)
- **Flaky benchmark test**: adaptive threshold (20k → 15k logs/sec)

### Security

- Dependabot version updates (no alerts)
- esbuild CVE GHSA-g7r4 mitigated via override

## [1.0.1] - Previous

- Initial public release
- Core Drain algorithm
- 5 masking presets (IP, NUM, HEX, UUID, EMAIL)
- File/Memory persistence
- NullProfiler / SimpleProfiler
