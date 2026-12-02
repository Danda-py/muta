import fs from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { segment, applyMask } from "./engines/segmentation.js";
import { ensureDir, publish, reserveOutput, tempPathFor } from "./output.js";

/**
 * Strumenti rapidi: non convertono un formato in un altro, lavorano il file
 * così com'è (ritaglio, rotazione, ridimensionamento, sfocatura, unione di
 * PDF). Stesse garanzie della conversione: l'originale non viene mai toccato
 * e il risultato compare solo intero, perché scriviamo su un temporaneo nella
 * stessa cartella e poi rinomino.
 */

export type ToolId = "resize" | "crop" | "rotate" | "blur" | "background" | "merge";

export interface ToolRequest {
  tool: ToolId;
  sources: string[];
  /** Cartella dei risultati; se manca, quella del file di partenza. */
  outDir?: string;
  /** Larghezza per `resize` (default 1600). */
  width?: number;
  /** Gradi per `rotate` (default 90). */
  angle?: number;
  /** Differenza di colore ammessa per lo sfondo (default 30). */
  tolerance?: number;
  /** Modello ONNX per la segmentazione (default: `MUTA_BG_MODEL`). */
  model?: string;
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
  background: "Togli lo sfondo",
  merge: "Unisci PDF",
};

async function allowTarget(source: string, suffix: string, outDir?: string, ext?: string) {
  const dir = outDir ? path.resolve(outDir) : path.dirname(path.resolve(source));
  await ensureDir(dir);
  const parsed = path.parse(source);
  return reserveOutput(dir, `${parsed.name}${suffix}`, ext ?? parsed.ext.replace(/^\./, ""));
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

/* ------------------------------------------------------- sfondo trasparente */

/**
 * Lo sfondo si toglie senza reti neurali: si guarda il bordo dell'immagine,
 * si prende il colore che ci domina e si toglie tutto ciò che gli assomiglia
 * **ed è raggiungibile dal bordo**. Un fondo pieno (foto di prodotto, logo,
 * scansione, disegno) esce pulito; una foto con lo sfondo vero no, e lì è
 * meglio dirlo che restituire un ritaglio sbagliato.
 *
 * Tre regole di sicurezza: si tocca solo la regione connessa al bordo (una
 * camicia bianca al centro resta), il fondo deve essere coerente, e se
 * sparirebbe quasi tutta l'immagine il lavoro non viene fatto.
 */
const DEFAULT_TOLERANCE = 30;
/** Sotto questa quota il bordo non è un fondo pieno: è una fotografia. */
const MIN_COHERENCE = 0.55;

function colorDistance(data: Buffer, offset: number, color: readonly [number, number, number]): number {
  const dr = (data[offset] ?? 0) - color[0];
  const dg = (data[offset + 1] ?? 0) - color[1];
  const db = (data[offset + 2] ?? 0) - color[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/** Il colore del bordo esterno, e quanto il bordo gli somiglia davvero. */
function borderColor(
  data: Buffer,
  width: number,
  height: number,
): { color: [number, number, number]; coherence: number } {
  const ring = Math.max(1, Math.min(3, Math.floor(Math.min(width, height) * 0.02)));
  const buckets = new Map<number, { r: number; g: number; b: number; n: number }>();

  const sample = (x: number, y: number): void => {
    const offset = (y * width + x) * 4;
    if ((data[offset + 3] ?? 255) < 8) return;
    const r = data[offset] ?? 0;
    const g = data[offset + 1] ?? 0;
    const b = data[offset + 2] ?? 0;
    const key = (Math.round(r / 8) << 16) | (Math.round(g / 8) << 8) | Math.round(b / 8);
    const entry = buckets.get(key) ?? { r: 0, g: 0, b: 0, n: 0 };
    entry.r += r;
    entry.g += g;
    entry.b += b;
    entry.n += 1;
    buckets.set(key, entry);
  };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x < ring || y < ring || x >= width - ring || y >= height - ring) sample(x, y);
    }
  }

  let best: { r: number; g: number; b: number; n: number } | null = null;
  for (const entry of buckets.values()) if (!best || entry.n > best.n) best = entry;
  if (!best) return { color: [0, 0, 0], coherence: 0 };

  const color: [number, number, number] = [
    Math.round(best.r / best.n),
    Math.round(best.g / best.n),
    Math.round(best.b / best.n),
  ];

  let near = 0;
  let sampled = 0;
  const check = (x: number, y: number): void => {
    const offset = (y * width + x) * 4;
    sampled += 1;
    if ((data[offset + 3] ?? 255) < 8 || colorDistance(data, offset, color) <= DEFAULT_TOLERANCE * 1.6) {
      near += 1;
    }
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x < ring || y < ring || x >= width - ring || y >= height - ring) check(x, y);
    }
  }

  return { color, coherence: sampled === 0 ? 0 : near / sampled };
}

/**
 * Riempimento dai bordi: marca lo sfondo connesso e ammorbidisce il contorno,
 * così il ritaglio non ha una scaletta di pixel duri.
 */
function removeFlatBackground(
  data: Buffer,
  width: number,
  height: number,
  color: readonly [number, number, number],
  tolerance: number,
): number {
  const total = width * height;
  const mask = new Uint8Array(total);
  const stack = new Int32Array(total);
  let top = 0;

  const seed = (index: number): void => {
    if (mask[index]) return;
    const offset = index * 4;
    const clear = (data[offset + 3] ?? 255) < 8;
    if (!clear && colorDistance(data, offset, color) > tolerance) return;
    mask[index] = 1;
    stack[top] = index;
    top += 1;
  };

  for (let x = 0; x < width; x += 1) {
    seed(x);
    seed((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    seed(y * width);
    seed(y * width + width - 1);
  }

  while (top > 0) {
    top -= 1;
    const index = stack[top] ?? 0;
    const x = index % width;
    const y = (index - x) / width;
    if (x > 0) seed(index - 1);
    if (x + 1 < width) seed(index + 1);
    if (y > 0) seed(index - width);
    if (y + 1 < height) seed(index + width);
  }

  let removed = 0;
  for (let index = 0; index < total; index += 1) {
    const offset = index * 4;
    if (!mask[index]) {
      // Contorno: chi resta ma tocca lo sfondo prende un alfa parziale, così
      // il bordo non è una forbice.
      const x = index % width;
      const y = (index - x) / width;
      const edge =
        (x > 0 && mask[index - 1]) ||
        (x + 1 < width && mask[index + 1]) ||
        (y > 0 && mask[index - width]) ||
        (y + 1 < height && mask[index + width]);
      if (edge) {
        const ratio = Math.min(1, colorDistance(data, offset, color) / Math.max(tolerance, 1));
        data[offset + 3] = Math.round(255 * ratio * 0.75);
      }
      continue;
    }
    data[offset + 3] = 0;
    removed += 1;
  }

  return removed / total;
}

async function background(source: string, request: ToolRequest): Promise<string> {
  // Con un modello indicato la maschera la dà la rete: è l'unico modo per
  // staccare una persona da uno sfondo non uniforme. Senza, si resta sul
  // fondo pieno — la via che non richiede pesi né runtime.
  const model = (request.model ?? process.env.MUTA_BG_MODEL ?? "").trim();
  if (model) return backgroundWithModel(source, model, request);

  const tolerance = request.tolerance ?? DEFAULT_TOLERANCE;
  if (!Number.isFinite(tolerance) || tolerance <= 0) throw new Error("tolleranza non valida");

  const { data, info } = await sharp(source, { failOn: "none" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  if (info.width * info.height < 16) throw new Error(`${path.basename(source)}: immagine troppo piccola`);

  const { color, coherence } = borderColor(data, info.width, info.height);
  if (coherence < MIN_COHERENCE) {
    throw new Error(
      `${path.basename(source)}: lo sfondo non è uniforme, serve un'immagine con il fondo pieno`,
    );
  }

  const removed = removeFlatBackground(data, info.width, info.height, color, tolerance);
  if (removed > 0.97) {
    throw new Error(`${path.basename(source)}: sparirebbe quasi tutta l'immagine, niente da ritagliare`);
  }

  // Su JPEG e GIF la trasparenza non esiste: l'uscita è sempre PNG.
  const target = await allowTarget(source, "-sfondo", request.outDir, "png");
  const temp = await tempPathFor(target.path);
  try {
    await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .png({ compressionLevel: 9 })
      .toFile(temp);
    await publish(temp, target.path);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
  return target.path;
}

async function backgroundWithModel(
  source: string,
  modelPath: string,
  request: ToolRequest,
): Promise<string> {
  try {
    await fs.access(modelPath);
  } catch {
    throw new Error(`modello non trovato: ${modelPath}`);
  }

  const { data, info } = await sharp(source, { failOn: "none" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const mask = await segment(source, modelPath);
  applyMask(data, info.width, info.height, mask);

  const target = await allowTarget(source, "-sfondo", request.outDir, "png");
  const temp = await tempPathFor(target.path);
  try {
    await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .png({ compressionLevel: 9 })
      .toFile(temp);
    await publish(temp, target.path);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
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
      case "background":
        outcome.outputs.push(await background(source, request));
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
