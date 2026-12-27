/**
 * What a write route or a write-scoped tool is handed: who writes, the org (absent: the default org), and which
 * collections they may write. The mirror of `Reading`: never a token, a cookie, or a database pool.
 */
export type Writing = {
  readonly writer: string;
  readonly orgId?: string;
  readonly collections: readonly string[] | "any";
};
