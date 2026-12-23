import { INK_OVERLAP_MIN } from './constants';

export interface ImageParetoOption<TMeta = unknown> {
  id: string;
  bytes: number;
  score: number;
  inkOverlap?: number;
  isOriginal?: boolean;
  isLossless?: boolean;
  meta?: TMeta;
}

export interface ImageBudgetGroup<TMeta = unknown> {
  key: string;
  isTextLike: boolean;
  options: ImageParetoOption<TMeta>[];
}

export interface AllocateBudgetOptions {
  /** Minimum inkOverlap allowed for text-like images when globally feasible. */
  inkOverlapMin?: number;
  /** Whether to enforce the inkOverlap floor for text-like images. Defaults to true. */
  enforceInkFloor?: boolean;
}

export interface AllocationSelection<TMeta = unknown> {
  groupKey: string;
  option: ImageParetoOption<TMeta>;
  optionIndex: number;
}

export interface AllocationResult<TMeta = unknown> {
  selections: AllocationSelection<TMeta>[];
  totalBytes: number;
  targetBudgetBytes: number;
  residualBytes: number;
  worstScore: number;
  thresholdScore: number;
  fitsBudget: boolean;
  inkFloorAppliedCount: number;
  inkFloorFallbackCount: number;
}

/**
 * Reserves PDF structural overhead (`max(2048, ceil(1% of target))`) on top of
 * fixed non-image bytes so the image budget stays safely below `targetMaxBytes`.
 */
export function computeAvailableImageBudget(
  targetMaxBytes: number,
  fixedNonImageBytes: number,
): number {
  const safeTarget = Number.isFinite(targetMaxBytes) ? Math.max(0, Math.floor(targetMaxBytes)) : 0;
  const safeFixed = Number.isFinite(fixedNonImageBytes)
    ? Math.max(0, Math.floor(fixedNonImageBytes))
    : 0;
  const reserve = Math.max(2048, Math.ceil(safeTarget * 0.01));
  return Math.max(0, safeTarget - safeFixed - reserve);
}

function isOriginalOption<TMeta>(opt: ImageParetoOption<TMeta>): boolean {
  return opt.isOriginal === true || opt.id === 'keep-original';
}

function isValidOption<TMeta>(opt: ImageParetoOption<TMeta>): boolean {
  return (
    Number.isFinite(opt.bytes) &&
    opt.bytes >= 0 &&
    Number.isFinite(opt.score)
  );
}

/**
 * Produces a Pareto frontier sorted strictly by `(bytes asc, score asc)`.
 * Retains `keep-original` (`isOriginal` or `id === 'keep-original'`) unless
 * dominated by a smaller-or-equal lossless encode (`isLossless === true`) with
 * `score >= original.score`.
 */
export function prunePareto<TMeta>(
  options: readonly ImageParetoOption<TMeta>[],
): ImageParetoOption<TMeta>[] {
  const valid = options.filter(isValidOption);
  if (valid.length === 0) return [];

  // Identify canonical original option (lowest bytes, then highest score).
  let original: ImageParetoOption<TMeta> | null = null;
  for (const opt of valid) {
    if (!isOriginalOption(opt)) continue;
    if (
      !original ||
      opt.bytes < original.bytes ||
      (opt.bytes === original.bytes && opt.score > original.score)
    ) {
      original = opt;
    }
  }

  const originalDominatedByLossless =
    original !== null &&
    valid.some(
      (opt) =>
        opt !== original &&
        opt.isLossless === true &&
        opt.bytes <= original.bytes &&
        opt.score >= original.score,
    );

  // Sort by bytes asc; ties broken by score desc, then original desc, then lossless desc.
  const sorted = [...valid].sort((a, b) => {
    if (a.bytes !== b.bytes) return a.bytes - b.bytes;
    if (a.score !== b.score) return b.score - a.score;
    const aOrig = a === original ? 1 : 0;
    const bOrig = b === original ? 1 : 0;
    if (aOrig !== bOrig) return bOrig - aOrig;
    const aLoss = a.isLossless ? 1 : 0;
    const bLoss = b.isLossless ? 1 : 0;
    return bLoss - aLoss;
  });

  const frontier: ImageParetoOption<TMeta>[] = [];
  let maxScore = -Infinity;
  let originalKept = false;

  for (const opt of sorted) {
    if (opt === original && originalDominatedByLossless) {
      continue;
    }

    const last = frontier[frontier.length - 1];
    if (last && last.bytes === opt.bytes) {
      // If original shares the exact same byte count and wasn't beaten by lossless,
      // prefer keeping original over an equal-size lossy encode.
      if (
        opt === original &&
        !originalDominatedByLossless &&
        !last.isLossless
      ) {
        frontier[frontier.length - 1] = opt;
        maxScore = Math.max(maxScore, opt.score);
        originalKept = true;
      }
      continue;
    }

    if (opt.score > maxScore) {
      frontier.push(opt);
      maxScore = opt.score;
      if (opt === original) originalKept = true;
    } else if (opt === original && !originalDominatedByLossless) {
      // Only a lossless encode may drop keep-original; retain it if not lossless-dominated.
      frontier.push(opt);
      originalKept = true;
    }
  }

  if (original && !originalDominatedByLossless && !originalKept) {
    frontier.push(original);
    frontier.sort((a, b) => a.bytes - b.bytes || a.score - b.score);
  }

  return frontier;
}

function minCostForThreshold<TMeta>(
  lists: readonly (readonly ImageParetoOption<TMeta>[])[],
  threshold: number,
): number | null {
  let total = 0;
  for (const list of lists) {
    let foundBytes: number | null = null;
    for (let i = 0; i < list.length; i++) {
      const opt = list[i]!;
      if (opt.score >= threshold) {
        foundBytes = opt.bytes;
        break;
      }
    }
    if (foundBytes === null) return null;
    total += foundBytes;
  }
  return total;
}

function pickIndexForThreshold<TMeta>(
  list: readonly ImageParetoOption<TMeta>[],
  threshold: number,
): number {
  for (let i = 0; i < list.length; i++) {
    if (list[i]!.score >= threshold) {
      return i;
    }
  }
  return list.length - 1;
}

/**
 * Exact two-phase image budget allocator:
 * 1. Phase 1 (optimal max-min): binary-search the largest score threshold `T*`
 *    whose monotonic `minCost(T) = sum_i first(o.score >= T).bytes <= targetBudgetBytes`.
 * 2. Phase 2 (marginal upgrade): greedily spend residual bytes on upgrades
 *    `(i: k -> m, m > k, dBytes <= residual)` maximizing `dScore / max(1, dBytes)`.
 *
 * When `enforceInkFloor` is enabled (default), text-like groups filter to
 * `inkOverlap >= inkOverlapMin` (`0.85`) whenever that floor is globally feasible.
 */
export function allocateImageBudget<TMeta>(
  groups: readonly ImageBudgetGroup<TMeta>[],
  targetBudgetBytes: number,
  opts: AllocateBudgetOptions = {},
): AllocationResult<TMeta> {
  const budget = Number.isFinite(targetBudgetBytes)
    ? Math.max(0, Math.floor(targetBudgetBytes))
    : 0;

  if (groups.length === 0) {
    return {
      selections: [],
      totalBytes: 0,
      targetBudgetBytes: budget,
      residualBytes: budget,
      worstScore: 100,
      thresholdScore: 100,
      fitsBudget: true,
      inkFloorAppliedCount: 0,
      inkFloorFallbackCount: 0,
    };
  }

  const inkOverlapMin = opts.inkOverlapMin ?? INK_OVERLAP_MIN;
  const enforceInkFloor = opts.enforceInkFloor ?? true;

  const allPruned: ImageParetoOption<TMeta>[][] = [];
  const inkSafePruned: ImageParetoOption<TMeta>[][] = [];
  let minCostWithInkFloor = 0;
  let inkFloorHasFilteredGroup = false;

  for (const group of groups) {
    const prunedAll = prunePareto(group.options);
    if (prunedAll.length === 0) {
      throw new Error(`Image budget group "${group.key}" has no valid Pareto options.`);
    }
    allPruned.push(prunedAll);

    if (enforceInkFloor && group.isTextLike) {
      const inkSafe = group.options.filter(
        (opt) =>
          isOriginalOption(opt) ||
          opt.inkOverlap === undefined ||
          opt.inkOverlap >= inkOverlapMin,
      );
      const prunedSafe = prunePareto(inkSafe);
      if (prunedSafe.length > 0) {
        if (prunedSafe.length < prunedAll.length) {
          inkFloorHasFilteredGroup = true;
        }
        inkSafePruned.push(prunedSafe);
        minCostWithInkFloor += prunedSafe[0]!.bytes;
      } else {
        inkSafePruned.push(prunedAll);
        minCostWithInkFloor += prunedAll[0]!.bytes;
      }
    } else {
      inkSafePruned.push(prunedAll);
      minCostWithInkFloor += prunedAll[0]!.bytes;
    }
  }

  let inkFloorAppliedCount = 0;
  let inkFloorFallbackCount = 0;
  let activeLists: ImageParetoOption<TMeta>[][];

  if (enforceInkFloor && minCostWithInkFloor <= budget) {
    activeLists = inkSafePruned;
    for (let i = 0; i < groups.length; i++) {
      if (groups[i]!.isTextLike) inkFloorAppliedCount++;
    }
  } else {
    activeLists = allPruned;
    if (enforceInkFloor && inkFloorHasFilteredGroup) {
      for (let i = 0; i < groups.length; i++) {
        if (groups[i]!.isTextLike) inkFloorFallbackCount++;
      }
    }
  }

  // Collect all distinct candidate thresholds up to the global achievable ceiling.
  let maxAchievable = Infinity;
  const thresholdSet = new Set<number>();
  for (const list of activeLists) {
    let groupMax = -Infinity;
    for (const opt of list) {
      if (opt.score > groupMax) groupMax = opt.score;
      thresholdSet.add(opt.score);
    }
    if (groupMax < maxAchievable) maxAchievable = groupMax;
  }

  const thresholds = Array.from(thresholdSet)
    .filter((t) => t <= maxAchievable)
    .sort((a, b) => a - b);

  const selectedIdx = new Array<number>(groups.length).fill(0);
  const lowestThreshold = thresholds[0] ?? 0;
  const minPossibleCost = minCostForThreshold(activeLists, lowestThreshold);

  let fitsBudget = false;
  let thresholdScore = lowestThreshold;

  if (minPossibleCost === null || minPossibleCost > budget) {
    // Budget cannot even cover the cheapest option for every image.
    fitsBudget = false;
    thresholdScore = lowestThreshold;
    for (let i = 0; i < groups.length; i++) {
      selectedIdx[i] = 0;
    }
  } else {
    fitsBudget = true;
    let lo = 0;
    let hi = thresholds.length - 1;
    let bestMid = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = thresholds[mid]!;
      const cost = minCostForThreshold(activeLists, t);
      if (cost !== null && cost <= budget) {
        bestMid = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    thresholdScore = thresholds[bestMid]!;
    for (let i = 0; i < groups.length; i++) {
      selectedIdx[i] = pickIndexForThreshold(activeLists[i]!, thresholdScore);
    }
  }

  let totalBytes = 0;
  for (let i = 0; i < groups.length; i++) {
    totalBytes += activeLists[i]![selectedIdx[i]!]!.bytes;
  }

  // Phase 2: greedy marginal gain-per-byte upgrades within residual budget.
  let residualBytes = budget - totalBytes;
  while (residualBytes > 0) {
    let bestGroup = -1;
    let bestNextIdx = -1;
    let bestDeltaBytes = 0;
    let bestDeltaScore = 0;
    let bestRatio = -Infinity;

    for (let i = 0; i < groups.length; i++) {
      const list = activeLists[i]!;
      const curIdx = selectedIdx[i]!;
      const cur = list[curIdx]!;

      for (let m = curIdx + 1; m < list.length; m++) {
        const cand = list[m]!;
        const dBytes = cand.bytes - cur.bytes;
        if (dBytes > residualBytes) break; // list sorted bytes asc
        const dScore = cand.score - cur.score;
        if (dScore <= 0) continue;
        const ratio = dScore / Math.max(1, dBytes);
        if (
          ratio > bestRatio ||
          (ratio === bestRatio && dScore > bestDeltaScore) ||
          (ratio === bestRatio && dScore === bestDeltaScore && dBytes < bestDeltaBytes)
        ) {
          bestRatio = ratio;
          bestGroup = i;
          bestNextIdx = m;
          bestDeltaBytes = dBytes;
          bestDeltaScore = dScore;
        }
      }
    }

    if (bestGroup === -1) break;
    selectedIdx[bestGroup] = bestNextIdx;
    totalBytes += bestDeltaBytes;
    residualBytes = budget - totalBytes;
  }

  let worstScore = Infinity;
  const selections: AllocationSelection<TMeta>[] = [];
  for (let i = 0; i < groups.length; i++) {
    const idx = selectedIdx[i]!;
    const opt = activeLists[i]![idx]!;
    if (opt.score < worstScore) worstScore = opt.score;
    selections.push({
      groupKey: groups[i]!.key,
      option: opt,
      optionIndex: idx,
    });
  }

  return {
    selections,
    totalBytes,
    targetBudgetBytes: budget,
    residualBytes: budget - totalBytes,
    worstScore: Number.isFinite(worstScore) ? worstScore : 100,
    thresholdScore,
    fitsBudget,
    inkFloorAppliedCount,
    inkFloorFallbackCount,
  };
}
