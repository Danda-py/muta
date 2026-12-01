import fs from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { ensureDir, publish, reserveOutput, tempPathFor } from "./output.js";

/**
 * Strumenti rapidi: non convertono un formato in un altro, lavorano il file
 * così com'è (ritaglio, rotazione, ridimensionamento, sfocatura, unione di
 * PDF). Stesse garanzie della conversione: l'originale non viene mai toccato
 * e il risultato compare solo intero, perché scriviamo su un temporaneo nella
 * stessa cartella e poi rinomino.
 */

export type ToolId = "resize" | "crop" | "rotate" | "blur" | "merge";

export interface ToolRequest {
  tool: ToolId;
  sources: string[];
  /** Cartella dei risultati; se manca, quella del file di partenza. */
  outDir?: string;
  /** Larghezza per `resize` (default 1600). */
  width?: number;
  /** Gradi per `rotate` (default 90). */
  angle?: number;
  /** Intensità per `blur` (default 6). */
  sigma?: number;
}

export interface ToolOutcome {
  outputs: string[];
  skipped: string[];
}

const SHARP_FORMAT: Record<string, keyof sharp.FormatEnum> = {
  png: "png",
  jpg: "jpeg",
  jpeg: "jpeg",
  webp: "webp",
  avif: "avif",
  tif: "tiff",
  tiff: "tiff",
  gif: "gif",
};

const DEFAULTS = { width: 1600, angle: 90, sigma: 6 } as const;

export const TOOL_LABELS: Record<ToolId, string> = {
  resize: "Ridimensiona",
  crop: "Ritaglia quadrato",
  rotate: "Ruota di 90°",
  blur: "Sfoca",
  merge: "Unisci PDF",
};

async function allowTarget(source: string, suffix: string, outDir?: string) {
  const dir = outDir ? path.resolve(outDir) : path.dirname(path.resolve(source));
  await ensureDir(dir);
  const parsed = path.parse(source);
  return reserveOutput(dir, `${parsed.name}${suffix}`, parsed.ext.replace(/^\./, ""));
}

async function writeImage(
  source: string,
  target: string,
  transform: (image: sharp.Sharp) => sharp.Sharp,
): Promise<void> {
  const format = SHARP_FORMAT[path.extname(target).slice(1).toLowerCase()];
  if (!format) throw new Error(`strumento immagine: formato non gestito (${path.basename(target)})`);
  const temp = await tempPathFor(target);
  try {
    await transform(sharp(source, { failOn: "none" })).toFormat(format).toFile(temp);
    await publish(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}

async function resize(source: string, request: ToolRequest): Promise<string> {
  const width = request.width ?? DEFAULTS.width;
  if (!Number.isFinite(width) || width < 16) throw new Error("larghezza non valida");
  // Senza ingrandimento un'immagine più piccola resta com'è: il nome non
  // promette una larghezza che non c'è.
  const target = await allowTarget(source, "-ridimensionata", request.outDir);
  await writeImage(source, target.path, (image) => image.resize({ width, withoutEnlargement: true }));
  return target.path;
}

async function crop(source: string, request: ToolRequest): Promise<string> {
  const meta = await sharp(source).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const side = Math.min(width, height);
  if (!side) throw new Error(`non riesco a leggere le dimensioni di ${path.basename(source)}`);
  const target = await allowTarget(source, "-quadrato", request.outDir);
  await writeImage(source, target.path, (image) =>
    image.extract({
      left: Math.floor((width - side) / 2),
      top: Math.floor((height - side) / 2),
      width: side,
      height: side,
    }),
  );
  return target.path;
}

async function rotate(source: string, request: ToolRequest): Promise<string> {
  const angle = request.angle ?? DEFAULTS.angle;
  if (!Number.isFinite(angle)) throw new Error("angolo non valido");
  const target = await allowTarget(source, `-${angle}gradi`, request.outDir);
  await writeImage(source, target.path, (image) => image.rotate(angle));
  return target.path;
}

async function blur(source: string, request: ToolRequest): Promise<string> {
  const sigma = request.sigma ?? DEFAULTS.sigma;
  if (!Number.isFinite(sigma) || sigma <= 0) throw new Error("sfocatura non valida");
  const target = await allowTarget(source, "-sfocata", request.outDir);
  await writeImage(source, target.path, (image) => image.blur(sigma));
  return target.path;
}

async function merge(sources: string[], outDir?: string): Promise<string> {
  const pdfs = sources.filter((source) => path.extname(source).toLowerCase() === ".pdf");
  if (pdfs.length < 2) throw new Error("per unire servono almeno due PDF");
  const dir = outDir ? path.resolve(outDir) : path.dirname(path.resolve(pdfs[0]));
  await ensureDir(dir);
  const target = await reserveOutput(dir, "unito", "pdf");

  const merged = await PDFDocument.create();
  for (const file of pdfs) {
    const bytes = await fs.readFile(file);
    const document = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const pages = await merged.copyPages(document, document.getPageIndices());
    for (const page of pages) merged.addPage(page);
  }

  const temp = await tempPathFor(target.path);
  try {
    await fs.writeFile(temp, await merged.save());
    await publish(temp, target.path);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
  return target.path;
}

export async function runTool(request: ToolRequest): Promise<ToolOutcome> {
  if (request.sources.length === 0) throw new Error("servono dei file su cui lavorare");
  const outcome: ToolOutcome = { outputs: [], skipped: [] };

  if (request.tool === "merge") {
    outcome.outputs.push(await merge(request.sources, request.outDir));
    outcome.skipped.push(
      ...request.sources.filter((source) => path.extname(source).toLowerCase() !== ".pdf"),
    );
    return outcome;
  }

  for (const source of request.sources) {
    if (!SHARP_FORMAT[path.extname(source).slice(1).toLowerCase()]) {
      outcome.skipped.push(source);
      continue;
    }
    switch (request.tool) {
      case "resize":
        outcome.outputs.push(await resize(source, request));
        break;
      case "crop":
        outcome.outputs.push(await crop(source, request));
        break;
      case "rotate":
        outcome.outputs.push(await rotate(source, request));
        break;
      case "blur":
        outcome.outputs.push(await blur(source, request));
        break;
      default:
        throw new Error(`strumento sconosciuto: ${request.tool}`);
    }
  }

  if (outcome.outputs.length === 0) {
    throw new Error("nessun file compatibile con questo strumento");
  }
  return outcome;
}
