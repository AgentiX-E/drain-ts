# @agentix-e/drain-ts

> TypeScript/Node.js streaming log template miner — 1:1 port of the official Python [Drain3](https://github.com/logpai/Drain3) v0.9.11, with zero runtime dependencies.

[![CI](https://github.com/AgentiX-E/drain-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/AgentiX-E/drain-ts/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@agentix-e/drain-ts?color=blue)](https://www.npmjs.com/package/@agentix-e/drain-ts)
[![Coverage](https://img.shields.io/badge/coverage-100%25-brightgreen)](https://agentix-e.github.io/drain-ts/coverage-report/)
[![Benchmark 2k](https://img.shields.io/badge/benchmark-Loghub%202k-blue)](https://agentix-e.github.io/drain-ts/benchmark-report/2k/)
[![Benchmark Full](https://img.shields.io/badge/benchmark-Loghub%20full-blue)](https://agentix-e.github.io/drain-ts/benchmark-report/full/)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-blue)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-green)](https://nodejs.org/)

---

**What it does**: Turns raw logs like `"connection from 192.168.1.1 port 8080"` into structured templates like `"connection from <IP> port <NUM>"` — online, in a single pass, with no training required.

**Why it matters**: Log parsing is the critical first step in any observability, anomaly detection, or log analytics pipeline. drain-ts gives you the same algorithm that powers [LogPAI's benchmark-leading Drain3](https://github.com/logpai/logparser) — in pure TypeScript, with zero Python dependency.

```ts
import {
  TemplateMiner,
  TemplateMinerConfig,
  DEFAULT_MASKING_INSTRUCTIONS,
} from "@agentix-e/drain-ts";

const miner = new TemplateMiner({
  config: TemplateMinerConfig.from({
    maskingInstructions: DEFAULT_MASKING_INSTRUCTIONS,
  }),
});

const r1 = miner.addLogMessage("connection from 192.168.1.1 port 8080");
console.log(r1.templateMined); // "connection from <IP> port <NUM>"

const r2 = miner.addLogMessage("connection from 10.0.0.1 port 443");
console.log(r2.templateMined); // "connection from <IP> port <NUM>"
console.log(r2.changeType); // "none" — no template change needed
```

## Quick Install

```bash
npm install @agentix-e/drain-ts
# or
pnpm add @agentix-e/drain-ts
```

**Requirements**: Node.js ≥ 22

## Why drain-ts?

|                         | Drain3 (Python)            | drain-ts (this project)                |
| ----------------------- | -------------------------- | -------------------------------------- |
| **Algorithm**           | ✅ Fixed-depth prefix tree | ✅ 1:1 port, same tree structure       |
| **JaccardDrain**        | ✅                         | ✅ Same algorithm                      |
| **match() inference**   | ✅ 3 search strategies     | ✅ 3 search strategies                 |
| **extractParameters()** | ✅                         | ✅ Exact + inexact matching            |
| **LRU eviction**        | ✅                         | ✅ Same eviction policy                |
| **Persistence**         | ✅ File/Redis/Kafka        | ✅ File/Memory + plugin interface      |
| **Profiling**           | ✅                         | ✅ Same section names + batch rates    |
| **Streaming**           | ❌                         | ✅ Node.js Transform stream            |
| **Round-robin pool**    | ❌                         | ✅ RoundRobinPool in-process instances |
| **Browser support**     | ❌                         | ✅ Playwright-verified                 |
| **Zero deps**           | ❌ Requires pip            | ✅ No runtime dependencies             |
| **Type safety**         | ❌ Dynamic                 | ✅ Full TypeScript, strict mode        |
| **Run anywhere**        | Python only                | Node, Deno, Bun, Browser               |
| **Benchmark CI**        | ❌                         | ✅ Loghub 16-dataset CI + Pages        |

### Performance vs Drain3

Measured on the same HDFS dataset (2,000 messages, Node 22 LTS / Python 3.11):

| Metric          | Drain3 (Python) | drain-ts (Node.js)   |
| --------------- | --------------- | -------------------- |
| Processing time | ~9 ms           | ~5 ms                |
| Throughput      | ~228k logs/sec  | up to ~380k logs/sec |
| Clusters (HDFS) | 17              | 16                   |

Throughput varies by dataset (120k–380k logs/sec on the Loghub-2k suite) because template count, masking load and token length differ. Reproduce with `pnpm benchmark`.

## Key Features

- **Streaming**: Process logs one at a time — no batching, no training phase
- **Online learning**: Templates evolve automatically as new log patterns appear
- **Pre-built masks**: IP addresses, numbers, hex values, UUIDs, emails detected out of the box
- **Custom masks**: Add your own regex patterns for domain-specific variables
- **State persistence**: Save/restore the model to disk, Redis, S3 — or any custom backend
- **Inference mode**: Classify new logs without modifying the model
- **Parameter extraction**: Pull out the variable parts (IP, user ID, port) from matched logs

## 60-Second Tutorials

### Tutorial 1: Cluster Similar Logs

```ts
import { TemplateMiner } from "@agentix-e/drain-ts";

const miner = new TemplateMiner();

// Feed 3 similar messages — they'll be grouped together
miner.addLogMessage("user alice logged in");
miner.addLogMessage("user bob logged in");
miner.addLogMessage("user carol logged in");

// Template automatically generalized to: "user <*> logged in"
const result = miner.addLogMessage("user dave logged in");
console.log(result.templateMined); // "user <*> logged in"
```

### Tutorial 2: Mask IPs and Numbers

```ts
import {
  TemplateMiner,
  TemplateMinerConfig,
  DEFAULT_MASKING_INSTRUCTIONS,
} from "@agentix-e/drain-ts";

const config = TemplateMinerConfig.from({
  maskingInstructions: DEFAULT_MASKING_INSTRUCTIONS,
});
const miner = new TemplateMiner({ config });

miner.addLogMessage("error code 42 at 192.168.1.1");
miner.addLogMessage("error code 500 at 10.0.0.1");
// Both map to: "error code <NUM> at <IP>"
```

### Tutorial 3: Classify Without Changing the Model

```ts
// After training, use match() for read-only classification
const cluster = miner.match("error code 99 at 172.16.0.1");
if (cluster) {
  console.log(cluster.getTemplate()); // "error code <NUM> at <IP>"
}
```

### Tutorial 4: Save and Restore State

```ts
import { TemplateMiner, FilePersistence } from "@agentix-e/drain-ts";

const handler = new FilePersistence("./snapshot.json");
const miner = new TemplateMiner({ persistenceHandler: handler });
// State auto-saves on template changes
// On restart: model loads from snapshot.json automatically
```

**Async backends** (Redis, S3, Kafka): the constructor cannot await, so use the factory instead — it resolves only after the initial snapshot has been loaded.

```ts
const miner = await TemplateMiner.create({
  persistenceHandler: new RedisPersistence(redis, "drain:state"),
});
miner.addLogMessage("safe — model is fully restored");
```

### Tutorial 5: Add Custom Masking Rules

```ts
import { MaskingInstruction, TemplateMinerConfig } from "@agentix-e/drain-ts";

const sha1Mask = new MaskingInstruction(String.raw`\b[a-f0-9]{40}\b`, "SHA1");
const config = TemplateMinerConfig.from({
  maskingInstructions: [sha1Mask],
});
```

## Configuration Reference

All parameters match Drain3 v0.9.11 defaults:

| Parameter                          | Type                        | Default       | Description                                                     |
| ---------------------------------- | --------------------------- | ------------- | --------------------------------------------------------------- |
| `simTh`                            | `number`                    | `0.4`         | Similarity threshold (0 = merge everything, 1 = exact only)     |
| `depth`                            | `number`                    | `4`           | Parse tree depth (minimum 3)                                    |
| `maxChildren`                      | `number`                    | `100`         | Max child nodes per tree level                                  |
| `maxClusters`                      | `number \| null`            | `null`        | Max clusters; oldest evicted via LRU when limit exceeded        |
| `maskPrefix` / `maskSuffix`        | `string`                    | `"<"` / `">"` | Delimiters for masked parameters in templates                   |
| `maskingInstructions`              | `MaskingInstruction[]`      | `[]`          | Regex patterns to apply before clustering                       |
| `snapshotIntervalMinutes`          | `number`                    | `1`           | Minutes between periodic state snapshots                        |
| `profilingEnabled`                 | `boolean`                   | `false`       | Enable per-stage timing reports                                 |
| `enableAffixPreserving`            | `boolean`                   | `false`       | Token-level prefix/suffix param detection (e.g. "bytes<*>sent") |
| `enableAdjacentFusion`             | `boolean`                   | `false`       | Auto-fuse adjacent constant tokens into compound tokens         |
| `enableClusterMerge`               | `boolean`                   | `false`       | Post-training cluster merge (AEL reconcile)                     |
| `enableAELSimilarity`              | `boolean`                   | `false`       | Use AEL-style diff-ratio similarity instead of position-wise    |
| `maxDiffRatio`                     | `number`                    | `0.3`         | Diff-ratio tolerance when `enableAELSimilarity` is on           |
| `engine`                           | `"Drain" \| "JaccardDrain"` | `"Drain"`     | Clustering engine variant                                       |
| `parametrizeNumericTokens`         | `boolean`                   | `true`        | Route numeric tokens straight to the `<*>` wildcard node        |
| `enableParamBinning`               | `boolean`                   | `false`       | Bucket clusters by `(tokenCount, paramCount)` in the root layer |
| `enableMaskParamGeneralization`    | `boolean`                   | `false`       | Collapse already-masked tokens (`<IP>`) to `<*>` in templates   |
| `drainExtraDelimiters`             | `string[]`                  | `[]`          | Extra delimiters treated as token separators                    |
| `clusterMergePercent`              | `number`                    | `0.4`         | Max fraction of differing positions allowed when merging        |
| `minAffixLength`                   | `number`                    | `2`           | Minimum shared prefix/suffix length for affix preserving        |
| `customRegexPatterns`              | `{pattern, name}[]`         | `[]`          | User regexes for token-level parameterization                   |
| `tokenNormalizers`                 | `TokenNormalizer[]`         | `[]`          | Custom normalizers, applied after the built-in phases           |
| `regexCollapsePatterns`            | `{pattern, replacement}[]`  | `[]`          | Regex collapse pass over joined tokens                          |
| `aelRegexSubstitution`             | `{pattern, replacement}[]`  | `[]`          | AEL-style per-token regex substitution                          |
| `parameterExtractionCacheCapacity` | `number`                    | `100`         | LRU capacity for compiled extraction regexes                    |
| `snapshotCompressState`            | `boolean`                   | `false`       | zlib-compress (base64) snapshots before persisting              |
| `profilingReportSec`               | `number`                    | `60`          | Minimum seconds between profiler reports                        |
| `onError`                          | `(ctx, err) => void`        | —             | Callback for async persistence failures (default: console)      |
| `preprocessor`                     | `(msg) => string`           | —             | Dataset-specific normalization applied before masking           |

## Architecture

```
TemplateMiner (public API)
├── Drain (fixed-depth prefix tree clustering)
│   ├── Node (tree nodes)
│   ├── LogCluster (template + hit count)
│   ├── LogClusterCache (LRU eviction when maxClusters reached)
│   ├── SimilarityStrategyChain (pluggable similarity: PositionWise, AEL DiffRatio, Jaccard, TermPair)
│   ├── TemplatePatternStrategyChain (pluggable token param: ExactMatch, AffixPreserving, Regex, FullToken)
│   └── ClusterMergePipeline (post-training AEL reconcile for cluster consolidation)
├── TokenNormalizerPipeline (pre-clustering: RegexSubstitution, RegexCollapse, AdjacentConstantFusion)
├── LogMasker (pre-processing: replace variables with <PLACEHOLDER>)
│   └── MaskingInstruction[] (IP, NUM, HEX, UUID, EMAIL, HOST_PORT, BLOCK_ID, PATH presets)
├── PersistenceHandler (framework-agnostic save/load interface)
│   ├── FilePersistence (built-in, zero deps)
│   └── MemoryPersistence (built-in, zero deps)
├── Profiler (optional wall-clock instrumentation)
└── LRUCache<K,V> (generic cache for parameter extraction regex)
```

## Benchmark Results

### Loghub-2k (16 datasets × 2,000 messages)

drain-ts is validated against all 16 [Loghub 2k](https://github.com/logpai/logparser) standard benchmark datasets using the four official metrics: GA, FGA, PTA, FTA.

→ **[View Loghub-2k Benchmark →](https://agentix-e.github.io/drain-ts/benchmark-report/2k/)**

Average across all 16 datasets: **GA: 0.991, PTA: 0.827** (120k–380k logs/sec).

```bash
pnpm benchmark           # All 16 Loghub 2k datasets
pnpm benchmark:2k HDFS   # Single dataset
```

### Loghub-2.0 Full (16 datasets × up to 16.6M messages)

Runs on-demand via per-dataset GitHub Actions workflows. Each dataset downloads from Zenodo and benchmarks independently.

→ **[View Full Benchmark →](https://agentix-e.github.io/drain-ts/benchmark-report/full/)**
→ **[Latest Full Run →](https://github.com/AgentiX-E/drain-ts/actions/workflows/benchmark-full.yml)**

```bash
# CI (on-demand, all 16 datasets in parallel)
gh workflow run benchmark-full.yml -f datasets=all

# Run locally (requires Zenodo download)
pnpm benchmark:full Proxifier --data-dir /path/to/dataset
pnpm benchmark:full --all --data-dir /path/to/datasets
```

## API Quick Reference

| Method                                  | Returns                  | Description                                                             |
| --------------------------------------- | ------------------------ | ----------------------------------------------------------------------- |
| `new TemplateMiner(opts?)`              | `TemplateMiner`          | Create instance. Use `TemplateMiner.create()` for async persistence.    |
| `.addLogMessage(line)`                  | `AddLogResult`           | Train: cluster a log line, may update templates                         |
| `.match(line, strategy?)`               | `LogCluster \| null`     | Inference: classify without modifying state                             |
| `.extractParameters(tmpl, msg, exact?)` | `ExtractedParameter[]`   | Get variable values from a log                                          |
| `.learnTokens(messages)`                | `void`                   | Batch learning pass for normalizers that need it (e.g. adjacent fusion) |
| `.mergeClusters()`                      | `number`                 | Post-training AEL-style merge; returns clusters merged                  |
| `TemplateMiner.create(opts?)`           | `Promise<TemplateMiner>` | Async factory that awaits snapshot loading                              |
| `TemplateMinerConfig.from(opts)`        | `TemplateMinerConfig`    | Create config with defaults + overrides                                 |
| `TemplateMinerConfig.fromIni(text)`     | `TemplateMinerConfig`    | Parse a Drain3-compatible `drain3.ini`                                  |

## Development

```bash
git clone https://github.com/AgentiX-E/drain-ts.git
cd drain-ts
pnpm install
pnpm test          # 688 tests
pnpm test:coverage # [Coverage report](https://agentix-e.github.io/drain-ts/coverage-report/) (100% enforced thresholds)
pnpm typecheck     # Strict TypeScript check (src + tests)
pnpm lint          # ESLint (flat config, typescript-eslint)
pnpm format:check  # Prettier verification
pnpm build         # ESM + CJS output
pnpm benchmark     # Run Loghub 2k benchmark (all 16 datasets)
pnpm benchmark:full -- --all   # Loghub-2.0 full suite (needs local datasets)
```

## External Persistence

drain-ts ships with `FilePersistence` and `MemoryPersistence`. Implement the `PersistenceHandler` interface (~15 lines) for any backend:

<details>
<summary><b>Redis (ioredis)</b></summary>

```typescript
import type { PersistenceHandler } from "@agentix-e/drain-ts";
import type { Redis } from "ioredis";

class RedisPersistence implements PersistenceHandler {
  constructor(
    private redis: Redis,
    private key: string,
  ) {}
  async saveState(state: Uint8Array) {
    await this.redis.set(this.key, Buffer.from(state));
  }
  async loadState() {
    const d = await this.redis.getBuffer(this.key);
    return d ? new Uint8Array(d) : null;
  }
}
```

</details>

<details>
<summary><b>Kafka (kafkajs)</b></summary>

```typescript
import type { PersistenceHandler } from "@agentix-e/drain-ts";
import type { Kafka, Producer } from "kafkajs";

class KafkaPersistence implements PersistenceHandler {
  private producer: Producer;
  constructor(
    kafka: Kafka,
    private topic: string,
  ) {
    this.producer = kafka.producer();
  }
  async saveState(state: Uint8Array) {
    await this.producer.connect();
    await this.producer.send({
      topic: this.topic,
      messages: [{ value: Buffer.from(state) }],
    });
    await this.producer.disconnect();
  }
  async loadState(): Promise<Uint8Array | null> {
    /* poll last message from topic */ return null;
  }
}
```

</details>

<details>
<summary><b>S3 (@aws-sdk/client-s3)</b></summary>

```typescript
import type { PersistenceHandler } from "@agentix-e/drain-ts";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";

class S3Persistence implements PersistenceHandler {
  constructor(
    private s3: S3Client,
    private bucket: string,
    private key: string,
  ) {}
  async saveState(state: Uint8Array) {
    await this.s3.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: this.key, Body: state }),
    );
  }
  async loadState() {
    try {
      const r = await this.s3.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: this.key }),
      );
      return (await r.Body?.transformToByteArray()) ?? null;
    } catch {
      return null;
    }
  }
}
```

</details>

## License

MIT © [Lambertyan](https://github.com/Lambertyan) / [AgentiX-E](https://github.com/AgentiX-E)

## References

- He et al. **"Drain: An Online Log Parsing Approach with Fixed Depth Tree."** _IEEE ICWS 2017._
- [logpai/Drain3](https://github.com/logpai/Drain3) — Official Python implementation by IBM Research
- [logpai/logparser](https://github.com/logpai/logparser) — Benchmark framework (ICSE 2019)
- [logpai/loghub](https://github.com/logpai/loghub) — Standard log datasets (ISSRE 2023)
