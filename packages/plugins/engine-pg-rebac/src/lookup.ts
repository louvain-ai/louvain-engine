/**
 * The first read of a reader pg_rebac was never asked about: rebacd's `POST /lookup` asks SpiceDB and writes the
 * answer down, an empty one included. Anything but a written answer is unavailable, never a guess.
 */
import { PermissionsUnavailable } from "./refusals.js";

/** Asks rebacd at `url` to project one reader in one `tenant`; resolves once the answer is written down. */
export type Lookup = (tenant: string, principal: string) => Promise<void>;

/**
 * `token` is the bearer token rebacd requires when its `lookup_token_env` names one (pg_rebac 0.3.0); without it such
 * a daemon answers 401, which is unavailable like any other refusal.
 */
export const lookupAt =
  (url: string, timeoutMs: number, token?: string): Lookup =>
  async (tenant, principal) => {
    const answer = await fetch(new URL("/lookup", url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ tenant, principal }),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((err: unknown) => {
      throw new PermissionsUnavailable("rebacd could not be reached to look the reader up", {
        cause: err,
      });
    });
    await answer.body?.cancel();
    if (!answer.ok)
      throw new PermissionsUnavailable(`rebacd could not look the reader up (${answer.status})`);
  };
