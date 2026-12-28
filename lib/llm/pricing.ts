/**
 * Bedrock display-only cost estimation (#2123, moved out of
 * `lib/edit/overview-prompt-versions.ts` where it was stranded next to the
 * prompt-version registry despite pricing every Bedrock caller, not just
 * overview drafts). Never used for routing. `billedCostUsd` is the exception to
 * display-only: grant matching counts its monthly limit with it.
 */

/** Per-MILLION-token Bedrock list prices (USD), keyed by model-id fragment. FIRST match
 *  wins, so a version-specific row must sit above its family's catch-all: the 5.5
 *  generation is priced differently from the 4.x ids a rollback env var can still run. */
const MODEL_PRICE_PER_MTOK: { test: RegExp; input: number; output: number }[] = [
  { test: /claude-opus-5-5/i, input: 4, output: 20 },
  { test: /claude-sonnet-5-5/i, input: 2, output: 10 },
  { test: /claude-haiku-5-5/i, input: 0.1, output: 0.5 },
  { test: /claude-opus/i, input: 5, output: 25 },
  { test: /claude-sonnet/i, input: 3, output: 15 },
  { test: /claude-haiku/i, input: 1, output: 5 },
  { test: /claude-fable/i, input: 10, output: 50 },
];

/** Token counts as the AI SDK reports them: `inputTokens` is the total, cached parts included. */
export type BilledUsage = {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
};

/**
 * What one finished call cost, for spending limits. Cached input is priced apart: a write costs
 * 1.25x the input price and a read 0.05x on the 5.5 models (0.1x before them). A `us.` id adds
 * 10%. Throws on a model with no price, because a limit that counts it as free is no limit.
 */
export function billedCostUsd(modelId: string, usage: BilledUsage): number {
  const p = MODEL_PRICE_PER_MTOK.find((x) => x.test.test(modelId));
  if (!p) throw new Error(`no price for ${modelId}`);
  const read = usage.inputTokenDetails?.cacheReadTokens ?? 0;
  const write = usage.inputTokenDetails?.cacheWriteTokens ?? 0;
  const plain = Math.max(0, (usage.inputTokens ?? 0) - read - write);
  const readRate = /-5-5/.test(modelId) ? 0.05 : 0.1;
  const usd =
    (plain * p.input + write * p.input * 1.25 + read * p.input * readRate + (usage.outputTokens ?? 0) * p.output) /
    1_000_000;
  return modelId.startsWith("us.") ? usd * 1.1 : usd;
}

/** Typical overview-draft token shape: profile facts in, short prose out. */
const OVERVIEW_DRAFT_INPUT_TOKENS = 5000;
const OVERVIEW_DRAFT_OUTPUT_TOKENS = 300;

/**
 * Generic best-effort USD estimate for one Bedrock call on `modelId` given an
 * input/output token shape; null when the model family is unrecognized. The
 * price lookup + arithmetic both `estimateDraftCostUsd` and
 * {@link estimateBiosketchCostUsd} share.
 */
export function estimateCostUsd(
  modelId: string,
  opts: { inputTokens: number; outputTokens: number },
): number | null {
  const p = MODEL_PRICE_PER_MTOK.find((x) => x.test.test(modelId));
  if (!p) return null;
  return (
    (opts.inputTokens / 1_000_000) * p.input +
    (opts.outputTokens / 1_000_000) * p.output
  );
}

/** Best-effort USD estimate for ONE draft on `modelId`; null when the model is
 *  unrecognized. A grounding (faithfulness) pass, when enabled, multiplies this
 *  by roughly 3 (two extra Bedrock calls). */
export function estimateDraftCostUsd(modelId: string): number | null {
  return estimateCostUsd(modelId, {
    inputTokens: OVERVIEW_DRAFT_INPUT_TOKENS,
    outputTokens: OVERVIEW_DRAFT_OUTPUT_TOKENS,
  });
}

/** Typical NIH-biosketch output-token shapes (#917 v5). Input reuses the
 *  overview-draft FACTS payload size ({@link OVERVIEW_DRAFT_INPUT_TOKENS}). */
export const BIOSKETCH_CONTRIBUTIONS_OUTPUT_TOKENS = 1650; // 5×~330 words
export const BIOSKETCH_STATEMENT_OUTPUT_TOKENS = 770; // ~580 words

/** Best-effort USD estimate for ONE NIH-biosketch generation on `modelId` for
 *  the given `mode`; null when the model is unrecognized. As with
 *  {@link estimateDraftCostUsd}, a faithfulness pass (when enabled) multiplies
 *  this by roughly 3 (two extra Bedrock calls). */
export function estimateBiosketchCostUsd(
  modelId: string,
  mode: "contributions" | "personal_statement",
): number | null {
  return estimateCostUsd(modelId, {
    inputTokens: OVERVIEW_DRAFT_INPUT_TOKENS,
    outputTokens:
      mode === "contributions"
        ? BIOSKETCH_CONTRIBUTIONS_OUTPUT_TOKENS
        : BIOSKETCH_STATEMENT_OUTPUT_TOKENS,
  });
}
