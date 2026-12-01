import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pdfOpAvailable, runPdfOp } from "../src/core/pdf.js";

let dir: string;

/** PDF con testo vero: serve a provare l'estrazione, non solo l'apertura. */
async function textPdf(name: string, pages = 2): Promise<string> {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pages; index += 1) {
    const page = document.addPage([300, 300]);
    page.drawText(`Fattura numero ${index + 1}`, { x: 40, y: 240, size: 14, font });
    page.drawText("Totale dovuto: 120 euro", { x: 40, y: 210, size: 11, font });
  }
  const file = path.join(dir, name);
  await fs.writeFile(file, await document.save());
  return file;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-pdf-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("estrai testo", () => {
  it("scrive un .txt con il contenuto di tutte le pagine", async () => {
    const source = await textPdf("fattura.pdf", 2);
    const outcome = await runPdfOp("text", [source]);

    expect(outcome.outputs).toHaveLength(1);
    expect(path.basename(outcome.outputs[0])).toBe("fattura-testo.txt");
    const text = await fs.readFile(outcome.outputs[0], "utf8");
    expect(text).toContain("Fattura numero 1");
    expect(text).toContain("Fattura numero 2");
    expect(text).toContain("120 euro");
  });

  it("rifiuta un PDF senza testo invece di scrivere un file vuoto", async () => {
    const document = await PDFDocument.create();
    document.addPage([200, 200]);
    const source = path.join(dir, "muto.pdf");
    await fs.writeFile(source, await document.save());

    await expect(runPdfOp("text", [source])).rejects.toThrow(/nessun testo/);
  });
});

describe("comprimi", () => {
  it("o riduce il file o dice che è già compatto, mai una copia identica", async () => {
    const source = await textPdf("grande.pdf", 24);
    const original = (await fs.stat(source)).size;
    const outcome = await runPdfOp("compress", [source]);

    if (outcome.outputs.length > 0) {
      const compressed = (await fs.stat(outcome.outputs[0])).size;
      expect(compressed).toBeLessThan(original);
      const document = await PDFDocument.load(await fs.readFile(outcome.outputs[0]));
      expect(document.getPageCount()).toBe(24);
    } else {
      expect(outcome.note).toBe("già compatto");
    }
  });
});

describe("PDF/A", () => {
  it("dice che senza Ghostscript non è disponibile", async () => {
    const available = await pdfOpAvailable("pdfa");
    if (available) return; // su una macchina con gs il percorso è un altro
    await expect(runPdfOp("pdfa", [await textPdf("a.pdf", 1)])).rejects.toThrow(/Ghostscript/);
  });
});

describe("unisci", () => {
  it("mette in fila le pagine e salta i non PDF", async () => {
    const one = await textPdf("uno.pdf", 2);
    const two = await textPdf("due.pdf", 1);
    const other = path.join(dir, "nota.md");
    await fs.writeFile(other, "# ciao");

    const outcome = await runPdfOp("merge", [one, other, two]);
    expect(path.basename(outcome.outputs[0])).toBe("unito.pdf");
    expect(outcome.skipped).toEqual([other]);

    const merged = await PDFDocument.load(await fs.readFile(outcome.outputs[0]));
    expect(merged.getPageCount()).toBe(3);
  });
});

describe("pagine in PNG", () => {
  it("rasterizza ogni pagina in un'immagine", async () => {
    const source = await textPdf("volantino.pdf", 3);
    const outcome = await runPdfOp("pages", [source]);

    expect(outcome.outputs).toHaveLength(3);
    expect(outcome.outputs.map((file) => path.basename(file))).toEqual([
      "volantino-pagina-1.png",
      "volantino-pagina-2.png",
      "volantino-pagina-3.png",
    ]);

    for (const output of outcome.outputs) {
      const bytes = await fs.readFile(output);
      expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(bytes.length).toBeGreaterThan(1000);
    }
  });
});

describe("input non PDF", () => {
  it("rifiuta un elenco senza PDF", async () => {
    const other = path.join(dir, "foto.png");
    await fs.writeFile(other, "x");
    await expect(runPdfOp("compress", [other])).rejects.toThrow(/servono dei PDF/);
  });
});
