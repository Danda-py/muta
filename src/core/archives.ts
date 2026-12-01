import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { ensureDir, publish, reserveOutput, tempPathFor } from "./output.js";
import { readZip } from "./zip.js";

/**
 * Archivi: ZIP e TAR, creati ed estratti senza `zip`, `tar` o 7-Zip di sistema,
 * che non ci sono su tutte le piattaforme. Lo scrittore ZIP è la parte nuova:
 * lettore e parser erano già in casa per i fogli di calcolo.
 *
 * Due regole che qui contano più che altrove:
 *
 * 1. **Niente percorsi che escono.** Un archivio può contenere `../../etc/passwd`:
 *    all'estrazione ogni voce viene risolta e quella che punta fuori dalla
 *    cartella di destinazione viene saltata e riportata, non scritta.
 * 2. **Niente file a metà.** Prima il temporaneo, poi il rename; e la cartella
 *    di destinazione non si sovrascrive: `vendite/` diventa `vendite (1)/`.
 */

export type ArchiveOp =
  | "zip"
  | "unzip"
  | "tar"
  | "untar"
  | "tgz"
  | "untgz"
  | "cbz"
  | "uncbz"
  | "gz"
  | "ungz";

export interface ArchiveOutcome {
  outputs: string[];
  skipped: string[];
  note?: string;
}

export const ARCHIVE_OP_LABELS: Record<ArchiveOp, string> = {
  zip: "Crea ZIP",
  unzip: "Estrai ZIP",
  tar: "Crea TAR",
  untar: "Estrai TAR",
  tgz: "Crea TGZ",
  untgz: "Estrai TGZ",
  cbz: "Crea CBZ",
  uncbz: "Estrai CBZ",
  gz: "Comprimi GZ",
  ungz: "Apri GZ",
};

export const ARCHIVE_OP_HINTS: Record<ArchiveOp, string> = {
  zip: "compresso",
  unzip: "in una cartella",
  tar: "senza compressione",
  untar: "in una cartella",
  tgz: "tar compresso",
  untgz: "in una cartella",
  cbz: "fumetti, zip rinominato",
  uncbz: "in una cartella",
  gz: "un file solo",
  ungz: "il file originale",
};

/* ------------------------------------------------------------------ crc32 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/* ------------------------------------------------------------- voci comuni */

interface Entry {
  /** Percorso relativo dentro l'archivio, con `/`. */
  name: string;
  data?: Buffer;
  directory: boolean;
}

async function collect(input: string, prefix = ""): Promise<Entry[]> {
  const resolved = path.resolve(input);
  const info = await fs.stat(resolved).catch(() => null);
  if (!info) return [];

  if (info.isDirectory()) {
    const entries: Entry[] = [{ name: `${prefix}${path.basename(resolved)}/`, directory: true }];
    const children = (await fs.readdir(resolved)).filter((child) => !child.startsWith(".")).sort();
    for (const child of children) {
      entries.push(...(await collect(path.join(resolved, child), `${prefix}${path.basename(resolved)}/`)));
    }
    return entries;
  }

  return [{ name: `${prefix}${path.basename(resolved)}`, data: await fs.readFile(resolved), directory: false }];
}

function archiveName(
  sources: string[],
  extension: "zip" | "tar" | "tgz" | "cbz",
): string {
  const first = path.parse(path.resolve(sources[0]));
  return sources.length === 1 ? first.name : "archivio";
}

/* ------------------------------------------------------------------- ZIP */

function writeZip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = entry.directory ? Buffer.alloc(0) : (entry.data ?? Buffer.alloc(0));
    const deflated = entry.directory ? raw : zlib.deflateRawSync(raw);
    const stored = deflated.length >= raw.length;
    const payload = stored ? raw : deflated;
    const method = stored ? 0 : 8;
    const crc = entry.directory ? 0 : crc32(raw);
    const dosTime = 0;

    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosTime, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosTime, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);

    locals.push(local, payload);
    centrals.push(central);
    offset += local.length + payload.length;
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centrals.reduce((sum, buffer) => sum + buffer.length, 0), 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, ...centrals, end]);
}

/* ------------------------------------------------------------------- TAR */

function octal(value: number, size: number): string {
  return `${value.toString(8).padStart(size - 1, "0")}\0`;
}

function writeTar(entries: Entry[]): Buffer {
  const chunks: Buffer[] = [];

  for (const entry of entries) {
    const data = entry.directory ? Buffer.alloc(0) : (entry.data ?? Buffer.alloc(0));
    const name = Buffer.from(entry.name, "utf8");
    if (name.length > 100) throw new Error(`nome troppo lungo per TAR: ${entry.name}`);

    const header = Buffer.alloc(512);
    name.copy(header, 0);
    header.write(octal(entry.directory ? 0o755 : 0o644, 8), 100, "ascii");
    header.write(octal(0, 8), 108, "ascii");
    header.write(octal(0, 8), 116, "ascii");
    header.write(octal(data.length, 12), 124, "ascii");
    header.write(octal(Math.floor(Date.now() / 1000), 12), 136, "ascii");
    header.write("        ", 148, "ascii");
    header.write(entry.directory ? "5" : "0", 156, "ascii");
    header.write("ustar\0" + "00", 257, "ascii");

    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");

    chunks.push(header);
    if (data.length > 0) {
      chunks.push(data);
      const padding = (512 - (data.length % 512)) % 512;
      if (padding > 0) chunks.push(Buffer.alloc(padding));
    }
  }

  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function readTar(buffer: Buffer): { name: string; data: Buffer; directory: boolean }[] {
  const entries: { name: string; data: Buffer; directory: boolean }[] = [];
  let offset = 0;

  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;

    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const size = parseInt(header.subarray(124, 136).toString("ascii").trim() || "0", 8);
    const type = header.subarray(156, 157).toString("ascii");
    if (!Number.isFinite(size) || size < 0) throw new Error("TAR non valido: dimensione voce");

    const full = prefix ? `${prefix}/${name}` : name;
    const start = offset + 512;
    const end = start + size;
    if (end > buffer.length) throw new Error("TAR non valido: archivio troncato");
    const directory = type === "5" || full.endsWith("/");

    entries.push({
      name: full,
      data: directory ? Buffer.alloc(0) : Buffer.from(buffer.subarray(start, end)),
      directory,
    });

    offset = start + Math.ceil(size / 512) * 512;
  }

  return entries;
}

/* -------------------------------------------------- estrazione e sicurezza */

function safeTarget(root: string, name: string): string | null {
  const clean = name.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.split("/").some((part) => part === "..")) return null;
  const target = path.resolve(root, clean);
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return target;
}

async function freeDirectory(root: string, base: string): Promise<string> {
  for (let index = 0; index < 1000; index += 1) {
    const candidate = path.join(root, index === 0 ? base : `${base} (${index})`);
    try {
      await fs.access(candidate);
    } catch {
      await ensureDir(candidate);
      return candidate;
    }
  }
  throw new Error(`troppe cartelle "${base}" in ${root}`);
}

async function unpack(
  source: string,
  entries: { name: string; data: Buffer; directory: boolean }[],
): Promise<{ folder: string; skipped: string[]; files: number }> {
  const parent = path.dirname(path.resolve(source));
  // Se tutto sta sotto una sola cartella, quella diventa la destinazione:
  // estrarre `cartella.zip` deve dare `cartella/contenuto`, non
  // `cartella/cartella/contenuto`.
  const roots = new Set(entries.map((entry) => entry.name.split("/")[0]));
  const single = roots.size === 1 ? [...roots][0] : null;
  const shared =
    single &&
    /^[^.\/][^\/]*$/.test(single) &&
    entries.every((entry) => entry.name === single || entry.name.startsWith(`${single}/`))
      ? single
      : null;

  const folder = await freeDirectory(parent, shared ?? path.parse(source).name);
  const skipped: string[] = [];
  let files = 0;

  for (const entry of entries) {
    const relative = shared ? entry.name.slice(shared.length).replace(/^\//, "") : entry.name;
    if (!relative) continue;
    const target = safeTarget(folder, relative);
    if (!target) {
      skipped.push(entry.name);
      continue;
    }
    if (entry.directory) {
      await ensureDir(target);
      continue;
    }
    await ensureDir(path.dirname(target));
    await fs.writeFile(target, entry.data);
    files += 1;
  }

  return { folder, skipped, files };
}

/* ---------------------------------------------------------------- comandi */

async function create(
  sources: string[],
  format: "zip" | "tar" | "tgz" | "cbz",
  outDir?: string,
): Promise<string> {
  const entries: Entry[] = [];
  for (const source of sources) entries.push(...(await collect(source)));
  if (entries.length === 0) throw new Error("niente da archiviare");

  const info = await fs.stat(path.resolve(sources[0])).catch(() => null);
  const dir = outDir
    ? path.resolve(outDir)
    : info?.isDirectory()
      ? path.dirname(path.resolve(sources[0]))
      : path.dirname(path.resolve(sources[0]));
  await ensureDir(dir);

  const target = await reserveOutput(dir, archiveName(sources, format), format);
  const bytes =
    format === "zip" || format === "cbz"
      ? writeZip(entries)
      : format === "tgz"
        ? zlib.gzipSync(writeTar(entries))
        : writeTar(entries);
  const temp = await tempPathFor(target.path);
  try {
    await fs.writeFile(temp, bytes);
    await publish(temp, target.path);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
  return target.path;
}

async function extract(source: string, kind: "zip" | "tar" | "tgz" | "cbz"): Promise<{
  folder: string;
  skipped: string[];
  files: number;
}> {
  const stored = await fs.readFile(source);
  const bytes = kind === "tgz" ? zlib.gunzipSync(stored) : stored;
  const entries =
    kind === "zip" || kind === "cbz"
      ? [...readZip(bytes)].map(([name, data]) => ({
          name,
          data,
          directory: name.endsWith("/"),
        }))
      : readTar(bytes);
  return unpack(source, entries);
}

/** GZ comprime un file solo: se è una cartella, il formato giusto è TGZ. */
async function createGz(source: string, outDir?: string): Promise<string> {
  const info = await fs.stat(source);
  if (info.isDirectory()) throw new Error("GZ comprime un file solo: per una cartella usa TGZ");
  const dir = outDir ? path.resolve(outDir) : path.dirname(path.resolve(source));
  await ensureDir(dir);
  const target = await reserveOutput(dir, path.basename(source), "gz");
  const temp = await tempPathFor(target.path);
  try {
    await fs.writeFile(temp, zlib.gzipSync(await fs.readFile(source)));
    await publish(temp, target.path);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
  return target.path;
}

async function extractGz(source: string): Promise<string> {
  const dir = path.dirname(path.resolve(source));
  const original = path.basename(source).replace(/\.gz$/i, "");
  const extension = path.extname(original);
  const stem = extension ? original.slice(0, -extension.length) : original;
  const target = await reserveOutput(dir, stem, extension.slice(1) || "bin");
  const temp = await tempPathFor(target.path);
  try {
    await fs.writeFile(temp, zlib.gunzipSync(await fs.readFile(source)));
    await publish(temp, target.path);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
  return target.path;
}

export async function runArchiveOp(
  op: ArchiveOp,
  sources: string[],
  outDir?: string,
): Promise<ArchiveOutcome> {
  if (sources.length === 0) throw new Error("servono dei file");

  if (op === "zip" || op === "tar" || op === "tgz" || op === "cbz") {
    return { outputs: [await create(sources, op, outDir)], skipped: [] };
  }

  if (op === "gz") {
    const outputs: string[] = [];
    for (const source of sources) outputs.push(await createGz(source, outDir));
    return { outputs, skipped: [] };
  }

  if (op === "ungz") {
    const files = sources.filter((source) => path.extname(source).toLowerCase() === ".gz");
    const skipped = sources.filter((source) => !files.includes(source));
    if (files.length === 0) throw new Error("servono file .gz");
    const outputs: string[] = [];
    for (const archive of files) outputs.push(await extractGz(archive));
    return { outputs, skipped };
  }

  const kind = op === "unzip" ? "zip" : op === "untar" ? "tar" : op === "untgz" ? "tgz" : "cbz";
  const extension = `.${kind}`;
  const archives = sources.filter((source) => path.extname(source).toLowerCase() === extension);
  const skipped = sources.filter((source) => !archives.includes(source));
  if (archives.length === 0) {
    throw new Error(`servono archivi ${extension} (${sources.length} file non lo sono)`);
  }

  const outputs: string[] = [];
  const unsafe: string[] = [];
  let files = 0;
  for (const archive of archives) {
    const result = await extract(archive, kind);
    outputs.push(result.folder);
    unsafe.push(...result.skipped);
    files += result.files;
  }

  const outcome: ArchiveOutcome = { outputs, skipped: [...skipped, ...unsafe] };
  if (unsafe.length > 0) {
    outcome.note = `${unsafe.length} voci con percorsi non sicuri saltate`;
  } else if (files === 0) {
    outcome.note = "archivio vuoto";
  }
  return outcome;
}
