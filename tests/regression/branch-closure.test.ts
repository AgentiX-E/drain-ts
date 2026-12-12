/**
 * Branch-closure tests — miner layer (1.1.2).
 *
 * Each test drives a code path that branch coverage previously missed:
 * alternative configuration branches, async persistence failure handling,
 * snapshot recovery fallbacks and stream framing edge cases. No mocks are
 * used — the persistence handlers below are ordinary implementations of the
 * public `PersistenceHandler` contract.
 */
import { describe, it, expect, vi } from "vitest";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DrainStream } from "../../src/DrainStream.js";
import { LRUCache } from "../../src/LRUCache.js";
import { NullProfiler, SimpleProfiler } from "../../src/Profiler.js";
import { TemplateMiner } from "../../src/TemplateMiner.js";
import { TemplateMinerConfig } from "../../src/TemplateMinerConfig.js";
import { FilePersistence } from "../../src/persistence/FilePersistence.js";
import { MemoryPersistence } from "../../src/persistence/MemoryPersistence.js";
import type { PersistenceHandler } from "../../src/persistence/PersistenceHandler.js";
import { toError, toErrorMessage } from "../../src/util/errors.js";
import { JaccardDrain } from "../../src/core/JaccardDrain.js";
import { Drain } from "../../src/core/Drain.js";
import { FullTokenParameterizationStrategy } from "../../src/core/TemplatePatternStrategy.js";
import { AdjacentConstantFusion } from "../../src/core/TokenNormalizer.js";
import type { AddLogResult } from "../../src/core/types.js";

const encoder = new TextEncoder();

/** Persistence handler whose async load always fails. */
class RejectingLoadPersistence implements PersistenceHandler {
  loadState(): Promise<Uint8Array | null> {
    return Promise.reject(new Error("load failed"));
  }
  saveState(): void {}
}

/** Persistence handler whose async save always fails. */
class RejectingSavePersistence implements PersistenceHandler {
  loadState(): null {
    return null;
  }
  saveState(): Promise<void> {
    return Promise.reject(new Error("disk full"));
  }
}

/** Persistence handler that serves a fixed, caller-supplied snapshot. */
class FixedSnapshotPersistence implements PersistenceHandler {
  constructor(private readonly _state: string) {}
  loadState(): Uint8Array {
    return encoder.encode(this._state);
  }
  saveState(): void {}
}

// ============================================================
// Error helpers
// ============================================================

describe("toError / toErrorMessage", () => {
  it("should pass Error instances through unchanged", () => {
    const original = new TypeError("bad type");
    expect(toError(original)).toBe(original);
    expect(toErrorMessage(original)).toBe("bad type");
  });

  it("should wrap thrown strings into Error instances", () => {
    const wrapped = toError("boom");
    expect(wrapped).toBeInstanceOf(Error);
    expect(wrapped.message).toBe("boom");
    expect(toErrorMessage("boom")).toBe("boom");
  });

  it("should stringify thrown non-Error objects", () => {
    expect(toError({ code: 42 }).message).toBe("[object Object]");
    expect(toErrorMessage({ code: 42 })).toBe("[object Object]");
  });
});

// ============================================================
// LRUCache
// ============================================================

describe("LRUCache zero capacity", () => {
  it("should keep only the last written entry when capacity is 0", () => {
    const cache = new LRUCache<string, number>(0);
    cache.set("a", 1);
    expect(cache.size).toBe(1);
    expect(cache.get("a")).toBe(1);

    cache.set("b", 2);
    expect(cache.size).toBe(1);
    expect(cache.has("a")).toBe(false);
    expect(cache.get("b")).toBe(2);
  });
});

// ============================================================
// Profiler
// ============================================================

describe("SimpleProfiler incomplete sections", () => {
  it("should report N/A instead of NaN for sections that never completed", () => {
    const lines: string[] = [];
    const profiler = new SimpleProfiler(10, "total", (msg) => lines.push(msg));

    profiler.startSection("total");
    profiler.startSection("pending");
    profiler.endSection("total");
    profiler.report(0);

    const report = lines.join("\n");
    expect(report).toContain("pending");
    expect(report).toContain("N/A (N/A) ms / 1000 samples");
    expect(report).toContain("N/A (N/A) hz");
    expect(report).not.toContain("NaN");
  });
});

// ============================================================
// DrainStream framing
// ============================================================

describe("DrainStream partial chunks", () => {
  it("should hold an unterminated chunk until the newline arrives", async () => {
    const stream = new DrainStream();
    const results: AddLogResult[] = [];
    stream.on("data", (item: AddLogResult) => results.push(item));

    stream.write("hello wor");
    expect(results).toHaveLength(0);
    expect(stream.lineCount).toBe(0);

    const received = once(stream, "data");
    stream.write("ld\n");
    await received;

    expect(results).toHaveLength(1);
    expect(results[0]!.templateMined).toBe("hello world");
    expect(stream.lineCount).toBe(1);
    stream.end();
  });

  it("should flush a trailing line without a newline on end", async () => {
    const stream = new DrainStream({ objectMode: false });
    const chunks: string[] = [];
    stream.on("data", (chunk: Buffer | string) =>
      chunks.push(chunk.toString()),
    );

    stream.write("no newline here");
    stream.end();
    await once(stream, "end");

    expect(chunks).toHaveLength(1);
    expect(JSON.parse(chunks[0]!).templateMined).toBe("no newline here");
  });
});

// ============================================================
// FilePersistence
// ============================================================

describe("FilePersistence load failures", () => {
  it("should return null and log when the snapshot path is unreadable", () => {
    const dir = mkdtempSync(join(tmpdir(), "drain-ts-fp-"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const handler = new FilePersistence(dir);
      expect(handler.loadState()).toBeNull();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0]![0])).toContain(
        "failed to load snapshot",
      );
    } finally {
      errorSpy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ============================================================
// TemplateMiner — engine / strategy / profiler wiring
// ============================================================

describe("TemplateMiner engine selection", () => {
  it("should build a JaccardDrain when config.engine is JaccardDrain", () => {
    const miner = new TemplateMiner({
      config: TemplateMinerConfig.from({ engine: "JaccardDrain" }),
    });
    expect(miner.drain).toBeInstanceOf(JaccardDrain);
    expect(miner.addLogMessage("alpha beta").templateMined).toBe("alpha beta");
  });

  it("should build a Drain by default", () => {
    const miner = new TemplateMiner();
    expect(miner.drain).toBeInstanceOf(Drain);
  });
});

describe("TemplateMiner custom strategy chain", () => {
  it("should honour an explicitly supplied strategy list", () => {
    const miner = new TemplateMiner({
      config: TemplateMinerConfig.from({
        // Only the full-token strategy — no affix or regex strategies.
        templatePatternStrategies: [new FullTokenParameterizationStrategy()],
      }),
    });
    expect(
      miner.drain.strategyChain.getStrategies().map((s) => s.name),
    ).toEqual(["full-token"]);
    miner.addLogMessage("user alice logged in");
    const result = miner.addLogMessage("user bob logged in");
    expect(result.templateMined).toBe("user <*> logged in");
  });
});

describe("TemplateMiner profiler wiring", () => {
  it("should use SimpleProfiler when profiling is enabled", () => {
    const miner = new TemplateMiner({
      config: TemplateMinerConfig.from({ profilingEnabled: true }),
    });
    expect(miner.profiler).toBeInstanceOf(SimpleProfiler);
  });

  it("should use NullProfiler when profiling is disabled", () => {
    const miner = new TemplateMiner();
    expect(miner.profiler).toBeInstanceOf(NullProfiler);
  });
});

// ============================================================
// TemplateMiner — preprocessor branches
// ============================================================

describe("TemplateMiner preprocessor", () => {
  const config = TemplateMinerConfig.from({
    preprocessor: (msg: string) => msg.replace(/\s+/g, " "),
  });

  it("should apply the preprocessor when adding messages", () => {
    const miner = new TemplateMiner({ config });
    expect(miner.addLogMessage("hello    world").templateMined).toBe(
      "hello world",
    );
  });

  it("should apply the preprocessor when matching", () => {
    const miner = new TemplateMiner({ config });
    miner.addLogMessage("alpha beta");
    const match = miner.match("alpha    beta");
    expect(match).not.toBeNull();
    expect(match!.getTemplate()).toBe("alpha beta");
  });

  it("should apply the preprocessor when extracting parameters", () => {
    const miner = new TemplateMiner({ config });
    const params = miner.extractParameters("user <*> here", "user    bob here");
    expect(params).toEqual([{ value: "bob", maskName: "*" }]);
  });

  it("should apply the preprocessor in learnTokens", () => {
    const fusion = new AdjacentConstantFusion();
    const miner = new TemplateMiner({
      config: TemplateMinerConfig.from({
        preprocessor: (msg: string) => msg.replace(/\s+/g, " "),
        tokenNormalizers: [fusion],
      }),
    });
    miner.learnTokens(["aa   bb cc", "aa   bb cc", "aa   bb dd"]);
    // Whitespace runs were collapsed before tokenization, so the constant
    // "aa bb" pair was learned and fused on the next message.
    expect(miner.addLogMessage("aa bb cc").templateMined).toBe("aa<*>bb cc");
  });
});

// ============================================================
// TemplateMiner — learnTokens early exit
// ============================================================

describe("TemplateMiner learnTokens with no normalizers", () => {
  it("should be a no-op when the normalizer pipeline is empty", () => {
    const miner = new TemplateMiner();
    miner.learnTokens(["anything at all", "anything at all"]);
    // Nothing was learned and no clusters were created
    expect(miner.drain.idToCluster.size).toBe(0);
  });
});

// ============================================================
// TemplateMiner — async factory
// ============================================================

describe("TemplateMiner.create", () => {
  it("should skip awaiting when there is no persistence handler", async () => {
    const miner = await TemplateMiner.create();
    expect(miner.initPromise).toBeNull();
    expect(miner.addLogMessage("x y").templateMined).toBe("x y");
  });

  it("should await async state loading", async () => {
    const source = new TemplateMiner();
    source.addLogMessage("alpha beta gamma");

    class AsyncPersistence implements PersistenceHandler {
      loadState(): Promise<Uint8Array> {
        return Promise.resolve(
          encoder.encode(
            JSON.stringify({
              version: "1.1.2",
              clusters_counter: 1,
              clusters: [
                {
                  cluster_id: 0,
                  log_template_tokens: ["alpha", "beta", "gamma"],
                  size: 1,
                },
              ],
            }),
          ),
        );
      }
      saveState(): void {}
    }

    const miner = await TemplateMiner.create({
      persistenceHandler: new AsyncPersistence(),
    });
    expect(miner.drain.idToCluster.size).toBe(1);
    expect(miner.match("alpha beta gamma")!.getTemplate()).toBe(
      "alpha beta gamma",
    );
  });
});

// ============================================================
// TemplateMiner — persistence error paths
// ============================================================

describe("TemplateMiner persistence failures", () => {
  it("should route async load failures to onError", async () => {
    const errors: Array<[string, Error]> = [];
    const miner = await TemplateMiner.create({
      config: TemplateMinerConfig.from({
        onError: (context, err) => errors.push([context, err]),
      }),
      persistenceHandler: new RejectingLoadPersistence(),
    });

    expect(errors).toHaveLength(1);
    expect(errors[0]![0]).toBe("loadState");
    expect(errors[0]![1].message).toBe("load failed");
    // The miner is still usable after a failed restore
    expect(miner.addLogMessage("a b").changeType).toBe("cluster_created");
  });

  it("should log async load failures when no onError handler is set", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await TemplateMiner.create({
        persistenceHandler: new RejectingLoadPersistence(),
      });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0]![0])).toContain(
        "Failed to load state",
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("should route async save failures to onError", async () => {
    const errors: Array<[string, Error]> = [];
    const miner = new TemplateMiner({
      config: TemplateMinerConfig.from({
        onError: (context, err) => errors.push([context, err]),
      }),
      persistenceHandler: new RejectingSavePersistence(),
    });

    miner.addLogMessage("brand new line");
    // Let the rejected save promise settle
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(errors).toHaveLength(1);
    expect(errors[0]![0]).toBe("saveState(cluster_created (1))");
    expect(errors[0]![1].message).toBe("disk full");
  });

  it("should log async save failures when no onError handler is set", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const miner = new TemplateMiner({
        persistenceHandler: new RejectingSavePersistence(),
      });
      miner.addLogMessage("brand new line");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0]![0])).toContain(
        "Failed to save state",
      );
    } finally {
      errorSpy.mockRestore();
    }
  });
});

// ============================================================
// TemplateMiner — snapshot loading edge cases
// ============================================================

describe("TemplateMiner snapshot recovery", () => {
  it("should ignore a snapshot without a clusters array", () => {
    const miner = new TemplateMiner({
      persistenceHandler: new FixedSnapshotPersistence(
        JSON.stringify({ version: "1.1.2" }),
      ),
    });
    expect(miner.drain.idToCluster.size).toBe(0);
    expect(miner.addLogMessage("a b").clusterId).toBe(1);
  });

  it("should ignore a snapshot whose clusters field is not an array", () => {
    const miner = new TemplateMiner({
      persistenceHandler: new FixedSnapshotPersistence(
        JSON.stringify({ version: "1.1.2", clusters: "nope" }),
      ),
    });
    expect(miner.drain.idToCluster.size).toBe(0);
  });

  it("should derive clustersCounter for pre-0.1.1 snapshots", () => {
    const miner = new TemplateMiner({
      persistenceHandler: new FixedSnapshotPersistence(
        JSON.stringify({
          version: "0.1.0",
          clusters: [
            { cluster_id: 3, log_template_tokens: ["a", "b"], size: 2 },
            { cluster_id: 7, log_template_tokens: ["c", "d"], size: 1 },
          ],
        }),
      ),
    });
    expect(miner.drain.clustersCounter).toBe(7);
    // The next cluster continues after the highest restored id
    expect(miner.addLogMessage("e f").clusterId).toBe(8);
  });

  it("should keep the highest id when snapshot clusters are unordered", () => {
    const miner = new TemplateMiner({
      persistenceHandler: new FixedSnapshotPersistence(
        JSON.stringify({
          version: "0.1.0",
          clusters: [
            { cluster_id: 5, log_template_tokens: ["a", "b"], size: 1 },
            { cluster_id: 2, log_template_tokens: ["c", "d"], size: 1 },
          ],
        }),
      ),
    });
    expect(miner.drain.clustersCounter).toBe(5);
  });

  it("should restore the exact clustersCounter when the snapshot provides it", () => {
    const miner = new TemplateMiner({
      persistenceHandler: new FixedSnapshotPersistence(
        JSON.stringify({
          version: "1.1.2",
          clusters_counter: 12,
          clusters: [
            { cluster_id: 3, log_template_tokens: ["a", "b"], size: 2 },
          ],
        }),
      ),
    });
    expect(miner.drain.clustersCounter).toBe(12);
    expect(miner.addLogMessage("e f").clusterId).toBe(13);
  });

  it("should round-trip a mined model through MemoryPersistence", () => {
    const storage = new MemoryPersistence();
    const first = new TemplateMiner({ persistenceHandler: storage });
    first.addLogMessage("user alice logged in");
    first.addLogMessage("user bob logged in");

    const second = new TemplateMiner({ persistenceHandler: storage });
    expect(second.drain.idToCluster.size).toBe(1);
    expect(second.match("user carol logged in")!.getTemplate()).toBe(
      "user <*> logged in",
    );
  });

  it("should load a compressed snapshot written by another miner", () => {
    const dir = mkdtempSync(join(tmpdir(), "drain-ts-snap-"));
    const file = join(dir, "snapshot.json");
    try {
      const config = TemplateMinerConfig.from({ snapshotCompressState: true });
      const first = new TemplateMiner({
        config,
        persistenceHandler: new FilePersistence(file),
      });
      first.addLogMessage("disk usage high on node1");
      expect(first.drain.idToCluster.size).toBe(1);

      const second = new TemplateMiner({
        config,
        persistenceHandler: new FilePersistence(file),
      });
      expect(second.drain.idToCluster.size).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ============================================================
// TemplateMinerConfig — factory and ini parsing branches
// ============================================================

describe("TemplateMinerConfig.from", () => {
  it("should ignore explicitly undefined overrides", () => {
    const config = TemplateMinerConfig.from({
      simTh: undefined,
      depth: 6,
    });
    expect(config.simTh).toBe(0.4);
    expect(config.depth).toBe(6);
  });
});

describe("TemplateMinerConfig.fromIni branches", () => {
  it("should merge repeated section headers", () => {
    const config = TemplateMinerConfig.fromIni(
      ["[DRAIN]", "sim_th = 0.6", "[DRAIN]", "depth = 6"].join("\n"),
    );
    expect(config.simTh).toBe(0.6);
    expect(config.depth).toBe(6);
  });

  it("should fall back to a raw string when a JSON array is malformed", () => {
    const config = TemplateMinerConfig.fromIni(
      ["[DRAIN]", "extra_delimiters = [unquoted, bare]"].join("\n"),
    );
    expect(config.drainExtraDelimiters).toEqual(["[unquoted, bare]"]);
  });

  it("should accept a single JSON object for an array-valued key", () => {
    const config = TemplateMinerConfig.fromIni(
      [
        "[MASKING]",
        'masking = {"regex_pattern": "\\\\d+", "mask_with": "NUM"}',
      ].join("\n"),
    );
    expect(config.maskingInstructions).toHaveLength(1);
  });
});
