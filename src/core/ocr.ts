import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { extractText } from "unpdf";
import { findBinary } from "./engines/binary.js";
import { ensureDir, publish, reserveOutput, tempPathFor } from "./output.js";
import { pdfPageCount, renderPdfPage } from "./pdf.js";

/**
 * OCR: il testo dentro le immagini e dentro i PDF che non ne hanno.
 *
 * Su macOS il motore è Vision, quello di sistema: nessun binario da installare,
 * nessun modello da scaricare, e la lingua la sceglie il sistema. Altrove si
 * usa Tesseract se è nel PATH; se non c'è, l'operazione non viene dichiarata
 * disponibile invece di fingere.
 *
 * Un PDF che ha già un livello di testo non passa dal riconoscimento: si
 * estrae quello, che è esatto per definizione.
 */

export type OcrEngine = "vision" | "tesseract";

export interface OcrOutcome {
  outputs: string[];
  skipped: string[];
  /** Spiegazione quando non c'è un file da mostrare. */
  note?: string;
}

export const OCR_LABEL = "OCR";

/** Estensioni che Vision e Tesseract leggono da sole. */
const IMAGE_EXT = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".tif",
  ".tiff",
  ".bmp",
  ".gif",
  ".heic",
  ".webp",
  ".avif",
]);

/**
 * Script JXA: parla con Vision tramite il ponte Objective-C di osascript.
 * Non è codice nativo da compilare né distribuire: macOS ce l'ha già.
 */
const VISION_SCRIPT = `
function run(argv) {
  ObjC.import("Foundation");
  ObjC.import("Vision");
  const url = $.NSURL.fileURLWithPath(argv[0]);
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $());
  const request = $.VNRecognizeTextRequest.alloc.init;
  // Veloce, non preciso: su una pagina A4 la modalità precisa impiega ~29 s,
  // la veloce ~1 s con lo stesso testo letto. Su una scansione pulita la
  // differenza non si vede, sul tempo sì.
  request.recognitionLevel = 1;
  request.usesLanguageCorrection = true;
  // Nessuna lingua imposta: chiedere it-IT fa caricare il modello a ogni
  // processo e porta la stessa pagina da 1 s a 15 s. Vision riconosce da sé.
  handler.performRequestsError($.NSArray.arrayWithObject(request), $());
  const results = request.results;
  const lines = [];
  for (let index = 0; index < results.count; index++) {
    const candidates = results.objectAtIndex(index).topCandidates(1);
    if (candidates.count > 0) lines.push(candidates.objectAtIndex(0).string.js);
  }
  return JSON.stringify(lines);
}
`;

export async function ocrEngine(): Promise<OcrEngine | null> {
  if (process.platform === "darwin") {
    return (await findBinary("osascript")) ? "vision" : null;
  }
  return (await findBinary("tesseract")) ? "tesseract" : null;
}

function run(binary: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${path.basename(binary)} ha fallito (${code}): ${stderr.trim().split("\n").pop() ?? ""}`));
    });
  });
}

async function visionText(file: string): Promise<string> {
  const { stdout } = await run("osascript", ["-l", "JavaScript", "-e", VISION_SCRIPT, file]);
  const parsed: unknown = JSON.parse(stdout.trim() || "[]");
  if (!Array.isArray(parsed)) throw new Error("Vision non ha restituito testo");
  return parsed.map((line) => String(line)).join("\n");
}

async function tesseractText(file: string): Promise<string> {
  const { stdout } = await run("tesseract", [file, "stdout"]);
  return stdout.trim();
}

/** Vision legge i formati comuni; il resto passa da sharp in PNG. */
async function prepareImage(file: string, tempDir: string): Promise<string> {
  const ext = path.extname(file).toLowerCase();
  const native = [".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".gif", ".heic"].includes(ext);
  if (native) return file;
  const target = path.join(tempDir, `${path.basename(file, ext)}.png`);
  await sharp(file).png().toFile(target);
  return target;
}

async function ocrImageText(file: string, engine: OcrEngine, tempDir: string): Promise<string> {
  const image = await prepareImage(file, tempDir);
  return engine === "vision" ? visionText(image) : tesseractText(image);
}

async function allowTarget(source: string, suffix: string, ext: string, outDir?: string) {
  const dir = outDir ? path.resolve(outDir) : path.dirname(path.resolve(source));
  await ensureDir(dir);
  const parsed = path.parse(source);
  return reserveOutput(dir, `${parsed.name}${suffix}`, ext);
}

async function writeAtomic(target: string, bytes: Uint8Array): Promise<void> {
  const temp = await tempPathFor(target);
  try {
    await fs.writeFile(temp, bytes);
    await publish(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}

/** Il testo di un PDF senza livello di testo, pagina per pagina. */
async function pdfScannedText(source: string, engine: OcrEngine, tempDir: string): Promise<string> {
  const pages = await pdfPageCount(source);
  const parts: string[] = [];
  for (let page = 1; page <= pages; page += 1) {
    const image = path.join(tempDir, `${path.basename(source, ".pdf")}-${page}.png`);
    await fs.writeFile(image, await renderPdfPage(source, page, 2));
    const text = await ocrImageText(image, engine, tempDir);
    if (text.trim()) parts.push(text.trim());
  }
  return parts.join("\n\n");
}

export async function runOcr(sources: string[], outDir?: string): Promise<OcrOutcome> {
  const engine = await ocrEngine();
  if (!engine) throw new Error("OCR non disponibile: su questo sistema manca Tesseract");

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-ocr-"));
  const outcome: OcrOutcome = { outputs: [], skipped: [] };

  try {
    for (const source of sources) {
      const ext = path.extname(source).toLowerCase();
      const isPdf = ext === ".pdf";
      if (!isPdf && !IMAGE_EXT.has(ext)) {
        outcome.skipped.push(source);
        continue;
      }

      let content = "";
      if (isPdf) {
        const bytes = new Uint8Array(await fs.readFile(source));
        const extracted = await extractText(bytes, { mergePages: true });
        content = (extracted.text ?? "").trim();
        if (!content) content = await pdfScannedText(source, engine, tempDir);
        else outcome.note = `${path.basename(source)}: ha già testo, niente OCR`;
      } else {
        content = (await ocrImageText(source, engine, tempDir)).trim();
      }

      if (!content) {
        outcome.note = `${path.basename(source)}: nessun testo riconosciuto`;
        continue;
      }

      const target = await allowTarget(source, "-ocr", "txt", outDir);
      await writeAtomic(target.path, Buffer.from(`${content}\n`, "utf8"));
      outcome.outputs.push(target.path);
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }

  if (outcome.outputs.length === 0 && !outcome.note) outcome.note = "niente da fare";
  return outcome;
}
