import { describe, expect, it } from 'vitest';
import {
  allocateImageBudget,
  computeAvailableImageBudget,
  prunePareto,
  type ImageBudgetGroup,
  type ImageParetoOption,
} from '../allocator';

function bruteForceMaxMin(
  groups: ImageBudgetGroup[],
  budget: number,
): { bestWorst: number; bestTotalAtWorst: number } {
  const pruned = groups.map((g) => prunePareto(g.options));
  let bestWorst = -Infinity;
  let bestTotalAtWorst = Infinity;

  function dfs(idx: number, cost: number, worst: number): void {
    if (cost > budget) return;
    if (idx === pruned.length) {
      if (worst > bestWorst || (worst === bestWorst && cost < bestTotalAtWorst)) {
        bestWorst = worst;
        bestTotalAtWorst = cost;
      }
      return;
    }
    for (const opt of pruned[idx]!) {
      dfs(idx + 1, cost + opt.bytes, Math.min(worst, opt.score));
    }
  }

  dfs(0, 0, Infinity);
  return { bestWorst, bestTotalAtWorst };
}

describe('allocator', () => {
  it('computes available image budget with structural reserve and clamps at 0', () => {
    // target = 100_000 -> reserve = max(2048, ceil(1000)) = 2048
    expect(computeAvailableImageBudget(100_000, 20_000)).toBe(77_952);
    // target = 1_000_000 -> reserve = max(2048, ceil(10_000)) = 10_000
    expect(computeAvailableImageBudget(1_000_000, 200_000)).toBe(790_000);
    // Fixed bytes exceed target -> 0
    expect(computeAvailableImageBudget(50_000, 60_000)).toBe(0);
    expect(computeAvailableImageBudget(-100, 0)).toBe(0);
  });

  it('prunes dominated Pareto options strictly sorted (bytes asc, score asc)', () => {
    const options: ImageParetoOption[] = [
      { id: 'c', bytes: 300, score: 80 },
      { id: 'dominated-higher-bytes', bytes: 350, score: 75 },
      { id: 'dominated-equal-bytes', bytes: 300, score: 70 },
      { id: 'a', bytes: 100, score: 40 },
      { id: 'b', bytes: 200, score: 65 },
      { id: 'keep-original', bytes: 500, score: 100, isOriginal: true, isLossless: true },
    ];
    const pruned = prunePareto(options);
    expect(pruned.map((o) => o.id)).toEqual(['a', 'b', 'c', 'keep-original']);
    for (let i = 1; i < pruned.length; i++) {
      expect(pruned[i]!.bytes).toBeGreaterThan(pruned[i - 1]!.bytes);
      expect(pruned[i]!.score).toBeGreaterThan(pruned[i - 1]!.score);
    }
  });

  it('retains keep-original unless dominated by a smaller-or-equal lossless encode', () => {
    // Lossy encode with high score (even 100) must NOT evict keep-original.
    const withLossy: ImageParetoOption[] = [
      { id: 'lossy-100', bytes: 100, score: 100, isLossless: false },
      { id: 'keep-original', bytes: 200, score: 100, isOriginal: true, isLossless: true },
    ];
    const kept = prunePareto(withLossy);
    expect(kept.some((o) => o.id === 'keep-original')).toBe(true);

    // Smaller lossless encode with score >= 100 DOES dominate keep-original.
    const withLossless: ImageParetoOption[] = [
      { id: 'flate-lossless', bytes: 120, score: 100, isLossless: true },
      { id: 'keep-original', bytes: 200, score: 100, isOriginal: true, isLossless: true },
      { id: 'lossy', bytes: 80, score: 75 },
    ];
    const dropped = prunePareto(withLossless);
    expect(dropped.map((o) => o.id)).toEqual(['lossy', 'flate-lossless']);
  });

  it('matches exact brute-force max-min optimality across multi-image instances', () => {
    const groups: ImageBudgetGroup[] = [
      {
        key: 'img-1',
        isTextLike: false,
        options: [
          { id: '1a', bytes: 10, score: 30 },
          { id: '1b', bytes: 25, score: 62 },
          { id: '1c', bytes: 50, score: 85 },
          { id: 'keep-original', bytes: 90, score: 100, isOriginal: true },
        ],
      },
      {
        key: 'img-2',
        isTextLike: false,
        options: [
          { id: '2a', bytes: 15, score: 45 },
          { id: '2b', bytes: 30, score: 70 },
          { id: '2c', bytes: 55, score: 88 },
          { id: 'keep-original', bytes: 95, score: 100, isOriginal: true },
        ],
      },
      {
        key: 'img-3',
        isTextLike: false,
        options: [
          { id: '3a', bytes: 12, score: 20 },
          { id: '3b', bytes: 22, score: 58 },
          { id: '3c', bytes: 42, score: 79 },
          { id: 'keep-original', bytes: 80, score: 100, isOriginal: true },
        ],
      },
    ];

    for (const budget of [40, 60, 77, 100, 120, 160, 300]) {
      const bf = bruteForceMaxMin(groups, budget);
      const res = allocateImageBudget(groups, budget);
      expect(res.fitsBudget).toBe(true);
      expect(res.totalBytes).toBeLessThanOrEqual(budget);
      expect(res.worstScore).toBe(bf.bestWorst);
    }
  });

  it('spends residual bytes greedily on highest marginal gain per byte (including jumps)', () => {
    const groups: ImageBudgetGroup[] = [
      {
        key: 'a',
        isTextLike: false,
        options: [
          { id: 'a0', bytes: 10, score: 50 },
          { id: 'a1', bytes: 40, score: 60 }, // +10 / +30 = 0.33
          { id: 'a2', bytes: 60, score: 90 }, // jump a0->a2: +40 / +50 = 0.8
        ],
      },
      {
        key: 'b',
        isTextLike: false,
        options: [
          { id: 'b0', bytes: 10, score: 50 },
          { id: 'b1', bytes: 60, score: 70 }, // +20 / +50 = 0.4
        ],
      },
    ];
    // Phase 1 hits T*=50 at cost 20; residual = 50 -> jump a0 -> a2 (score 90, cost 60).
    const res = allocateImageBudget(groups, 70);
    expect(res.selections[0]!.option.id).toBe('a2');
    expect(res.selections[1]!.option.id).toBe('b0');
    expect(res.totalBytes).toBe(70);
    expect(res.residualBytes).toBe(0);
  });

  it('picks cheapest option per group when budget is below minimum cost', () => {
    const groups: ImageBudgetGroup[] = [
      {
        key: 'a',
        isTextLike: false,
        options: [
          { id: 'a0', bytes: 50, score: 40 },
          { id: 'a1', bytes: 100, score: 80 },
        ],
      },
      {
        key: 'b',
        isTextLike: false,
        options: [
          { id: 'b0', bytes: 60, score: 45 },
          { id: 'b1', bytes: 120, score: 85 },
        ],
      },
    ];
    const res = allocateImageBudget(groups, 30);
    expect(res.fitsBudget).toBe(false);
    expect(res.selections.map((s) => s.option.id)).toEqual(['a0', 'b0']);
    expect(res.totalBytes).toBe(110);
  });

  it('enforces inkOverlap >= 0.85 for text-like images when feasible and falls back otherwise', () => {
    const groups: ImageBudgetGroup[] = [
      {
        key: 'text-doc',
        isTextLike: true,
        options: [
          { id: 'blurry', bytes: 20, score: 55, inkOverlap: 0.72 },
          { id: 'crisp', bytes: 60, score: 65, inkOverlap: 0.91 },
          { id: 'keep-original', bytes: 120, score: 100, inkOverlap: 1, isOriginal: true },
        ],
      },
      {
        key: 'photo',
        isTextLike: false,
        options: [
          { id: 'p0', bytes: 30, score: 50 },
          { id: 'p1', bytes: 80, score: 80 },
        ],
      },
    ];

    const feasible = allocateImageBudget(groups, 100);
    expect(feasible.inkFloorAppliedCount).toBe(1);
    expect(feasible.inkFloorFallbackCount).toBe(0);
    expect(feasible.selections[0]!.option.id).toBe('crisp');

    // Budget 60 cannot afford crisp (60) + p0 (30) = 90 -> falls back cleanly.
    const tight = allocateImageBudget(groups, 60);
    expect(tight.inkFloorAppliedCount).toBe(0);
    expect(tight.inkFloorFallbackCount).toBe(1);
    expect(tight.selections[0]!.option.id).toBe('blurry');
    expect(tight.totalBytes).toBe(50);
  });

  it('handles empty group lists cleanly', () => {
    const res = allocateImageBudget([], 1000);
    expect(res.selections).toEqual([]);
    expect(res.totalBytes).toBe(0);
    expect(res.fitsBudget).toBe(true);
  });
});
