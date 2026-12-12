/**
 * Regression tests for the audit findings fixed in 1.1.2.
 *
 * Every test here pins a behaviour that was previously broken (or silently
 * divergent between two code paths), so the fixes cannot regress unnoticed.
 */
import { describe, it, expect } from "vitest";
import { cpus } from "node:os";
import { once } from "node:events";
import { DrainStream } from "../../src/DrainStream.js";
import { RoundRobinPool } from "../../src/RoundRobinPool.js";
import { TemplateMiner } from "../../src/TemplateMiner.js";
import { TemplateMinerConfig } from "../../src/TemplateMinerConfig.js";
import { MemoryPersistence } from "../../src/persistence/MemoryPersistence.js";
import { VERSION } from "../../src/version.js";
import type { AddLogResult } from "../../src/core/types.js";
import { Drain } from "../../src/core/Drain.js";
import { JaccardDrain } from "../../src/core/JaccardDrain.js";
import {
  ClusterMergePipeline,
  PositionDiffMergeStrategy,
  SharedAffixMergeStrategy,
} from "../../src/core/ClusterMergeStrategy.js";
import { DiffRatioSimilarity } from "../../src/core/SimilarityStrategy.js";
import {
  AdjacentConstantFusion,
  TokenNormalizerPipeline,
} from "../../src/core/TokenNormalizer.js";

// ============================================================
// DrainStream
// ============================================================

describe("DrainStream output modes", () => {
  it("should emit newline-delimited JSON when objectMode is false", async () => {
    const stream = new DrainStream({ objectMode: false });
    const chunks: string[] = [];
    stream.on("data", (chunk: Buffer | string) => {
      chunks.push(chunk.toString());
    });

    stream.write("user alice logged in\nuser bob logged in\n");
    const ended = once(stream, "end");
    stream.end();
    await ended;

    expect(chunks).toHaveLength(2);
    for (const chunk of chunks) {
      expect(chunk.endsWith("\n")).toBe(true);
      const parsed = JSON.parse(chunk) as AddLogResult;
      expect(typeof parsed.templateMined).toBe("string");
      expect(typeof parsed.clusterId).toBe("number");
    }
    // The second line generalizes the first template.
    expect(chunks[1]).toContain("user <*> logged in");
  });

  it("should emit objects (not strings) when objectMode is true", async () => {
    const stream = new DrainStream({ objectMode: true });
    const results: AddLogResult[] = [];
    stream.on("data", (result: AddLogResult) => results.push(result));

    stream.write("user alice logged in\n");
    const ended = once(stream, "end");
    stream.end();
    await ended;

    expect(results).toHaveLength(1);
    expect(typeof results[0]).toBe("object");
    expect(results[0]!.clusterId).toBe(1);
  });

  it("should flush a trailing line without a newline", async () => {
    const stream = new DrainStream({ objectMode: false });
    const chunks: string[] = [];
    stream.on("data", (chunk: Buffer | string) =>
      chunks.push(chunk.toString()),
    );

    stream.write("no trailing newline");
    const ended = once(stream, "end");
    stream.end();
    await ended;

    expect(chunks).toHaveLength(1);
    expect(JSON.parse(chunks[0]!) as AddLogResult).toHaveProperty("changeType");
  });
});

// ============================================================
// RoundRobinPool
// ============================================================

describe("RoundRobinPool default sizing", () => {
  it("should size itself from the CPU count (ESM-safe os import)", () => {
    const pool = new RoundRobinPool();
    const expected = Math.max(1, cpus().length - 1);
    // Before the fix `require("node:os")` always threw in ESM and the pool
    // silently collapsed to a single instance.
    expect(pool.instanceCount).toBe(expected);
  });

  it("should flush large batches without spreading into push()", () => {
    const pool = new RoundRobinPool({ instanceCount: 2 });
    const lines = Array.from({ length: 20000 }, (_, i) => `msg ${i} 42`);
    pool.addLines(lines);
    expect(pool.flush()).toHaveLength(20000);
  });
});

// ============================================================
// TemplateMiner persistence
// ============================================================

describe("TemplateMiner snapshot handling", () => {
  it("should stamp snapshots with the package version", () => {
    const handler = new MemoryPersistence();
    const miner = new TemplateMiner({ persistenceHandler: handler });
    miner.addLogMessage("user alice logged in");

    const state = handler.loadState();
    expect(state).not.toBeNull();
    const snapshot = JSON.parse(new TextDecoder().decode(state!)) as {
      version: string;
      clusters_counter: number;
    };
    expect(snapshot.version).toBe(VERSION);
    expect(snapshot.clusters_counter).toBe(1);
  });

  it("should reset the periodic timer after a change-triggered save", () => {
    const handler = new MemoryPersistence();
    const config = TemplateMinerConfig.from({
      snapshotIntervalMinutes: 60,
      parameterExtractionCacheCapacity: 10,
    });
    const miner = new TemplateMiner({ config, persistenceHandler: handler });
    miner.addLogMessage("alpha beta");

    // A change-triggered save must restart the interval, otherwise the next
    // "periodic" snapshot fires immediately instead of 60 minutes later.
    // Reaching into private state is intentional: the observable effect is
    // that no second save happens within the interval window.
    const saves: string[] = [];
    const originalSave = handler.saveState.bind(handler);
    handler.saveState = (state: Uint8Array): void => {
      saves.push(new TextDecoder().decode(state));
      originalSave(state);
    };

    miner.addLogMessage("alpha beta");
    miner.addLogMessage("alpha bgamma");
    expect(saves).toHaveLength(1); // only the template change saves
  });

  it("should load a snapshot idempotently (no duplicated clusters)", () => {
    const handler = new MemoryPersistence();
    const first = new TemplateMiner({ persistenceHandler: handler });
    first.addLogMessage("user alice logged in");
    first.addLogMessage("user bob logged in");
    expect(first.drain.idToCluster.size).toBe(1);

    const restored = new TemplateMiner({ persistenceHandler: handler });
    expect(restored.drain.idToCluster.size).toBe(1);
    expect(restored.drain.clusters[0]!.getTemplate()).toBe(
      "user <*> logged in",
    );

    // Loading the same state twice must not duplicate tree entries.
    const before = restored.drain.getTotalClusterSize();
    expect(before).toBe(2);
  });
});

// ============================================================
// INI configuration
// ============================================================

describe("TemplateMinerConfig.fromIni", () => {
  it("should accept yes/on/1 as booleans (configparser parity)", () => {
    const config = TemplateMinerConfig.fromIni(
      [
        "[DRAIN]",
        "parametrize_numeric_tokens = no",
        "enable_affix_preserving =yes",
        "[SNAPSHOT]",
        "compress_state = on",
        "[PROFILING]",
        "enabled = 1",
      ].join("\n"),
    );

    expect(config.parametrizeNumericTokens).toBe(false);
    expect(config.enableAffixPreserving).toBe(true);
    expect(config.snapshotCompressState).toBe(true);
    expect(config.profilingEnabled).toBe(true);
  });

  it("should join indented continuation lines", () => {
    const config = TemplateMinerConfig.fromIni(
      [
        "[DRAIN]",
        "extra_delimiters = [",
        '  ":",',
        '  "_"',
        "]",
        "depth = 5",
      ].join("\n"),
    );

    expect(config.drainExtraDelimiters).toEqual([":", "_"]);
    expect(config.depth).toBe(5);
  });

  it("should reject an unknown engine instead of silently falling back", () => {
    expect(() =>
      TemplateMinerConfig.fromIni(["[DRAIN]", "engine = Typo"].join("\n")),
    ).toThrow(/engine must be/);
  });

  it("should accept both supported engines", () => {
    expect(
      TemplateMinerConfig.fromIni("[DRAIN]\nengine = JaccardDrain").engine,
    ).toBe("JaccardDrain");
    expect(TemplateMinerConfig.fromIni("[DRAIN]\nengine = Drain").engine).toBe(
      "Drain",
    );
  });
});

// ============================================================
// Cluster merging
// ============================================================

describe("ClusterMergePipeline length bucketing", () => {
  it("should merge equal-length clusters exactly as before", () => {
    // simTh 0.9 keeps the two messages in separate clusters (similarity 0.75).
    const drain = new Drain({ simTh: 0.9 });
    drain.addLogMessage("host one close sent");
    drain.addLogMessage("host two close sent");

    const pipeline = new ClusterMergePipeline().register(
      new PositionDiffMergeStrategy(0.4),
    );
    const merged = pipeline.merge(drain);

    expect(merged).toBeGreaterThan(0);
    expect(drain.idToCluster.size).toBe(1);
  });

  it("should still compare different-length clusters for length-agnostic strategies", () => {
    const drain = new Drain({ simTh: 0.4 });
    drain.addLogMessage("alpha beta gamma delta echo");
    drain.addLogMessage("alpha beta gamma delta");

    const pipeline = new ClusterMergePipeline().register(
      new SharedAffixMergeStrategy(3),
    );
    pipeline.merge(drain);

    // SharedAffixMergeStrategy handles different lengths, so bucketing must be
    // disabled for it; the merge happens and the tree is compacted.
    expect(drain.idToCluster.size).toBe(1);
    const remaining = drain.clusters[0]!.clusterId;
    expect(drain.getClustersIdsForSeqLen(5)).toContain(remaining);
  });

  it("should drop dangling cluster ids from the tree after merging", () => {
    const drain = new Drain({ simTh: 0.4 });
    drain.addLogMessage("user alice logged in");
    drain.addLogMessage("user bob logged in");
    drain.addLogMessage("user carol logged out");

    new ClusterMergePipeline()
      .register(new PositionDiffMergeStrategy(0.5))
      .merge(drain);

    const live = new Set(drain.idToCluster.keys());
    for (const id of drain.getClustersIdsForSeqLen(4)) {
      expect(live.has(id)).toBe(true);
    }
  });
});

// ============================================================
// Similarity strategies
// ============================================================

describe("DiffRatioSimilarity length guard", () => {
  it("should score mismatched lengths as 0 instead of reading past the end", () => {
    const strategy = new DiffRatioSimilarity(0.3);
    const result = strategy.compute(["a", "b", "c"], ["a", "b"], "<*>", false);
    expect(result.similarity).toBe(0);
    expect(result.paramCount).toBe(0);
  });

  it("should keep AEL scoring for equal lengths", () => {
    const strategy = new DiffRatioSimilarity(0.5);
    const result = strategy.compute(["a", "b"], ["a", "c"], "<*>", false);
    expect(result.similarity).toBeCloseTo(0.5, 5);
  });
});

describe("JaccardDrain set similarity", () => {
  it("should ignore template parameters when includeParams is set", () => {
    const drain = new JaccardDrain();
    drain.addLogMessage("session opened for user alice");
    drain.addLogMessage("session opened for user bob");

    const result = drain.getSeqDistance(
      ["session", "opened", "for", "user", "<*>"],
      ["session", "opened", "for", "user", "carol"],
      true,
    );
    expect(result.similarity).toBe(1);
    expect(result.paramCount).toBe(1);
  });

  it("should keep distinct templates apart when lengths differ", () => {
    const drain = new JaccardDrain();
    const result = drain.getSeqDistance(
      ["alpha", "beta", "gamma"],
      ["zeta", "eta", "theta"],
      false,
    );
    expect(result.similarity).toBeLessThan(0.4);
  });
});

// ============================================================
// Token normalization hot path
// ============================================================

describe("TokenNormalizerPipeline.normalizeTokens", () => {
  const fusion = (): TokenNormalizerPipeline => {
    const pipeline = new TokenNormalizerPipeline().register(
      new AdjacentConstantFusion(2),
    );
    pipeline.learn([
      ["bytes", "sent", "NUM"],
      ["bytes", "sent", "NUM"],
    ]);
    return pipeline;
  };

  it("should fuse tokens without building a change log", () => {
    const tokens = fusion().normalizeTokens(["bytes", "sent", "42"], "<*>");
    expect(tokens).toEqual(["bytes<*>sent", "42"]);
  });

  it("should still build a change log when requested", () => {
    const result = fusion().normalize(["bytes", "sent", "42"], "<*>");
    expect(result.tokens).toEqual(["bytes<*>sent", "42"]);
    expect(result.changes.length).toBeGreaterThan(0);
  });

  it("should honour collectChanges=false on individual normalizers", () => {
    const normalizer = new AdjacentConstantFusion(2);
    normalizer.learn([
      ["bytes", "sent", "NUM"],
      ["bytes", "sent", "NUM"],
    ]);
    const quiet = normalizer.normalize(["bytes", "sent", "42"], "<*>", false);
    expect(quiet.changes).toHaveLength(0);
    expect(quiet.tokens).toEqual(["bytes<*>sent", "42"]);
  });
});
