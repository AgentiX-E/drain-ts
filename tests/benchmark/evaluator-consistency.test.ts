/**
 * Consistency between the array-based and compact evaluators.
 *
 * The full benchmark uses `evaluateCompact()` while the 2k benchmark uses
 * `evaluate()`. They previously implemented GA/FGA/PTA/FTA differently (the
 * compact FGA swapped precision and recall; its PTA compared per-message token
 * pairs instead of per-template tokens), so the two reports were not
 * comparable. Both now share the same metric kernels — these tests pin that.
 */
import { describe, it, expect } from "vitest";
import {
  evaluate,
  evaluateCompact,
  type GroundTruthEntry,
  type ParsedEntry,
} from "../../benchmark/evaluator.js";

const groundTruthTemplates = new Map<number, string[]>([
  [1, ["user", "<*>", "logged", "in"]],
  [2, ["connection", "from", "<*>", "port", "<*>"]],
  [3, ["disk", "usage", "<*>"]],
]);

const parsedClusterTemplates = new Map<number, string[]>([
  [10, ["user", "<*>", "logged", "in"]],
  [11, ["connection", "from", "<IP>", "port", "<NUM>"]],
  [12, ["disk", "usage", "<*>"]],
]);

function buildFixture(): {
  groundTruth: GroundTruthEntry[];
  parsed: ParsedEntry[];
} {
  const assignments: Array<[gtId: number, clusterId: number]> = [
    [1, 10],
    [1, 10],
    [1, 10],
    [2, 11],
    [2, 11],
    [3, 12],
    // A message of template 3 that ended up in the wrong cluster.
    [3, 10],
  ];

  const groundTruth = assignments.map(([templateId], i) => ({
    logLine: `message ${i}`,
    templateTokens: groundTruthTemplates.get(templateId)!,
    templateId,
  }));

  const parsed = assignments.map(([, clusterId]) => ({
    clusterId,
    templateTokens: parsedClusterTemplates.get(clusterId)!,
  }));

  return { groundTruth, parsed };
}

describe("evaluator consistency", () => {
  it("should report identical metrics from evaluate() and evaluateCompact()", () => {
    const { groundTruth, parsed } = buildFixture();

    const full = evaluate(groundTruth, parsed);
    const compact = evaluateCompact({
      gtTemplateIds: groundTruth.map((g) => g.templateId),
      clusterIds: parsed.map((p) => p.clusterId),
      gtTemplateTokens: groundTruthTemplates,
      parsedTemplateTokens: parsedClusterTemplates,
      totalMessages: groundTruth.length,
    });

    expect(compact.groupAccuracy).toBeCloseTo(full.groupAccuracy, 12);
    expect(compact.f1GroupAccuracy).toBeCloseTo(full.f1GroupAccuracy, 12);
    expect(compact.parsingTemplateAccuracy).toBeCloseTo(
      full.parsingTemplateAccuracy,
      12,
    );
    expect(compact.f1TemplateAccuracy).toBeCloseTo(full.f1TemplateAccuracy, 12);
    expect(compact.groundTruthTemplateCount).toBe(
      full.groundTruthTemplateCount,
    );
    expect(compact.parserClusterCount).toBe(full.parserClusterCount);
  });

  it("should accept typed arrays for per-message ids", () => {
    const { groundTruth, parsed } = buildFixture();

    const compact = evaluateCompact({
      gtTemplateIds: Int32Array.from(groundTruth.map((g) => g.templateId)),
      clusterIds: Int32Array.from(parsed.map((p) => p.clusterId)),
      gtTemplateTokens: groundTruthTemplates,
      parsedTemplateTokens: parsedClusterTemplates,
      totalMessages: groundTruth.length,
    });

    // 3 + 2 + 1 (tie broken by first-seen cluster) of 7 messages.
    expect(compact.groupAccuracy).toBeCloseTo(6 / 7, 12);
    expect(compact.parsingTemplateAccuracy).toBeGreaterThan(0.9);
  });

  it("should score a perfect parse as 1.0 across all metrics", () => {
    const result = evaluateCompact({
      gtTemplateIds: [1, 1],
      clusterIds: [7, 7],
      gtTemplateTokens: new Map([[1, ["x", "<*>", "y"]]]),
      parsedTemplateTokens: new Map([[7, ["x", "<*>", "y"]]]),
      totalMessages: 2,
    });

    expect(result.groupAccuracy).toBe(1);
    expect(result.f1GroupAccuracy).toBe(1);
    expect(result.parsingTemplateAccuracy).toBe(1);
    expect(result.f1TemplateAccuracy).toBe(1);
  });

  it("should handle an empty dataset without dividing by zero", () => {
    const result = evaluateCompact({
      gtTemplateIds: [],
      clusterIds: [],
      gtTemplateTokens: new Map(),
      parsedTemplateTokens: new Map(),
      totalMessages: 0,
    });

    expect(result.groupAccuracy).toBe(1);
    expect(result.parsingTemplateAccuracy).toBe(1);
    expect(result.totalMessages).toBe(0);
  });

  it("should treat masked parameters as interchangeable in PTA", () => {
    const result = evaluateCompact({
      gtTemplateIds: [1],
      clusterIds: [2],
      gtTemplateTokens: new Map([[1, ["from", "<*>"]]]),
      parsedTemplateTokens: new Map([[2, ["from", "<IP>"]]]),
      totalMessages: 1,
    });

    expect(result.parsingTemplateAccuracy).toBe(1);
  });
});
