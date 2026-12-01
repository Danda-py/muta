import fs from "node:fs/promises";
import sharp from "sharp";
import type { Engine, EngineOption, RunInput, RunResult } from "../types.js";
import { formatById } from "../formats.js";
import { ENGINE_CATALOG } from "./catalog.js";
import { decodeBmp, decodeIco } from "./raster.js";

const meta = ENGINE_CATALOG.image;

/**
 * Immagini. sharp (libvips) gira su macOS, Windows e Linux con binari
 * precompilati: nessun codice nativo da mantenere.
 *
 * I metadati sono rimossi per default: EXIF, GPS e autore non finiscono
 * online per distrazione. `stripMetadata: false` li conserva.
 */
export const imageEngine: Engine = {
  id: meta.id,
  label: meta.label,
  input: meta.input,
  output: meta.output,
  cost: 0,

  costOf(from, to) {
    const source = formatById(from);
    const target = formatById(to);
    if (!target?.lossy) return 0;
    // Già lossy: ricodicare aggiunge un'altra generazione di perdita.
    return source?.lossy ? 0.5 : 1;
  },

  noteOf(from, to) {
    const target = formatById(to);
    if (!target?.lossy) return undefined;
    if (formatById(from)?.lossy) return "ricodifica: una generazione di perdita in più";
    return target.caveat ?? "compressione con perdita";
  },

  available() {
    return true;
  },

  async run(input: RunInput): Promise<RunResult> {
    const warnings: string[] = [];
    const options: EngineOption = input.options ?? {};
    const quality = typeof options.quality === "number" ? options.quality : undefined;

    // BMP e ICO non sono leggibili da libvips: qui diventano pixel e poi
    // rientrano nella stessa pipeline di tutto il resto.
    const pipeline = await openContainer(input);
    if (options.stripMetadata === false) {
      pipeline.withMetadata();
    } else if (input.from !== "png") {
      warnings.push("metadati EXIF/GPS rimossi");
    }

    // BMP e ICO non passano dagli encoder di libvips: li scriviamo noi, con
    // lo stesso codice su macOS, Windows e Linux.
    if (input.to === "bmp" || input.to === "ico") {
      input.onProgress?.(0.2);
      const bytes =
        input.to === "bmp"
          ? encodeBmp(await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true }))
          : await encodeIco(pipeline);
      const temp = `${input.target}.muta-bmp-${process.pid}`;
      try {
        await fs.writeFile(temp, bytes);
        await fs.rename(temp, input.target);
      } catch (error) {
        await fs.rm(temp, { force: true });
        throw error;
      }
      input.onProgress?.(1);
      return { bytes: bytes.length, warnings };
    }

    const encoded = encode(pipeline, input.to, quality);
    input.onProgress?.(0.1);
    const info = await encoded.toFile(input.target);
    input.onProgress?.(1);

    return { bytes: info.size, warnings };
  },
};

function encode(
  pipeline: ReturnType<typeof sharp>,
  to: string,
  quality?: number,
): ReturnType<typeof sharp> {
  switch (to) {
    case "png":
      return pipeline.png({ compressionLevel: 9 });
    case "jpeg":
      return pipeline.jpeg({ quality: quality ?? 82, mozjpeg: true });
    case "webp":
      return pipeline.webp({ quality: quality ?? 80 });
    case "avif":
      return pipeline.avif({ quality: quality ?? 55 });
    case "tiff":
      return pipeline.tiff({ compression: "lzw" });
    case "gif":
      return pipeline.gif();
    default:
      throw new Error(`il motore immagini non produce ${to}`);
  }
}

/** La pipeline di sharp per il file, decodificando BMP e ICO quando serve. */
async function openContainer(input: RunInput): Promise<ReturnType<typeof sharp>> {
  if (input.from !== "bmp" && input.from !== "ico") {
    return sharp(input.source, { failOn: "none", animated: input.to === "gif" });
  }

  const bytes = await fs.readFile(input.source);

  if (input.from === "bmp") {
    const raw = decodeBmp(bytes);
    if (!raw) throw new Error("BMP non supportato: serve un bitmap RGB o RGBA non compresso");
    return sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 4 } });
  }

  const entry = decodeIco(bytes);
  if (!entry) throw new Error("ICO non leggibile: nessuna immagine 24 o 32 bit dentro");
  if (entry.png) return sharp(entry.png, { failOn: "none" });
  const raw = entry.raw!;
  return sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 4 } });
}

/**
 * BMP 24 bit, righe dal basso, padding a 4 byte: il formato più noioso del
 * mondo e per questo il più compatibile.
 */
function encodeBmp(raw: { data: Buffer; info: { width: number; height: number } }): Buffer {
  const { width, height } = raw.info;
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const pixelSize = rowSize * height;
  const bytes = Buffer.alloc(54 + pixelSize);

  bytes.write("BM", 0, "ascii");
  bytes.writeUInt32LE(54 + pixelSize, 2);
  bytes.writeUInt32LE(54, 10);
  bytes.writeUInt32LE(40, 14);
  bytes.writeInt32LE(width, 18);
  bytes.writeInt32LE(height, 22);
  bytes.writeUInt16LE(1, 26);
  bytes.writeUInt16LE(24, 28);
  bytes.writeUInt32LE(0, 30);
  bytes.writeUInt32LE(pixelSize, 34);
  bytes.writeInt32LE(2835, 38);
  bytes.writeInt32LE(2835, 42);

  for (let y = 0; y < height; y += 1) {
    const from = y * width * 4;
    const row = 54 + (height - 1 - y) * rowSize;
    for (let x = 0; x < width; x += 1) {
      const source = from + x * 4;
      bytes[row + x * 3] = raw.data[source + 2] ?? 0;
      bytes[row + x * 3 + 1] = raw.data[source + 1] ?? 0;
      bytes[row + x * 3 + 2] = raw.data[source] ?? 0;
    }
  }
  return bytes;
}

/**
 * ICO con dentro un PNG: dal 2007 è quello che usano Windows Vista e
 * successivi, e tiene la trasparenza senza doverla inventare.
 */
async function encodeIco(source: ReturnType<typeof sharp>): Promise<Buffer> {
  const png = await source
    .resize(256, 256, { fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = png.info;
  if (width > 256 || height > 256) throw new Error("l'icona non sta in 256 px");

  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(width === 256 ? 0 : width, 6);
  header.writeUInt8(height === 256 ? 0 : height, 7);
  header.writeUInt8(0, 8);
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.data.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png.data]);
}

/** Dimensione in byte di un file, usata dal chiamante per report e undo. */
export async function fileSize(file: string): Promise<number> {
  const stat = await fs.stat(file);
  return stat.size;
}
