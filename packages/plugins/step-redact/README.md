# step-redact

`redact()`, an item step: every item's words go through it before the engine keeps them, so nothing it matches is
stored, indexed, embedded or shown.

```ts
import { defineEngine } from "@louvain/engine-core";
import { redact } from "@louvain/step-redact";

export default defineEngine({
  steps: [redact({ patterns: [{ name: "staff-id", pattern: "\\bSTF-\\d{6}\\b" }] })],
});
```

- `builtIns`: which of `email`, `phone` and `card` run (all three unless given). A card number is a run of 13 to 19
  digits that passes the Luhn check, so a long reference number is left alone; a phone number is ten to fifteen digits,
  never part of a longer run of digit groups.
- `patterns`: your own, each a `name` (lower-case words joined by dashes) and a regular expression. One that does not
  compile, or a name used twice, is refused at start.
- `replacement`: what a match becomes, `{name}` its pattern's name (`[redacted:{name}]` unless given).

The ingest's summary counts each match by name (`redact: 3 (email 2, staff-id 1)`). The step's key (its version, its
built-ins' text and its settings) is part of every item's revision, so a changed redactor reads a collection again.

Licensed under Apache-2.0.
