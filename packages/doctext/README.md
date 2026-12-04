# @louvain/doctext

A file's bytes to the text a person wrote in it. Bytes in, plain text out: no network call, no model, no credential,
and no decision about who may read what.

```ts
import { extractText } from "@louvain/doctext";

const reading = await extractText(bytes, { maxChars: 200_000 });
if (reading.reason) console.log(`no text: ${reading.reason} (${reading.detail})`);
else console.log(reading.kind, reading.chars, reading.text.slice(0, 200));
```

It reads PDF, Word, Excel and PowerPoint (`.docx`, `.xlsx`, `.pptx`), OpenDocument, EPUB, HTML, RTF, mail (`.eml`),
calendars (`.ics`), subtitles and plain text. `READABLE` and `readableExtensions()` list them.

A file is hostile input, so every reading is bounded before it starts: bytes, characters, PDF pages, an archive's
members and decompressed size, and time (`DEFAULT_MAX_BYTES`, `DEFAULT_MAX_CHARS`, `DEFAULT_MAX_PAGES`,
`DEFAULT_DEADLINE_MS`, `ZIP_LIMITS`). A file that cannot be read is an answer about the file, never an exception to
retry: `reason` is one of `unsupported-format`, `legacy-office`, `encrypted`, `too-large`, `timed-out`, `empty` or
`damaged`, and `detail` is a short sentence a person can be shown.

A paginated format carries `locators`, where each run of the text came from (page, sheet or slide), and
`readerVersion` names the reader that made the reading, so a later reader knows what to read again.

- `@louvain/doctext` reads a file.
- `@louvain/doctext/reading` holds the building blocks a reader or a view is made from (the XML walk, the bounded
  archive, cell values and number formats, the reader process pool), bounded exactly as a reading is.
- `@louvain/doctext/text` decodes character references and strips HTML at the boundary where text arrives.

Licensed under Apache-2.0.
