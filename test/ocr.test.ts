import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ocrEngine, runOcr } from "../src/core/ocr.js";

let dir: string;

/** Immagine con testo vero: il riconoscimento deve leggerlo, non indovinarlo. */
async function textImage(name: string): Promise<string> {
  const svg = `<svg width="900" height="300" xmlns="http://www.w3.org/2000/svg">
    <rect width="900" height="300" fill="white" />
    <text x="40" y="130" font-size="58" font-family="Helvetica" fill="black">Fattura numero 42</text>
    <text x="40" y="220" font-size="40" font-family="Helvetica" fill="black">Totale dovuto: 120 euro</text>
  </svg>`;
  const file = path.join(dir, name);
  await sharp(Buffer.from(svg)).png().toFile(file);
  return file;
}

async function textPdf(name: string): Promise<string> {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([300, 300]);
  page.drawText("Fattura numero 7", { x: 40, y: 240, size: 14, font });
  const file = path.join(dir, name);
  await fs.writeFile(file, await document.save());
  return file;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-ocr-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("OCR", () => {
  it("legge il testo dentro un'immagine", async () => {
    if (!(await ocrEngine())) return;
    const image = await textImage("fattura.png");
    const outcome = await runOcr([image]);

    expect(outcome.outputs).toHaveLength(1);
    expect(path.basename(outcome.outputs[0])).toBe("fattura-ocr.txt");
    const text = await fs.readFile(outcome.outputs[0], "utf8");
    expect(text).toMatch(/Fattura numero 42/i);
    expect(text).toMatch(/120 euro/i);
  }, 30_000);

  it("riconosce un PDF scansionato, pagina per pagina", async () => {
    if (!(await ocrEngine())) return;
    const png = await textImage("pagina.png");
    const document = await PDFDocument.create();
    const embedded = await document.embedPng(await fs.readFile(png));
    const page = document.addPage([900, 300]);
    page.drawImage(embedded, { x: 0, y: 0, width: 900, height: 300 });
    const file = path.join(dir, "scansione.pdf");
    await fs.writeFile(file, await document.save());

    const outcome = await runOcr([file]);
    expect(outcome.outputs).toHaveLength(1);
    expect(path.basename(outcome.outputs[0])).toBe("scansione-ocr.txt");
    const text = await fs.readFile(outcome.outputs[0], "utf8");
    expect(text).toMatch(/Fattura numero 42/i);
  }, 60_000);

  it("un PDF che ha già testo non passa dall'OCR", async () => {
    if (!(await ocrEngine())) return;
    const file = await textPdf("digitale.pdf");
    const outcome = await runOcr([file]);

    expect(outcome.outputs).toHaveLength(1);
    expect(outcome.note).toMatch(/ha già testo/);
    const text = await fs.readFile(outcome.outputs[0], "utf8");
    expect(text).toContain("Fattura numero 7");
  });

  it("salta i formati che non contengono testo", async () => {
    if (!(await ocrEngine())) return;
    const file = path.join(dir, "nota.zip");
    await fs.writeFile(file, Buffer.alloc(64, 3));
    const outcome = await runOcr([file]);
    expect(outcome.skipped).toEqual([file]);
  });
});
