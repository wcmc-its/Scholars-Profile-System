/**
 * Grant matching's monthly spending limit. Every AI call goes through `Budget.call`, which
 * refuses to start one that could pass the limit and writes what each one cost to `ai_spend`.
 * Staging and production have separate databases, so each has its own limit.
 */
import { db } from "@/lib/db";
import { billedCostUsd, type BilledUsage } from "@/lib/llm/pricing";

const FEATURE = "grant-matching";
export const MONTHLY_LIMIT_USD = 150;

/** Its message is what the data sync page shows for the run. */
export class OverLimitError extends Error {
  constructor(spent: number, limit: number) {
    super(
      `Stopped at the monthly AI spending limit for grant matching: $${spent.toFixed(2)} of $${limit} used. What finished is saved, and the rest waits for next month or a higher limit.`,
    );
  }
}

/** `--limit-usd=300` raises (or lowers) the limit for one run. */
export function parseLimit(args: readonly string[]): number {
  const raw = args.find((a) => a.startsWith("--limit-usd="))?.slice("--limit-usd=".length);
  if (raw === undefined) return MONTHLY_LIMIT_USD;
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error(`--limit-usd needs a number, got "${raw}"`);
  return Number(raw);
}

export class Budget {
  private held = 0;
  private running = new Set<Promise<unknown>>();
  constructor(
    private spent: number,
    private readonly limit: number,
    private readonly record: (row: {
      feature: string;
      step: string;
      model: string;
      inputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      outputTokens: number;
      usd: number;
    }) => Promise<unknown>,
  ) {}

  get spentUsd(): number {
    return this.spent;
  }

  /**
   * Run one AI call. `maxUsd` is the most it could cost; it is held back while the call runs, so
   * calls side by side can't pass the limit together. Near the limit a call waits for running
   * ones to report what they really cost before it is refused. A call that throws after reaching Bedrock
   * may still be billed and reports no usage, so its full `maxUsd` counts for the rest of the run.
   */
  async call<T extends { usage: BilledUsage }>(
    step: string,
    model: string,
    maxUsd: number,
    run: () => Promise<T>,
  ): Promise<T> {
    while (this.spent + this.held + maxUsd > this.limit) {
      if (this.running.size === 0 || this.spent + maxUsd > this.limit)
        throw new OverLimitError(this.spent, this.limit);
      await Promise.race(this.running);
    }
    this.held += maxUsd;
    let usd = maxUsd;
    let result: T;
    let done = () => {};
    const slot = new Promise<void>((resolve) => (done = resolve));
    this.running.add(slot);
    try {
      result = await run();
      usd = billedCostUsd(model, result.usage);
    } finally {
      this.held -= maxUsd;
      this.spent += usd;
      this.running.delete(slot);
      done();
    }
    const { usage } = result;
    await this.record({
      feature: FEATURE,
      step,
      model,
      inputTokens: usage.inputTokens ?? 0,
      cacheReadTokens: usage.inputTokenDetails?.cacheReadTokens ?? 0,
      cacheWriteTokens: usage.inputTokenDetails?.cacheWriteTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      usd,
    });
    return result;
  }
}

/** A budget that starts from what this calendar month (UTC) has already cost. */
export async function openBudget(limitUsd: number = MONTHLY_LIMIT_USD): Promise<Budget> {
  const now = new Date();
  // The writer, not the replica: a run right after another must see all of its spending.
  const { _sum } = await db.write.aiSpend.aggregate({
    where: {
      feature: FEATURE,
      createdAt: { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)) },
    },
    _sum: { usd: true },
  });
  const spent = Number(_sum.usd ?? 0);
  console.log(`Grant matching has used $${spent.toFixed(2)} of $${limitUsd} this month.`);
  return new Budget(spent, limitUsd, (data) => db.write.aiSpend.create({ data }));
}
