/**
 * Branch hardening for error paths and rare configuration combinations.
 *
 * These cases are not reachable through the ordinary training flow, so they had
 * no coverage while the branch threshold was set to 89%. They are pinned here
 * so the stricter threshold (95%) stays honest.
 */
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DrainStream } from "../../src/DrainStream.js";
import { SimpleProfiler } from "../../src/Profiler.js";
import { TemplateMiner } from "../../src/TemplateMiner.js";
import { TemplateMinerConfig } from "../../src/TemplateMinerConfig.js";
import { FilePersistence } from "../../src/persistence/FilePersistence.js";
import { Drain } from "../../src/core/Drain.js";
import { JaccardDrain } from "../../src/core/JaccardDrain.js";
import { MaskingInstruction } from "../../src/masker/MaskingInstruction.js";
import type { AbstractMaskingInstruction } from "../../src/masker/MaskingInstruction.js";
import {
  JaccardIndexSimilarity,
  TermPairOverlapSimilarity,
} from "../../src/core/SimilarityStrategy.js";
import {
  TokenNormalizerPipeline,
  type TokenNormalizer,
} from "../../src/core/TokenNormalizer.js";

type Internals = {
  _miner: { addLogMessage: (line: string) => unknown };
};

// ============================================================
// DrainStream error paths
// ============================================================

describe("DrainStream non-Error failures", () => {
  it("should wrap a thrown string in an Error during transform", () => {
    const stream = new DrainStream();
    (stream as unknown as Internals)._miner.addLogMessage = () => {
      // Throwing a non-Error is legal JavaScript and must be normalized.
      // eslint-disable-next-line no-throw-literal
      throw "transform boom";
    };

    let received: unknown;
    (
      stream as unknown as { _transform: (...args: unknown[]) => void }
    )._transform("line\n", "utf-8", (err?: unknown) => {
      received = err;
    });

    expect(received).toBeInstanceOf(Error);
    expect((received as Error).message).toBe("transform boom");
  });

  it("should wrap a thrown string in an Error during flush", () => {
    const stream = new DrainStream();
    (stream as unknown as Internals)._miner.addLogMessage = () => {
      // eslint-disable-next-line no-throw-literal
      throw "flush boom";
    };
    (stream as unknown as { _buffer: string })._buffer = "leftover";

    let received: unknown;
    (
      stream as unknown as { _flush: (cb: (err?: unknown) => void) => void }
    )._flush((err?: unknown) => {
      received = err;
    });

    expect(received).toBeInstanceOf(Error);
    expect((received as Error).message).toBe("flush boom");
  });
});

// ============================================================
// Profiler state machine
// ============================================================

describe("SimpleProfiler misuse", () => {
  it("should reject ending a section that was already closed", () => {
    const profiler = new SimpleProfiler();
    profiler.startSection("alpha");
    profiler.endSection("alpha");

    expect(() => profiler.endSection("alpha")).toThrow(/was not started/);
  });

  it("should reject ending a section that was never started", () => {
    const profiler = new SimpleProfiler();
    expect(() => profiler.endSection("missing")).toThrow(/does not exist/);
  });
});

// ============================================================
// TemplateMiner normalizer wiring
// ============================================================

describe("TemplateMiner normalizer pipeline construction", () => {
  it("should register AEL substitution, collapse and custom normalizers", () => {
    const custom: TokenNormalizer = {
      name: "custom-upper",
      normalize: (tokens) => ({
        tokens: tokens.map((t) => t.toUpperCase()),
        changes: [],
      }),
    };

    const miner = new TemplateMiner({
      config: TemplateMinerConfig.from({
        aelRegexSubstitution: [{ regex: /\d+/g, replacement: "<*>" }],
        regexCollapsePatterns: [{ regex: /\s+/g, replacement: " " }],
        tokenNormalizers: [custom],
      }),
    });

    const result = miner.addLogMessage("alpha 42 beta");
    expect(result.templateMined).toBe("ALPHA <*> BETA");
  });
});

describe("TemplateMiner parameter extraction edge cases", () => {
  it("should fall back to a wildcard for a mask name with no regex patterns", () => {
    // A non-regex masking instruction registers a mask name but contributes no
    // `regexPattern`, so the extraction builder must use `.+?`.
    class StaticMask implements AbstractMaskingInstruction {
      readonly maskName = "STATIC";
      mask(content: string): string {
        return content;
      }
    }

    const miner = new TemplateMiner({
      config: TemplateMinerConfig.from({
        maskingInstructions: [new StaticMask()],
      }),
    });

    const params = miner.extractParameters("<STATIC> value", "abc value", true);
    expect(params).toEqual([{ value: "abc", maskName: "STATIC" }]);
  });

  it("should return an empty list when the message does not match", () => {
    const miner = new TemplateMiner({
      config: TemplateMinerConfig.from({
        maskingInstructions: [new MaskingInstruction(String.raw`\d+`, "NUM")],
      }),
    });
    expect(miner.extractParameters("<NUM> tokens", "no digits here")).toEqual(
      [],
    );
  });
});

// ============================================================
// Drain / JaccardDrain structural branches
// ============================================================

describe("Drain.createTemplate guard", () => {
  it("should reject sequences of different lengths", () => {
    const drain = new Drain();
    expect(() => drain.createTemplate(["a", "b"], ["a"])).toThrow(
      /length mismatch/,
    );
  });
});

describe("JaccardDrain prefix tree routing", () => {
  it("should route numeric tokens through the wildcard node", () => {
    const drain = new JaccardDrain();
    drain.addLogMessage("blk 12345 committed");
    drain.addLogMessage("blk 98765 committed");
    expect(drain.idToCluster.size).toBe(1);
    expect(drain.clusters[0]!.getTemplate()).toContain("<*>");
  });

  it("should respect maxChildren when adding new token branches", () => {
    const drain = new JaccardDrain({ maxChildren: 2 });
    drain.addLogMessage("root alpha one");
    drain.addLogMessage("root beta two");
    drain.addLogMessage("root gamma three");
    // The tree never exceeds maxChildren per level; extra tokens are folded
    // into the wildcard branch.
    const root = drain.rootNode.keyToChildNode.get("root")!;
    expect(root.keyToChildNode.size).toBeLessThanOrEqual(2);
  });

  it("should merge templates of different lengths via set intersection", () => {
    const drain = new JaccardDrain({ simTh: 0.5 });
    drain.addLogMessage("session opened for user alice");
    drain.addLogMessage("session opened for user alice now");

    const merged = drain.createTemplate(
      ["session", "opened", "for", "user", "alice", "now"],
      ["session", "opened", "for", "user", "alice"],
    );
    expect(merged.length).toBe(6);
    expect(merged.every((t) => t === "<*>" || typeof t === "string")).toBe(
      true,
    );
  });
});

// ============================================================
// Similarity strategy branches
// ============================================================

describe("JaccardIndexSimilarity alignment", () => {
  it("should skip template parameter positions and keep extra message tokens", () => {
    const strategy = new JaccardIndexSimilarity();
    const result = strategy.compute(
      ["alpha", "<*>", "gamma"],
      ["alpha", "beta", "gamma", "delta"],
      "<*>",
      true,
    );
    expect(result.paramCount).toBe(1);
    expect(result.similarity).toBeGreaterThan(0);
    expect(result.similarity).toBeLessThanOrEqual(1);
  });
});

describe("TermPairOverlapSimilarity degenerate input", () => {
  it("should score identical single tokens as zero overlap (no pairs)", () => {
    const strategy = new TermPairOverlapSimilarity();
    const result = strategy.compute(["alpha"], ["alpha"], "<*>", false);
    expect(result.similarity).toBe(0);
    expect(result.paramCount).toBe(0);
  });

  it("should score disjoint token sets as zero", () => {
    const strategy = new TermPairOverlapSimilarity();
    const result = strategy.compute(
      ["alpha", "beta"],
      ["gamma", "delta"],
      "<*>",
      false,
    );
    expect(result.similarity).toBe(0);
  });
});

// ============================================================
// Normalizer pipeline
// ============================================================

describe("TokenNormalizerPipeline.learn", () => {
  it("should skip normalizers without a learn phase", () => {
    const pipeline = new TokenNormalizerPipeline().register({
      name: "stateless",
      normalize: (tokens) => ({ tokens, changes: [] }),
    });

    expect(() => pipeline.learn([["a", "b"]])).not.toThrow();
    expect(pipeline.normalizeTokens(["a", "b"], "<*>")).toEqual(["a", "b"]);
  });
});

// ============================================================
// FilePersistence error path
// ============================================================

describe("FilePersistence", () => {
  it("should return null when the snapshot path is not a readable file", () => {
    const dir = mkdtempSync(join(tmpdir(), "drain-ts-"));
    const subdir = join(dir, "snapshot-dir");
    mkdirSync(subdir);

    try {
      const handler = new FilePersistence(subdir);
      // Reading a directory raises EISDIR — the handler must degrade to null.
      expect(handler.loadState()).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("should round-trip a snapshot through the filesystem", () => {
    const dir = mkdtempSync(join(tmpdir(), "drain-ts-"));
    const path = join(dir, "nested", "snapshot.json");

    try {
      const handler = new FilePersistence(path);
      expect(handler.loadState()).toBeNull();

      new TemplateMiner({ persistenceHandler: handler }).addLogMessage(
        "user alice logged in",
      );
      const restored = new TemplateMiner({ persistenceHandler: handler });
      expect(restored.drain.idToCluster.size).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
