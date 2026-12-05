import { createHash } from "node:crypto";
import { definePlugin, type ItemStepped, type ItemText, type Step } from "@louvain/engine-core";
import { z } from "zod";

/**
 * The redactor: an item step that replaces what matches its patterns before an item's words are kept, so nothing it
 * matches is stored, indexed, embedded or shown. Built in: email addresses, phone numbers and card numbers (only a run
 * of 13 to 19 digits that passes the Luhn check, so an order number is left alone); a deployment adds its own as named
 * regular expressions. Each match becomes `replacement`, where `{name}` is the pattern's name, and is counted by name.
 *
 *   redact()                                             the three built-ins, each as "[redacted:<name>]"
 *   redact({ builtIns: ["email"], patterns: [{ name: "staff-id", pattern: "\\bSTF-\\d{6}\\b" }] })
 */
// In the order they run: a card number before a phone number, since its digits would read as one.
const BUILT_IN = {
  card: /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g,
  // A local part, then dotted labels of letters, digits and dashes, ending in letters. Written with word classes
  // (`[^\W_]` is a letter or a digit, `[^\W\d_]` a letter), so an address is found in whatever case it was typed.
  email: /[\w.%+-]+@(?:[^\W_]|-)+(?:\.(?:[^\W_]|-)+)*\.[^\W\d_]{2,}/g,
  // A leading + or digit, then digits with spaces, dots, dashes or brackets between, ten to fifteen digits in all, and
  // never part of a longer run of digit groups (a reference number).
  phone: /(?<![\w+]|\d[\s.-])\+?\d(?:[\s.()-]*\d){9,14}(?![\s.-]?\d)(?!\w)/g,
} as const;

type BuiltIn = keyof typeof BUILT_IN;

/** Whether a run of digits is a card number's shape: the Luhn check, so a long reference number is left alone. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

const accepts: Record<BuiltIn, (match: string) => boolean> = {
  email: () => true,
  phone: () => true,
  card: (match) => luhn(match.replace(/\D/g, "")),
};

const compiles = (pattern: string): boolean => {
  try {
    new RegExp(pattern, "g");
    return true;
  } catch {
    return false;
  }
};

const Config = z
  .object({
    builtIns: z.array(z.enum(["email", "phone", "card"])).default(["email", "phone", "card"]),
    patterns: z
      .array(
        z
          .object({
            name: z
              .string()
              // case-ok: the shape of a name the configuration itself spells (a slug), never a reading of anyone's text
              .regex(/^[a-z][a-z0-9-]*$/, "a pattern's name is lower-case words joined by dashes"),
            pattern: z.string().min(1).refine(compiles, "the pattern is not a regular expression"),
          })
          .strict(),
      )
      .default([]),
    replacement: z.string().default("[redacted:{name}]"),
  })
  .strict()
  .refine(
    (c) =>
      new Set([...c.builtIns, ...c.patterns.map((p) => p.name)]).size ===
      c.builtIns.length + c.patterns.length,
    {
      message: "a pattern's name is used twice",
    },
  );

type RedactConfig = z.output<typeof Config>;

type Rule = { name: string; re: RegExp; keep: (match: string) => boolean };

const rulesOf = ({ builtIns, patterns }: RedactConfig): Rule[] => [
  ...(Object.keys(BUILT_IN) as BuiltIn[])
    .filter((name) => builtIns.includes(name))
    .map((name) => ({ name, re: BUILT_IN[name], keep: accepts[name] })),
  ...patterns.map(({ name, pattern }) => ({
    name,
    re: new RegExp(pattern, "g"),
    keep: () => true,
  })),
];

function redacted(text: string, config: RedactConfig): ItemStepped {
  const counts: Record<string, number> = {};
  let words = text;
  for (const { name, re, keep } of rulesOf(config))
    words = words.replace(re, (match) => {
      if (!keep(match)) return match;
      counts[name] = (counts[name] ?? 0) + 1;
      return config.replacement.replaceAll("{name}", name);
    });
  return { text: words, counts };
}

/** The built-ins' own text: a change to one is a new fingerprint, so every item is read again under it. */
const FINGERPRINT = createHash("sha256")
  .update(JSON.stringify([Object.values(BUILT_IN).map(String), luhn.toString()]))
  .digest("hex")
  .slice(0, 16);

export const redactStep: Step<ItemText, ItemStepped, RedactConfig> = {
  id: "redact",
  version: "1.0.0",
  fingerprint: FINGERPRINT,
  config: Config,
  run: async (ctx, input) => redacted(input.text, ctx.config),
};

export const redact = definePlugin({
  kind: "step",
  name: "redact",
  settings: Config,
  create: (config) => ({ step: redactStep, config }),
});
