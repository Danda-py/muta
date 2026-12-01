import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { extractText, getDocumentProxy, renderPageAsImage } from "unpdf";
import { findBinary } from "./engines/binary.js";
import { ensureDir, publish, reserveOutput, tempPathFor } from "./output.js";
import { runTool } from "./tools.js";

/**
 * Operazioni PDF: non sono formati di uscita, sono lavori sul PDF stesso.
 * Stanno nella sotto-corona della famiglia «PDF», come in FLIP.
 *
 * `compress` riscrive il documento con i flussi di oggetti: toglie ridondanza
 * della struttura, non ricodifica le immagini. Se il file è già ottimizzato
 * non produce niente e lo dice, invece di lasciare in giro una copia identica.
 *
 * `pdfa` passa da Ghostscript: senza `gs` nel PATH l'operazione non è
 * disponibile e la ruota lo scrive, perché una PDF/A fatta in casa senza
 * profilo di output e font incorporati non sarebbe PDF/A.
 *
 * `pages` rasterizza ogni pagina in PNG con PDF.js e un canvas nativo: è la
 * pagina PDF come immagine, che FLIP offre nello stesso giro.
 */

export type PdfOp = "compress" | "text" | "pdfa" | "merge" | "pages";

export interface PdfOutcome {
  outputs: string[];
  skipped: string[];
  /** Spiegazione quando non c'è un file da mostrare. */
  note?: string;
}

export const PDF_OP_LABELS: Record<PdfOp, string> = {
  compress: "Comprimi",
  text: "Estrai testo",
  pdfa: "PDF/A-2b",
  merge: "Unisci PDF",
  pages: "Pagine in PNG",
};

export async function pdfOpAvailable(op: PdfOp): Promise<boolean> {
  if (op === "pdfa") return (await findBinary("gs")) !== null;
  if (op === "pages") {
    // Il rasterizzatore è un canvas nativo: se il pacchetto non ce l'ha, la
    // voce non deve comparire nella ruota.
    try {
      await import("@napi-rs/canvas");
      return true;
    } catch {
      return false;
    }
  }
  return true;
}

function pdfFiles(sources: string[]): string[] {
  return sources.filter((source) => path.extname(source).toLowerCase() === ".pdf");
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

async function compress(source: string, outDir?: string): Promise<{ output?: string; note?: string }> {
  const original = await fs.readFile(source);
  const document = await PDFDocument.load(original, { ignoreEncryption: true });
  const saved = await document.save({ useObjectStreams: true, addDefaultPage: false });
  if (saved.length >= original.length * 0.995) return { note: "già compatto" };
  const target = await allowTarget(source, "-compresso", "pdf", outDir);
  await writeAtomic(target.path, saved);
  return { output: target.path };
}

async function text(source: string, outDir?: string): Promise<string> {
  const bytes = new Uint8Array(await fs.readFile(source));
  const extracted = await extractText(bytes, { mergePages: true });
  const content = (extracted.text ?? "").trim();
  if (!content) throw new Error(`${path.basename(source)}: nessun testo estraibile (è scansionato?)`);
  const target = await allowTarget(source, "-testo", "txt", outDir);
  await writeAtomic(target.path, Buffer.from(`${content}\n`, "utf8"));
  return target.path;
}

/** Quante pagine ha il documento: serve a OCR e anteprima. */
export async function pdfPageCount(source: string): Promise<number> {
  const bytes = new Uint8Array(await fs.readFile(source));
  const document = await getDocumentProxy(bytes);
  return document.numPages;
}

/** Una pagina come PNG, senza toccare il disco: la usa anche l'anteprima. */
export async function renderPdfPage(
  source: string,
  page: number,
  scale = 2,
): Promise<Uint8Array> {
  const bytes = new Uint8Array(await fs.readFile(source));
  const document = await getDocumentProxy(bytes);
  if (page < 1 || page > document.numPages) {
    throw new Error(`${path.basename(source)}: la pagina ${page} non esiste`);
  }
  return renderPageAsImage(document, page, {
    scale,
    format: "png",
    // In Node il canvas va passato: PDF.js non ne trova uno da solo.
    canvasImport: () => import("@napi-rs/canvas"),
  }) as Promise<Uint8Array>;
}

async function pages(source: string, outDir?: string): Promise<string[]> {
  const bytes = new Uint8Array(await fs.readFile(source));
  const document = await getDocumentProxy(bytes);
  const total = document.numPages;
  if (total === 0) throw new Error(`${path.basename(source)}: nessuna pagina`);

  const outputs: string[] = [];
  for (let page = 1; page <= total; page += 1) {
    const image = await renderPageAsImage(document, page, {
      scale: 2,
      format: "png",
      // In Node il canvas va passato: PDF.js non ne trova uno da solo.
      canvasImport: () => import("@napi-rs/canvas"),
    });
    const target = await allowTarget(source, `-pagina-${page}`, "png", outDir);
    await writeAtomic(target.path, image);
    outputs.push(target.path);
  }
  return outputs;
}

async function pdfa(source: string, outDir?: string): Promise<string> {
  const binary = await findBinary("gs");
  if (!binary) throw new Error("PDF/A richiede Ghostscript (gs) nel PATH");

  const target = await allowTarget(source, "-pdfa", "pdf", outDir);
  const temp = await tempPathFor(target.path);
  const args = [
    "-dPDFA=2",
    "-dBATCH",
    "-dNOPAUSE",
    "-dSAFER",
    "-sColorConversionStrategy=RGB",
    "-sDEVICE=pdfwrite",
    "-dPDFACompatibilityPolicy=1",
    `-sOutputFile=${temp}`,
    path.resolve(source),
  ];

  await new Promise<void>((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Ghostscript ha fallito (${code}): ${stderr.trim().split("\n").pop() ?? ""}`));
    });
  });

  try {
    await publish(temp, target.path);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
  return target.path;
}

export async function runPdfOp(
  op: PdfOp,
  sources: string[],
  outDir?: string,
): Promise<PdfOutcome> {
  const pdfs = pdfFiles(sources);
  if (pdfs.length === 0) throw new Error("servono dei PDF");
  const skipped = sources.filter((source) => !pdfs.includes(source));
  const outcome: PdfOutcome = { outputs: [], skipped };

  if (op === "merge") {
    const merged = await runTool({ tool: "merge", sources: pdfs, outDir });
    return { outputs: merged.outputs, skipped };
  }

  if (op === "pdfa" && !(await pdfOpAvailable(op))) {
    throw new Error("PDF/A richiede Ghostscript (gs) nel PATH: qui non c'è");
  }

  for (const source of pdfs) {
    if (op === "compress") {
      const result = await compress(source, outDir);
      if (result.output) outcome.outputs.push(result.output);
      else outcome.note = result.note;
    } else if (op === "text") {
      outcome.outputs.push(await text(source, outDir));
    } else if (op === "pdfa") {
      outcome.outputs.push(await pdfa(source, outDir));
    } else if (op === "pages") {
      outcome.outputs.push(...(await pages(source, outDir)));
    } else {
      throw new Error(`operazione PDF sconosciuta: ${op}`);
    }
  }

  if (outcome.outputs.length === 0 && !outcome.note) {
    outcome.note = "niente da fare";
  }
  return outcome;
}
