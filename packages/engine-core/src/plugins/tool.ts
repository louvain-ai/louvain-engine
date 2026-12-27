import type { z } from "zod";
import type { Viewer } from "../caller.js";
import type { Writing } from "./writing.js";

/** What a tool returns: one JSON object, carried to the caller as text and as structured content. */
type ToolOutput = { readonly [field: string]: unknown };

/** Valid tool name: lower-case letters, digits and underscores, starting with a letter, at most 64 characters. */
export const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;

/** What a tool's `run` receives: the authenticated viewer, the abort signal, and `writing` for a write-scoped tool. */
export type ToolCallContext = {
  readonly viewer: Viewer;
  readonly writing?: Writing;
  readonly signal: AbortSignal;
};

/** A tool an agent calls, run by the engine as the reader the server admitted, in that reader's org. */
export type Tool = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly args: z.ZodObject;
  /** What a call costs a host that meters (`Host.meter`): one call, or a model's tokens. Absent: free. */
  readonly metered?: "call" | "tokens";
  /** `read` (the default) or `write`, declared: a write tool is listed and run only for a caller resolved as a writer. */
  readonly scope?: "read" | "write";
  run(args: unknown, call: ToolCallContext): Promise<ToolOutput>;
};
