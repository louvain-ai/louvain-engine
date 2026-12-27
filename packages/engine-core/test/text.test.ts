import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clip,
  documentBlock,
  documentTextStart,
  fingerprint,
  isHeading,
  isHeadingAt,
  isObject,
  locateQuote,
  str,
} from "../src/index.js";

describe("engine-core text helpers", () => {
  it("locates exact and typography-folded quotes inside an optional span", () => {
    const text = "Header\n“Hello —   world”\nFooter";
    assert.deepEqual(locateQuote(text, "Hello —   world"), { start: 8, end: 23 });
    assert.deepEqual(locateQuote(text, "Hello - world"), { start: 8, end: 23 });
    assert.equal(locateQuote(text, "Footer", { start: 0, end: 24 }), null);
  });

  it("drops the quote marks around a quote, never one inside it, and finds nothing in marks alone", () => {
    const text = 'She wrote the "final" draft';
    assert.deepEqual(locateQuote(text, "“'the \"final\" draft'”"), { start: 10, end: 27 });
    assert.equal(locateQuote(text, '"“”\'"'), null);
  });

  it("clips text, trims strings, checks objects, and hashes deterministic fingerprints", () => {
    assert.equal(isObject({ a: 1 }), true);
    assert.equal(isObject([1]), false);
    assert.equal(isObject(null), false);
    assert.equal(str("  hi  "), "hi");
    assert.equal(str(42), "");
    assert.equal(clip("hello world", 5), "hell…");
    assert.equal(clip("short", 10), "short");
    const fn = () => 1;
    assert.equal(fingerprint("a", fn), fingerprint("a", fn));
    assert.notEqual(fingerprint("a", "b"), fingerprint("a", "c"));
    assert.match(fingerprint("x"), /^[0-9a-f]{16}$/);
  });

  it("reads document presentation offsets and identifies headings", () => {
    assert.deepEqual(documentBlock({ document: { textOffset: 5 } }), { textOffset: 5 });
    assert.deepEqual(documentBlock({}), {});
    assert.equal(
      documentTextStart({ text: "0123456789", presentation: { document: { textOffset: 4 } } }),
      4,
    );
    assert.equal(
      documentTextStart({ text: "short", presentation: { document: { textOffset: 99 } } }),
      0,
    );
    assert.equal(isHeading("## Scope"), true);
    assert.equal(isHeading("4.2 Payment terms"), true);
    assert.equal(isHeading("plain sentence."), false);
    const lines = [
      "",
      "Overview",
      "",
      "This paragraph is comfortably longer than sixty characters so Overview stands as a heading.",
    ];
    assert.equal(isHeadingAt(lines, 1), true);
    assert.equal(isHeadingAt(["1. First item", "2. Second item"], 0), false);
  });
});
