/**
 * Benchmark evaluation metrics for log parsing accuracy.
 *
 * Implements the metrics defined in the Loghub-2.0 benchmark framework
 * (Jiang et al., ISSTA 2024):
 *
 * - Grouping Accuracy (GA): proportion of messages correctly grouped by template.
 * - F1 of Grouping Accuracy (FGA): F1-score variant of GA.
 * - Parsing Template Accuracy (PTA): token-level accuracy of mined templates.
 * - F1 of Template Accuracy (FTA): F1-score variant of PTA.
 *
 * Reference: logpai/loghub-2.0 benchmark/evaluation/
 */

export interface EvaluationResult {
  /** Grouping Accuracy: correct groups / total messages. */
  groupAccuracy: number;
  /** F1-score of Grouping Accuracy. */
  f1GroupAccuracy: number;
  /** Parsing Template Accuracy: correct tokens / total tokens across all templates. */
  parsingTemplateAccuracy: number;
  /** F1-score of Parsing Template Accuracy. */
  f1TemplateAccuracy: number;
  /** Total number of log messages in the dataset. */
  totalMessages: number;
  /** Number of unique templates in ground truth. */
  groundTruthTemplateCount: number;
  /** Number of clusters produced by the parser. */
  parserClusterCount: number;
}

/**
 * Ground truth format: each log line maps to a template ID and the parsed template tokens.
 */
export interface GroundTruthEntry {
  /** The raw log line (after preprocessing — timestamps/metadata may be removed). */
  logLine: string;
  /** The ground-truth template tokens. */
  templateTokens: string[];
  /** The ground-truth template ID. */
  templateId: number;
}

/**
 * Parser output format: each log line produces a cluster ID and template tokens.
 */
export interface ParsedEntry {
  /** The cluster ID assigned by the parser. */
  clusterId: number;
  /** The template tokens mined by the parser. */
  templateTokens: string[];
}

// ============================================================
// Shared metric kernels
// ============================================================

/**
 * Grouping metrics derived from a single pass over per-message assignments.
 *
 * ## Why a contingency table
 *
 * The naive definition ("for each ground-truth group, find the parser cluster
 * with the largest intersection") is quadratic in the number of groups and was
 * implemented as `O(GT × PARSED × groupSize)` — for a 16.6M-message dataset
 * with ~1300 templates that is ~10¹⁰ set lookups and effectively hangs the
 * full benchmark. Because every intersection can only contain messages that
 * carry that exact (gtId, clusterId) pair, the intersection sizes are fully
 * described by a contingency table that is built in one `O(n)` pass.
 */
export interface GroupingMetrics {
  /** Fraction of messages assigned to the majority cluster of their GT group. */
  groupAccuracy: number;
  /** F1 over macro-averaged precision/recall of the best cluster per GT group. */
  f1GroupAccuracy: number;
  /** Number of distinct ground-truth template IDs. */
  groundTruthTemplateCount: number;
  /** Number of distinct parser cluster IDs. */
  parserClusterCount: number;
}

/**
 * Computes GA/FGA from aligned ground-truth and parser ID arrays.
 *
 * @param gtIds - Ground-truth template ID per message.
 * @param clusterIds - Parser cluster ID per message (same order).
 * @param totalMessages - Number of aligned messages.
 */
function computeGroupingMetrics(
  gtIds: ArrayLike<number>,
  clusterIds: ArrayLike<number>,
  totalMessages: number,
): GroupingMetrics {
  const total = Math.min(totalMessages, gtIds.length, clusterIds.length);
  if (total === 0) {
    return {
      groupAccuracy: 1.0,
      f1GroupAccuracy: 1.0,
      groundTruthTemplateCount: 0,
      parserClusterCount: 0,
    };
  }

  // gtId → (clusterId → message count)
  const pairs = new Map<number, Map<number, number>>();
  const gtSizes = new Map<number, number>();
  const clusterSizes = new Map<number, number>();

  for (let i = 0; i < total; i++) {
    const gtId = gtIds[i]!;
    const clusterId = clusterIds[i]!;

    let row = pairs.get(gtId);
    if (row === undefined) {
      row = new Map();
      pairs.set(gtId, row);
    }
    row.set(clusterId, (row.get(clusterId) ?? 0) + 1);
    gtSizes.set(gtId, (gtSizes.get(gtId) ?? 0) + 1);
    clusterSizes.set(clusterId, (clusterSizes.get(clusterId) ?? 0) + 1);
  }

  let correctMessages = 0;
  let precisionSum = 0;
  let recallSum = 0;

  for (const [gtId, row] of pairs) {
    let bestCount = 0;
    let bestClusterSize = 0;
    for (const [clusterId, count] of row) {
      if (count > bestCount) {
        bestCount = count;
        bestClusterSize = clusterSizes.get(clusterId) ?? 0;
      }
    }

    correctMessages += bestCount;
    if (bestClusterSize > 0) {
      precisionSum += bestCount / bestClusterSize;
    }
    recallSum += bestCount / (gtSizes.get(gtId) ?? 1);
  }

  const groupCount = pairs.size;
  const avgPrecision = precisionSum / groupCount;
  const avgRecall = recallSum / groupCount;
  const f1GroupAccuracy =
    avgPrecision + avgRecall > 0
      ? (2 * avgPrecision * avgRecall) / (avgPrecision + avgRecall)
      : 0;

  return {
    groupAccuracy: correctMessages / total,
    f1GroupAccuracy,
    groundTruthTemplateCount: groupCount,
    parserClusterCount: clusterSizes.size,
  };
}

/**
 * Parsing-template metrics computed from template-token maps.
 *
 * A ground-truth template is compared against the parser cluster with the
 * largest token overlap among clusters of the same token count; tokens match
 * when they are identical or both are masked parameters (`<...>`).
 *
 * ## Why the maps
 *
 * Comparing templates (rather than per-message token pairs) keeps the metric
 * independent of message volume: a 16.6M-message dataset is scored by its
 * ~1300 templates instead of by 16.6M comparisons.
 */
export interface TemplateMetrics {
  /** Correctly matched token positions / total compared token positions. */
  parsingTemplateAccuracy: number;
  /** F1 over macro-averaged precision/recall of matched templates. */
  f1TemplateAccuracy: number;
}

function computeTemplateMetrics(
  gtTemplateTokens: Map<number, readonly string[]>,
  parsedTemplateTokens: Map<number, readonly string[]>,
): TemplateMetrics {
  let totalCorrectTokens = 0;
  let totalTokens = 0;
  let precisionSum = 0;
  let recallSum = 0;
  let matchedGtCount = 0;

  for (const gtTokens of gtTemplateTokens.values()) {
    let bestOverlap = 0;
    let bestParsedLength = 0;

    for (const parsedTokens of parsedTemplateTokens.values()) {
      // Position-wise comparison only makes sense for equal token counts.
      if (gtTokens.length !== parsedTokens.length) continue;

      let overlap = 0;
      for (let j = 0; j < gtTokens.length; j++) {
        const gtTok = gtTokens[j]!;
        const parsedTok = parsedTokens[j]!;
        if (
          gtTok === parsedTok ||
          (isMaskedToken(gtTok) && isMaskedToken(parsedTok))
        ) {
          overlap++;
        }
      }

      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestParsedLength = parsedTokens.length;
      }
    }

    if (bestParsedLength > 0 && gtTokens.length > 0) {
      totalCorrectTokens += bestOverlap;
      totalTokens += gtTokens.length;
      precisionSum += bestOverlap / bestParsedLength;
      recallSum += bestOverlap / gtTokens.length;
      matchedGtCount++;
    }
  }

  const pta = totalTokens > 0 ? totalCorrectTokens / totalTokens : 0;
  const avgP = matchedGtCount > 0 ? precisionSum / matchedGtCount : 0;
  const avgR = matchedGtCount > 0 ? recallSum / matchedGtCount : 0;
  const fta = avgP + avgR > 0 ? (2 * avgP * avgR) / (avgP + avgR) : 0;

  return { parsingTemplateAccuracy: pta, f1TemplateAccuracy: fta };
}

// ============================================================
// Grouping Accuracy (GA)
// ============================================================

/**
 * Calculates Grouping Accuracy.
 *
 * Algorithm:
 * 1. For each ground-truth template group, find the parser cluster that holds
 *    the most messages of that group (majority cluster).
 * 2. Messages whose parser cluster matches the majority assignment are correct.
 * 3. GA = correct / total messages.
 *
 * This measures whether the parser groups the SAME messages together as
 * the ground truth does.
 *
 * @param groundTruth - Ground-truth entries (template ID per message).
 * @param parsed - Parser output (cluster ID per message), same order.
 */
export function calculateGroupAccuracy(
  groundTruth: GroundTruthEntry[],
  parsed: ParsedEntry[],
): { groupAccuracy: number; f1GroupAccuracy: number } {
  if (groundTruth.length === 0) {
    return { groupAccuracy: 1.0, f1GroupAccuracy: 1.0 };
  }

  const total = Math.min(groundTruth.length, parsed.length);
  const gtIds = new Array<number>(total);
  const clusterIds = new Array<number>(total);
  for (let i = 0; i < total; i++) {
    gtIds[i] = groundTruth[i]!.templateId;
    clusterIds[i] = parsed[i]!.clusterId;
  }

  const metrics = computeGroupingMetrics(gtIds, clusterIds, total);
  return {
    groupAccuracy: metrics.groupAccuracy,
    f1GroupAccuracy: metrics.f1GroupAccuracy,
  };
}

// ============================================================
// Parsing Template Accuracy (PTA)
// ============================================================

/**
 * Calculates Parsing Template Accuracy.
 *
 * Algorithm:
 * 1. For each ground-truth template, find the best-matching parser cluster of
 *    the same token count.
 * 2. Compare matched template tokens position-by-position.
 * 3. PTA = correctly matching token positions / total token positions.
 *
 * This measures whether the parser extracts the CORRECT template structure
 * (i.e., correctly identifies which tokens are constants and which are variables).
 */
export function calculateParsingTemplateAccuracy(
  groundTruth: GroundTruthEntry[],
  parsed: ParsedEntry[],
): { parsingTemplateAccuracy: number; f1TemplateAccuracy: number } {
  if (groundTruth.length === 0) {
    return { parsingTemplateAccuracy: 1.0, f1TemplateAccuracy: 1.0 };
  }

  const gtTemplateTokens = new Map<number, readonly string[]>();
  for (const entry of groundTruth) {
    if (!gtTemplateTokens.has(entry.templateId)) {
      gtTemplateTokens.set(entry.templateId, entry.templateTokens);
    }
  }

  const parsedTemplateTokens = new Map<number, readonly string[]>();
  for (const entry of parsed) {
    if (!parsedTemplateTokens.has(entry.clusterId)) {
      parsedTemplateTokens.set(entry.clusterId, entry.templateTokens);
    }
  }

  return computeTemplateMetrics(gtTemplateTokens, parsedTemplateTokens);
}

// ============================================================
// Full evaluation
// ============================================================

/**
 * Returns true if a token is a masked parameter placeholder.
 * Matches tokens like `<*>`, `<IP>`, `<NUM>`, `<BLOCK_ID>`, etc.
 *
 * Used by PTA comparison to treat all masked parameter tokens
 * as equivalent — the standard Loghub benchmark normalization.
 */
function isMaskedToken(token: string): boolean {
  return token.startsWith("<") && token.endsWith(">") && token.length > 2;
}

/**
 * Runs the complete evaluation on a dataset.
 */
export function evaluate(
  groundTruth: GroundTruthEntry[],
  parsed: ParsedEntry[],
): EvaluationResult {
  const ga = calculateGroupAccuracy(groundTruth, parsed);
  const pa = calculateParsingTemplateAccuracy(groundTruth, parsed);

  const groundTruthTemplateCount = new Set(groundTruth.map((e) => e.templateId))
    .size;
  const parserClusterCount = new Set(parsed.map((e) => e.clusterId)).size;

  return {
    groupAccuracy: ga.groupAccuracy,
    f1GroupAccuracy: ga.f1GroupAccuracy,
    parsingTemplateAccuracy: pa.parsingTemplateAccuracy,
    f1TemplateAccuracy: pa.f1TemplateAccuracy,
    totalMessages: groundTruth.length,
    groundTruthTemplateCount,
    parserClusterCount,
  };
}

// ============================================================
// Memory-efficient compact evaluation
// ============================================================

/**
 * Compact evaluation data — avoids building full GroundTruthEntry/ParsedEntry arrays.
 *
 * For 16M message datasets, the standard evaluate() requires ~2GB for
 * the full arrays. This compact version uses ~256MB by computing metrics
 * directly from pre-allocated integer arrays.
 */
export interface CompactEvalData {
  /** GT template ID per message index (typed array accepted for large datasets). */
  gtTemplateIds: ArrayLike<number>;
  /** Parser cluster ID per message index (typed array accepted). */
  clusterIds: ArrayLike<number>;
  /** Template tokens per unique GT template ID */
  gtTemplateTokens: Map<number, readonly string[]>;
  /** Template tokens per parser cluster ID */
  parsedTemplateTokens: Map<number, readonly string[]>;
  totalMessages: number;
}

/**
 * Computes evaluation metrics from compact arrays without allocating
 * full GroundTruthEntry[] or ParsedEntry[] in memory.
 *
 * Uses the same metric kernels as `evaluate()`, so the compact path reports
 * identical GA/FGA/PTA/FTA for identical input. Both values previously had
 * their own definitions (the compact FGA swapped precision and recall, and its
 * PTA compared per-message token pairs instead of per-template tokens), which
 * made the full-benchmark report incomparable with the 2k report.
 */
export function evaluateCompact(data: CompactEvalData): EvaluationResult {
  const {
    gtTemplateIds,
    clusterIds,
    gtTemplateTokens,
    parsedTemplateTokens,
    totalMessages,
  } = data;

  if (
    !totalMessages ||
    !gtTemplateIds ||
    !clusterIds ||
    !gtTemplateTokens ||
    !parsedTemplateTokens
  ) {
    return {
      groupAccuracy: 1.0,
      f1GroupAccuracy: 1.0,
      parsingTemplateAccuracy: 1.0,
      f1TemplateAccuracy: 1.0,
      totalMessages: totalMessages || 0,
      groundTruthTemplateCount: 0,
      parserClusterCount: 0,
    };
  }

  const grouping = computeGroupingMetrics(
    gtTemplateIds,
    clusterIds,
    totalMessages,
  );
  const templates = computeTemplateMetrics(
    gtTemplateTokens,
    parsedTemplateTokens,
  );

  return {
    groupAccuracy: grouping.groupAccuracy,
    f1GroupAccuracy: grouping.f1GroupAccuracy,
    parsingTemplateAccuracy: templates.parsingTemplateAccuracy,
    f1TemplateAccuracy: templates.f1TemplateAccuracy,
    totalMessages,
    groundTruthTemplateCount: grouping.groundTruthTemplateCount,
    parserClusterCount: grouping.parserClusterCount,
  };
}
