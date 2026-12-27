import { z } from "zod";

/**
 * What one answer may spend: the person's money, so fixed limits, two of them settings within hard bounds. A value
 * outside them stops the start rather than being quietly clamped.
 */
const settings = z.object({
  LOUVAIN_APP_ASK_ROUNDS: z.coerce.number().int().min(1).max(10).default(6),
  LOUVAIN_APP_ASK_TOKENS: z.coerce.number().int().min(20_000).max(400_000).default(100_000),
});

export type AskLimits = { readonly rounds: number; readonly tokens: number };

export function limitsFrom(env: NodeJS.ProcessEnv): AskLimits {
  const parsed = settings.safeParse(env);
  if (!parsed.success) throw new Error(`the Ask limits: ${parsed.error.message}`);
  return {
    rounds: parsed.data.LOUVAIN_APP_ASK_ROUNDS,
    tokens: parsed.data.LOUVAIN_APP_ASK_TOKENS,
  };
}
