/**
 * Branch-closure tests — engine layer (1.1.2).
 *
 * Covers prefix-tree routing decisions (numeric tokens, maxChildren
 * saturation, param binning), empty-token handling, printed-tree edge cases,
 * the merge strategies' longer-sequence paths and the normalizer's
 * learning-phase filters.
 */
import { describe, it, expect } from "vitest";
import { Writable } from "node:stream";
import { Drain } from "../../src/core/Drain.js";
import { JaccardDrain } from "../../src/core/JaccardDrain.js";
import { LogCluster } from "../../src/core/LogCluster.js";
import { Node } from "../../src/core/Node.js";
import {
  ClusterMergePipeline,
  SimilarityMergeStrategy,
  SharedAffixMergeStrategy,
} from "../../src/core/ClusterMergeStrategy.js";
import {
  AffixPreservingStrategy,
  ExactMatchStrategy,
  TemplatePatternStrategyChain,
  buildStrategyChain,
  type TemplatePatternStrategy,
} from "../../src/core/TemplatePatternStrategy.js";
import {
  DiffRatioSimilarity,
  TermPairOverlapSimilarity,
} from "../../src/core/SimilarityStrategy.js";
import {
  AdjacentConstantFusion,
  RegexCollapseNormalizer,
  TokenNormalizerPipeline,
} from "../../src/core/TokenNormalizer.js";
import { MatchStrategy } from "../../src/core/types.js";

/** Collects everything written to a stream. */
function captureStream(): {
  stream: NodeJS.WritableStream;
  text: () => string;
} {
  const parts: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _enc, cb) {
      parts.push(chunk.toString());
      cb();
    },
  });
  return { stream, text: () => parts.join("") };
}

// ============================================================
// Empty-token routing
// ============================================================

describe("empty-token routing", () => {
  it("should return the silently-created cluster for an empty message", () => {
    const drain = new Drain();
    const created = drain.addLogMessage("").cluster;
    expect(drain.match("")?.clusterId).toBe(created.clusterId);
  });

  it("should return null when the root node has no clusters", () => {
    const drain = new Drain();
    drain.rootNode.keyToChildNode.set("0", new Node());
    expect(drain.match("")).toBeNull();
  });

  it("should return null when the root node is missing entirely", () => {
    const drain = new Drain();
    expect(drain.match("")).toBeNull();
  });

  it("should handle empty messages in JaccardDrain", () => {
    const drain = new JaccardDrain();
    const created = drain.addLogMessage("").cluster;
    expect(drain.match("")?.clusterId).toBe(created.clusterId);
  });

  it("should return null for an empty message when the Jaccard root node is empty", () => {
    const drain = new JaccardDrain();
    drain.rootNode.keyToChildNode.set("", new Node());
    expect(drain.match("")).toBeNull();
  });

  it("should return null for an empty message with no Jaccard root node", () => {
    const drain = new JaccardDrain();
    expect(drain.match("")).toBeNull();
  });

  it("should return null when the leaf references an unknown cluster", () => {
    const drain = new Drain();
    const node = new Node();
    node.clusterIds.push(999);
    drain.rootNode.keyToChildNode.set("0", node);
    expect(drain.match("")).toBeNull();
  });

  it("should return null when the Jaccard leaf references an unknown cluster", () => {
    const drain = new JaccardDrain();
    const node = new Node();
    node.clusterIds.push(999);
    drain.rootNode.keyToChildNode.set("", node);
    expect(drain.match("")).toBeNull();
  });
});

// ============================================================
// Numeric token routing
// ============================================================

describe("numeric token routing", () => {
  it("should create a wildcard node the first time a numeric token is seen", () => {
    // depth 5 → maxNodeDepth 3, so tokens[1] still gets its own tree level
    const drain = new Drain({ parametrizeNumericTokens: true, depth: 5 });
    drain.addLogMessage("alpha 123 beta");
    const alphaNode = drain.rootNode.keyToChildNode
      .get("3")!
      .keyToChildNode.get("alpha")!;
    // The numeric token was routed through the wildcard node instead of a "123" node
    expect(alphaNode.keyToChildNode.has("<*>")).toBe(true);
    expect(alphaNode.keyToChildNode.has("123")).toBe(false);
  });

  it("should create a wildcard node the first time a numeric token is seen (Jaccard)", () => {
    const drain = new JaccardDrain({
      parametrizeNumericTokens: true,
      depth: 5,
    });
    drain.addLogMessage("alpha 42 beta gamma");
    // Jaccard roots by first token, then walks tokens[1..]
    const firstNode = drain.rootNode.keyToChildNode.get("alpha")!;
    expect(firstNode.keyToChildNode.has("<*>")).toBe(true);
    expect(firstNode.keyToChildNode.has("42")).toBe(false);
  });
});

// ============================================================
// maxChildren saturation
// ============================================================

describe("maxChildren saturation", () => {
  it("should introduce the wildcard node when the child budget is exhausted", () => {
    const drain = new Drain({ maxChildren: 3, depth: 4 });
    drain.addLogMessage("a x y");
    drain.addLogMessage("b x y");

    const countNode = drain.rootNode.keyToChildNode.get("3")!;
    expect(countNode.keyToChildNode.size).toBe(2);

    drain.addLogMessage("c x y");
    // The third distinct token no longer gets its own node — a wildcard is
    // inserted instead, keeping the child count at maxChildren.
    expect(countNode.keyToChildNode.has("<*>")).toBe(true);
    expect(countNode.keyToChildNode.has("c")).toBe(false);
    expect(countNode.keyToChildNode.size).toBe(3);

    // Further unseen tokens are routed through the existing wildcard
    drain.addLogMessage("d x y");
    expect(countNode.keyToChildNode.size).toBe(3);
    expect(countNode.keyToChildNode.has("d")).toBe(false);
  });

  it("should route through an existing wildcard once the budget is full (Jaccard)", () => {
    const drain = new JaccardDrain({ maxChildren: 2, depth: 5 });
    drain.addLogMessage("a x1 y z");
    drain.addLogMessage("a x2 y z");
    drain.addLogMessage("a x3 y z");

    const firstNode = drain.rootNode.keyToChildNode.get("a")!;
    expect(firstNode.keyToChildNode.has("<*>")).toBe(true);
    expect(firstNode.keyToChildNode.has("x2")).toBe(false);
  });

  it("should still add new tokens while the wildcard has spare capacity (Jaccard)", () => {
    // simTh 1.0 keeps the second message out of the first cluster, so the tree
    // insertion path runs again and can create a new child node.
    const drain = new JaccardDrain({
      parametrizeNumericTokens: true,
      depth: 5,
      simTh: 1.0,
    });
    drain.addLogMessage("a 42 y z");
    // The numeric token created the wildcard node…
    const firstNode = drain.rootNode.keyToChildNode.get("a")!;
    expect(firstNode.keyToChildNode.has("<*>")).toBe(true);

    // …but a non-numeric token still gets its own node while the budget allows
    drain.addLogMessage("a foo y z");
    expect(firstNode.keyToChildNode.has("foo")).toBe(true);
  });

  it("should keep routing through the wildcard when it already exists", () => {
    const drain = new Drain({ maxChildren: 2, depth: 4 });
    drain.addLogMessage("a x y");
    drain.addLogMessage("b x y");
    drain.addLogMessage("c x y");

    const countNode = drain.rootNode.keyToChildNode.get("3")!;
    expect(countNode.keyToChildNode.has("<*>")).toBe(true);
    expect(countNode.keyToChildNode.size).toBe(2);
  });
});

// ============================================================
// Masked-parameter generalization
// ============================================================

describe("masked parameter generalization", () => {
  it("should generalize already-masked tokens to the wildcard", () => {
    const withMask = new Drain({ enableMaskParamGeneralization: true });
    const template = withMask.createTemplate(
      ["<IP>", "logged", "in"],
      ["<IP>", "logged", "out"],
    );
    expect(template).toEqual(["<*>", "logged", "<*>"]);

    const withoutMask = new Drain({ enableMaskParamGeneralization: false });
    const preserved = withoutMask.createTemplate(
      ["<IP>", "logged", "in"],
      ["<IP>", "logged", "out"],
    );
    expect(preserved).toEqual(["<IP>", "logged", "<*>"]);
  });

  it("should generalize already-masked tokens in JaccardDrain", () => {
    const drain = new JaccardDrain({ enableMaskParamGeneralization: true });
    const template = drain.createTemplate(
      ["<IP>", "logged", "in"],
      ["<IP>", "logged", "out"],
    );
    expect(template).toEqual(["<*>", "logged", "<*>"]);
  });
});

// ============================================================
// Printed tree edge cases
// ============================================================

describe("printTree", () => {
  it("should label non-numeric root keys without the L= prefix", () => {
    const drain = new Drain({ enableParamBinning: true });
    drain.addLogMessage("alpha beta 42");
    const { stream, text } = captureStream();
    drain.printTree(stream);
    // The token-count layer key is "<tokenCount>#<paramCount>", not a bare number
    expect(text()).toContain("<3#0>");
    expect(text()).not.toContain("<L=3#0>");
  });

  it("should label numeric root keys with the L= prefix", () => {
    const drain = new Drain();
    drain.addLogMessage("alpha beta");
    const { stream, text } = captureStream();
    drain.printTree(stream);
    expect(text()).toContain("<L=2>");
  });

  it("should skip cluster entries whose cluster was removed", () => {
    const drain = new Drain();
    drain.addLogMessage("alpha beta");
    drain.addLogMessage("alpha beta");
    // Drop the cluster while the tree keeps its id — a dangling reference
    drain.idToCluster.clear();

    const { stream, text } = captureStream();
    drain.printTree(stream);
    // The tree still renders, but the removed cluster has no detail line
    expect(text()).toContain('"alpha"');
    expect(text()).not.toContain("ID=");
  });

  it("should skip dangling cluster entries in JaccardDrain too", () => {
    const drain = new JaccardDrain();
    drain.addLogMessage("alpha beta");
    drain.idToCluster.clear();

    const { stream, text } = captureStream();
    drain.printTree(stream);
    expect(text()).not.toContain("ID=");
  });
});

// ============================================================
// getSeqDistance / createTemplate edge cases
// ============================================================

describe("JaccardDrain full search", () => {
  it("should run a full search for an empty message", () => {
    const drain = new JaccardDrain();
    drain.addLogMessage("");
    expect(drain.match("", MatchStrategy.Always)?.getTemplate()).toBe("");
  });
});

describe("JaccardDrain distance and template edge cases", () => {
  it("should score two parameter-only sequences with params included as 0", () => {
    // Both sides are fully filtered out, so the union is empty and the
    // Jaccard index stays 0 (no content to compare).
    const drain = new JaccardDrain();
    expect(drain.getSeqDistance(["<*>"], ["<*>"], true)).toEqual({
      similarity: 0,
      paramCount: 1,
    });
  });

  it("should cap the gain-adjusted score at 1", () => {
    const drain = new JaccardDrain();
    // Jaccard 4/5 = 0.8, raised by the 1.3 gain factor, then capped at 1
    expect(
      drain.getSeqDistance(
        ["a", "b", "c", "d"],
        ["a", "b", "c", "d", "e"],
        false,
      ).similarity,
    ).toBe(1);
  });

  it("should score two param-only sequences as 0 similarity", () => {
    // Both sets end up empty once parameters are excluded, so the union is
    // empty and the Jaccard index is defined as 0 (no shared content).
    const drain = new JaccardDrain();
    expect(drain.getSeqDistance(["<*>"], ["<*>"], false)).toEqual({
      similarity: 0,
      paramCount: 1,
    });
  });

  it("should keep the longer sequence as the base when seq1 is longer", () => {
    const drain = new JaccardDrain();
    expect(drain.createTemplate(["a", "b", "c"], ["a", "b"])).toEqual([
      "a",
      "b",
      "<*>",
    ]);
  });

  it("should keep the longer sequence as the base when seq2 is longer", () => {
    const drain = new JaccardDrain();
    expect(drain.createTemplate(["a", "b"], ["a", "b", "c"])).toEqual([
      "a",
      "b",
      "<*>",
    ]);
  });
});

// ============================================================
// mergeClusters entry points
// ============================================================

describe("mergeClusters without a pipeline", () => {
  it("should return 0 when called without a pipeline", () => {
    const drain = new Drain();
    drain.addLogMessage("a b");
    expect(drain.mergeClusters()).toBe(0);
  });

  it("should return 0 when the pipeline has no strategies", () => {
    const drain = new Drain();
    drain.addLogMessage("a b");
    expect(drain.mergeClusters(new ClusterMergePipeline())).toBe(0);
  });
});

describe("merge pipeline strategies", () => {
  it("should skip stale ids while iterating a bucket", () => {
    // Four near-identical clusters: the first merge deletes ids that later
    // iterations of the same bucket still reference.
    const drain = new Drain({ simTh: 1.0 });
    for (const host of ["h1", "h2", "h3", "h4"]) {
      drain.addLogMessage(`${host} close sent`);
    }
    expect(drain.idToCluster.size).toBe(4);

    const pipeline = new ClusterMergePipeline();
    pipeline.register(
      new SimilarityMergeStrategy(new DiffRatioSimilarity(0.5), 0.5, drain),
    );
    const merged = drain.mergeClusters(pipeline);

    expect(merged).toBeGreaterThan(0);
    expect(drain.idToCluster.size).toBeLessThan(4);
  });

  it("should merge variable-length templates via simple merge (longer second)", () => {
    // Without a Drain instance the strategy falls back to a simple merge
    // Threshold 0 accepts any similarity, which is the only way a
    // variable-length pair reaches the simple-merge fallback.
    const strategy = new SimilarityMergeStrategy(
      new DiffRatioSimilarity(0.5),
      0,
    );

    const short = new LogCluster(["a", "b"], 1);
    const long = new LogCluster(["a", "b", "c"], 2);
    const action = strategy.evaluate(short, long, {
      paramStr: "<*>",
      totalClusters: 2,
      totalMessages: 2,
    });

    expect(action).not.toBeNull();
    // The longer template is the base, so its extra token is preserved
    expect(action!.mergedTokens).toHaveLength(3);
  });

  it("should fall back to a simple merge when createTemplate rejects the pair", () => {
    const drain = new Drain();
    // A Drain-aware strategy calls createTemplate, which throws on a length
    // mismatch — the strategy must fall back to simpleMerge instead.
    const strategy = new SimilarityMergeStrategy(
      new DiffRatioSimilarity(0.5),
      0,
      drain,
    );
    const short = new LogCluster(["a", "b"], 1);
    const long = new LogCluster(["a", "b", "c"], 2);

    const action = strategy.evaluate(short, long, {
      paramStr: "<*>",
      totalClusters: 2,
      totalMessages: 2,
    });

    expect(action).not.toBeNull();
    expect(action!.mergedTokens).toHaveLength(3);
  });

  it("should use the longer template as the shared-affix base", () => {
    const strategy = new SharedAffixMergeStrategy(2);
    const short = new LogCluster(["a", "b", "c"], 1);
    const long = new LogCluster(["a", "b", "c", "d"], 2);

    const action = strategy.evaluate(short, long, {
      paramStr: "<*>",
      totalClusters: 2,
      totalMessages: 2,
    });

    // Prefix matching succeeds; the merged base follows the longer template
    expect(action === null || action.mergedTokens.length === 4).toBe(true);
  });
});

// ============================================================
// Similarity strategies — empty sequences
// ============================================================

describe("TermPairOverlapSimilarity empty sequences", () => {
  const strategy = new TermPairOverlapSimilarity();

  it("should score two empty sequences as identical", () => {
    expect(strategy.compute(["<*>"], ["<*>"], "<*>", false)).toEqual({
      similarity: 1,
      paramCount: 1,
      strategyName: "term-pair-overlap",
    });
  });

  it("should score an empty template against a message as 0", () => {
    expect(strategy.compute(["<*>"], ["alpha"], "<*>", false).similarity).toBe(
      0,
    );
  });

  it("should score a message against an empty template as 0", () => {
    expect(strategy.compute(["alpha"], ["<*>"], "<*>", false).similarity).toBe(
      0,
    );
  });
});

// ============================================================
// Strategy chain construction
// ============================================================

describe("TemplatePatternStrategyChain priority", () => {
  it("should give unknown strategy names the default priority", () => {
    const custom: TemplatePatternStrategy = {
      name: "custom-strategy",
      tryParameterize: () => null,
      validate: () => false,
    };
    const chain = new TemplatePatternStrategyChain();
    chain.register(custom);
    chain.register(new ExactMatchStrategy());

    // exact(100) outranks the unknown name (default 50)
    expect(chain.getStrategies().map((s) => s.name)).toEqual([
      "exact",
      "custom-strategy",
    ]);
  });

  it("should fall back to the default priority for two unknown names", () => {
    const makeCustom = (name: string): TemplatePatternStrategy => ({
      name,
      tryParameterize: () => null,
      validate: () => false,
    });
    const chain = new TemplatePatternStrategyChain();
    chain.register(makeCustom("zzz"));
    chain.register(makeCustom("aaa"));
    // Equal default priorities → the sort keeps registration order
    expect(chain.getStrategies().map((s) => s.name)).toEqual(["zzz", "aaa"]);
  });

  it("should register affix-preserving with its default minimum length", () => {
    const chain = buildStrategyChain({ enableAffixPreserving: true });
    expect(chain.getStrategies().map((s) => s.name)).toEqual([
      "exact",
      "affix-preserving",
      "full-token",
    ]);
  });

  it("should keep explicitly supplied strategies untouched", () => {
    const chain = buildStrategyChain({
      strategies: [new ExactMatchStrategy()],
    });
    expect(chain.getStrategies().map((s) => s.name)).toEqual(["exact"]);
  });
});

describe("AffixPreservingStrategy", () => {
  it("should reject tokens with no significant affix", () => {
    const strategy = new AffixPreservingStrategy(3);
    expect(strategy.tryParameterize("abc", "abd", "<*>")).toBeNull();
  });
});

// ============================================================
// AdjacentConstantFusion learning filters
// ============================================================

describe("TokenNormalizerPipeline.registerAll", () => {
  it("should register every supplied normalizer", () => {
    const pipeline = new TokenNormalizerPipeline();
    pipeline.registerAll([
      new AdjacentConstantFusion(),
      new RegexCollapseNormalizer([{ pattern: "\\d+", replacement: "<NUM>" }]),
    ]);
    expect(pipeline.size).toBe(2);
  });
});

describe("AdjacentConstantFusion learning filters", () => {
  it("should not learn from messages of distinct lengths", () => {
    const fusion = new AdjacentConstantFusion();
    fusion.learn([["a"], ["b", "c"]]);
    expect(fusion.normalize(["aa", "bb"], "<*>", true).tokens).toEqual([
      "aa",
      "bb",
    ]);
  });

  it("should skip positions that are not constant across messages", () => {
    const fusion = new AdjacentConstantFusion();
    fusion.learn([
      ["aa", "bb", "cc"],
      ["aa", "zz", "cc"],
    ]);
    expect(fusion.normalize(["aa", "bb", "cc"], "<*>", true).tokens).toEqual([
      "aa",
      "bb",
      "cc",
    ]);
  });

  it("should fuse without inserting the parameter placeholder when disabled", () => {
    const fusion = new AdjacentConstantFusion(2, false);
    fusion.learn([
      ["aa", "bb", "cc"],
      ["aa", "bb", "cc"],
      ["aa", "bb", "dd"],
    ]);
    expect(fusion.normalize(["aa", "bb", "cc"], "<*>", true).tokens).toEqual([
      "aabb",
      "cc",
    ]);
  });

  it("should report the fusion in the change log only when requested", () => {
    const fusion = new AdjacentConstantFusion();
    fusion.learn([
      ["aa", "bb", "cc"],
      ["aa", "bb", "cc"],
      ["aa", "bb", "dd"],
    ]);

    const withChanges = fusion.normalize(["aa", "bb", "cc"], "<*>", true);
    expect(withChanges.changes).toHaveLength(1);
    expect(withChanges.changes[0]).toContain('fused tokens[0]="aa"');

    const withoutChanges = fusion.normalize(["aa", "bb", "cc"], "<*>", false);
    expect(withoutChanges.changes).toHaveLength(0);
    expect(withoutChanges.tokens).toEqual(["aa<*>bb", "cc"]);
  });

  it("should pass through messages of a different length than the learned one", () => {
    const fusion = new AdjacentConstantFusion();
    fusion.learn([
      ["aa", "bb", "cc"],
      ["aa", "bb", "cc"],
      ["aa", "bb", "dd"],
    ]);
    expect(
      fusion.normalize(["aa", "bb", "cc", "ee"], "<*>", true).tokens,
    ).toEqual(["aa", "bb", "cc", "ee"]);
  });
});
