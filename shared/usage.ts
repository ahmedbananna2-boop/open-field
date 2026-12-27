export interface UsageSummary {
  actualUsd: number;
  estimatedUsd: number;
  actualCount: number;
  estimatedCount: number;
  unpricedCount: number;
  localCount: number;
  demoCount: number;
}

export interface UsageGeneration {
  status: string;
  costActualUsd: number | null;
  costEstimateUsd: number | null;
  compiled: {
    target: { adapter: string };
    estimate: { basis: string | null; usd: number | null };
  };
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function summarizeUsage(gens: Array<UsageGeneration>): UsageSummary {
  const summary: UsageSummary = {
    actualUsd: 0,
    estimatedUsd: 0,
    actualCount: 0,
    estimatedCount: 0,
    unpricedCount: 0,
    localCount: 0,
    demoCount: 0,
  };
  for (const gen of gens) {
    const adapter = gen.compiled?.target?.adapter;
    if (adapter === 'demo') {
      summary.demoCount += 1;
      continue;
    }
    if (gen.compiled?.estimate?.basis === 'local') {
      summary.localCount += 1;
      continue;
    }
    if (typeof gen.costActualUsd === 'number' && Number.isFinite(gen.costActualUsd)) {
      summary.actualUsd += gen.costActualUsd;
      summary.actualCount += 1;
      continue;
    }
    if (gen.status !== 'completed') {
      continue;
    }
    if (
      typeof gen.costEstimateUsd === 'number' &&
      Number.isFinite(gen.costEstimateUsd) &&
      gen.compiled?.estimate?.basis === 'estimate'
    ) {
      summary.estimatedUsd += gen.costEstimateUsd;
      summary.estimatedCount += 1;
      continue;
    }
    summary.unpricedCount += 1;
  }
  summary.actualUsd = round6(summary.actualUsd);
  summary.estimatedUsd = round6(summary.estimatedUsd);
  return summary;
}
