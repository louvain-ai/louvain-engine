import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { environment } from "../config/environment.js";
import { type FileIdentity, readBytesBounded } from "../readers/bounded.js";
import { type FileReaderLane, readFileBounded } from "../readers/index.js";
import type { ContentItem } from "./item-event.js";

/**
 * An item's content: its text, a carried file `{ name, base64 }` read in memory through configured readers, or a path
 * read only inside the folder the run allows. For a path, its directory's real path must lie inside the folder's, the
 * file is opened without a link, and its open descriptor must match what was checked. For a carried file, decoded size
 * is checked against `LOUVAIN_FILE_MAX_BYTES` before a byte is decoded, and disk paths are never touched.
 */
export type Content =
  | { text: string; reader?: string; mtime?: Date }
  | { skipped: string; reader?: string };

export async function contentOf(
  item: ContentItem,
  files: string | null,
  lane: FileReaderLane | null,
): Promise<Content> {
  if (item.text !== undefined) return item.text.trim() ? { text: item.text } : { skipped: "empty" };
  if (typeof item.file === "object") return readCarriedFile(item.file, lane);
  if (files === null || lane === null) return { skipped: "files are not read from this source" };
  const checked = insideFolder(files, item.file);
  if (!checked) return { skipped: "outside the allowed folder" };
  const name = basename(checked.path);
  const outcome = await readFileBounded({ path: checked.path, name }, lane.readerFor(name), {
    identity: checked.identity,
  });
  if (!outcome.read)
    return { skipped: outcome.reason, ...(outcome.reader ? { reader: outcome.reader } : {}) };
  return { text: outcome.text, reader: outcome.reader, mtime: outcome.mtime };
}

/** Validates base64 and checks decoded byte length before decoding a single byte. */
async function readCarriedFile(
  carried: { name: string; base64: string },
  lane: FileReaderLane | null,
): Promise<Content> {
  const maxBytes = environment("LOUVAIN_FILE_MAX_BYTES");
  const decoded = decodedBase64Length(carried.base64);
  if (decoded === null) return { skipped: "not base64" };
  if (decoded > maxBytes) return { skipped: "too-large" };
  const reader = lane?.readerFor(carried.name);
  if (!reader) return { skipped: "no reader for this type" };
  const bytes = Buffer.from(carried.base64, "base64");
  const outcome = await readBytesBounded({ bytes, name: carried.name }, reader, { maxBytes });
  if (!outcome.read)
    return { skipped: outcome.reason, ...(outcome.reader ? { reader: outcome.reader } : {}) };
  return { text: outcome.text, reader: outcome.reader };
}

function decodedBase64Length(b64: string): number | null {
  if (b64.length === 0 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return (b64.length / 4) * 3 - pad;
}

/** Where `file` is under the real folder `root`, and which file it is, or null when it leads anywhere else. */
function insideFolder(
  root: string,
  file: string,
): { path: string; identity?: FileIdentity } | null {
  const full = resolve(root, file);
  let dir: string;
  try {
    dir = realpathSync(dirname(full));
  } catch {
    // swallowed: a directory that does not exist holds no file to read.
    return null;
  }
  const rel = relative(root, dir);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) return null;
  const path = join(dir, basename(full));
  try {
    const st = lstatSync(path);
    return { path, identity: { dev: st.dev, ino: st.ino } };
  } catch {
    // swallowed: a file that is not there is refused by the reader's own open, by name.
    return { path };
  }
}
