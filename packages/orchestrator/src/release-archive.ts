/**
 * Minimal deterministic tar.gz writer and reader, in pure Node.
 *
 * The release builder runs in CI and the updater runs on a user's machine; both need to pack and
 * unpack the same simple archive format without depending on a particular `tar` implementation.
 * This is deliberately a small subset of POSIX ustar — regular files only, no symlinks, no device
 * nodes — and the reader rejects anything outside that subset rather than guessing.
 *
 * Determinism matters: fixed timestamps, uid/gid 0 and sorted entries mean the same tree produces
 * the same bytes, so a rebuilt artifact can be compared with the one a release recorded.
 */
import { gunzipSync, gzipSync } from "node:zlib";

export interface ArchiveEntry {
  /** POSIX, relative path (no leading slash, no `..`). */
  path: string;
  data: Buffer;
  mode?: number;
}

const BLOCK = 512;

function normaliseArchivePath(path: string): string {
  const cleaned = path.replace(/^\.\//, "").replace(/\/+$/, "");
  if (cleaned === "" || cleaned.startsWith("/") || cleaned.includes("\0") || cleaned.includes("\\")) {
    throw new Error(`refusing unsafe archive path ${JSON.stringify(path)}`);
  }
  if (cleaned.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(`refusing unsafe archive path ${JSON.stringify(path)}`);
  }
  return cleaned;
}

function splitUstarPath(path: string): { name: string; prefix: string } {
  const bytes = Buffer.byteLength(path);
  if (bytes <= 100) return { name: path, prefix: "" };
  // USTAR puts an optional directory prefix in its own 155-byte field. Split on a slash from the
  // right so the name (the basename-side) fits in 100 bytes and the prefix in 155.
  const parts = path.split("/");
  for (let i = parts.length - 1; i > 0; i -= 1) {
    const prefix = parts.slice(0, i).join("/");
    const name = parts.slice(i).join("/");
    if (Buffer.byteLength(name) <= 100 && Buffer.byteLength(prefix) <= 155) return { name, prefix };
  }
  throw new Error(`archive path is too long for ustar: ${path}`);
}

function writeString(buffer: Buffer, offset: number, length: number, value: string): void {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > length) throw new Error(`value ${JSON.stringify(value)} does not fit in ${length} bytes`);
  bytes.copy(buffer, offset);
}

function writeOctal(buffer: Buffer, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, "0");
  if (text.length > length - 1) throw new Error(`number ${value} does not fit in ${length} octal bytes`);
  writeString(buffer, offset, length - 1, text);
  buffer[offset + length - 1] = 0;
}

function headerFor(entry: ArchiveEntry): Buffer {
  const path = normaliseArchivePath(entry.path);
  const { name, prefix } = splitUstarPath(path);
  const data = entry.data;
  const mode = entry.mode ?? 0o644;
  const header = Buffer.alloc(BLOCK);
  writeString(header, 0, 100, name);
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, data.length);
  writeOctal(header, 136, 12, 0);
  // Checksum field is filled with spaces while the checksum is computed.
  header.fill(0x20, 148, 156);
  header[156] = 0x30; // regular file
  writeString(header, 257, 6, "ustar");
  writeString(header, 263, 2, "00");
  writeString(header, 345, 155, prefix);
  let checksum = 0;
  for (const byte of header) checksum += byte;
  const checksumText = checksum.toString(8).padStart(6, "0");
  writeString(header, 148, 6, checksumText);
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

/** Pack regular files into a deterministic gzip-compressed ustar archive. */
export function createTarGz(entries: readonly ArchiveEntry[]): Buffer {
  const sorted = [...entries].map((entry) => ({ ...entry, path: normaliseArchivePath(entry.path) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const chunks: Buffer[] = [];
  for (const entry of sorted) {
    chunks.push(headerFor(entry));
    chunks.push(entry.data);
    const padding = (BLOCK - (entry.data.length % BLOCK)) % BLOCK;
    if (padding > 0) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}

function readString(buffer: Buffer, offset: number, length: number): string {
  const slice = buffer.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString("utf8");
}

function readOctal(buffer: Buffer, offset: number, length: number): number {
  const text = readString(buffer, offset, length).trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) throw new Error(`archive has a non-octal numeric field: ${JSON.stringify(text)}`);
  return parseInt(text, 8);
}

/** Read a tar.gz produced by `createTarGz` (or any regular-file ustar archive). Throws on an unsafe archive. */
export function readTarGz(compressed: Uint8Array): ArchiveEntry[] {
  const buffer = gunzipSync(Buffer.from(compressed));
  const entries: ArchiveEntry[] = [];
  let offset = 0;
  while (offset + BLOCK <= buffer.length) {
    const header = buffer.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const storedChecksum = readOctal(header, 148, 8);
    let checksum = 0;
    for (let i = 0; i < BLOCK; i += 1) checksum += i >= 148 && i < 156 ? 0x20 : (header[i] as number);
    if (storedChecksum !== checksum) throw new Error("archive header checksum mismatch");
    if (header.subarray(257, 262).toString("utf8") !== "ustar") throw new Error("archive is not ustar");
    const name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const path = normaliseArchivePath(prefix === "" ? name : `${prefix}/${name}`);
    const typeflag = header[156];
    const size = readOctal(header, 124, 12);
    const mode = readOctal(header, 100, 8) & 0o777;
    offset += BLOCK;
    if (offset + size > buffer.length) throw new Error(`archive entry ${path} is truncated`);
    const data = Buffer.from(buffer.subarray(offset, offset + size));
    offset += Math.ceil(size / BLOCK) * BLOCK;
    if (typeflag === 0x35) continue; // directory entry: nothing to extract as a file
    if (typeflag !== 0x30 && typeflag !== 0) {
      throw new Error(`archive entry ${path} has unsupported type ${String(typeflag)}`);
    }
    entries.push({ path, data, mode });
  }
  return entries;
}
