import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { previewFile } from "../src/core/preview.js";

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-preview-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("anteprima", () => {
  it("riduce un'immagine in un data URL, senza toccare l'originale", async () => {
    const file = path.join(dir, "foto.png");
    await sharp({ create: { width: 1400, height: 900, channels: 3, background: "#336699" } })
      .png()
      .toFile(file);
    const before = (await fs.stat(file)).size;

    const preview = await previewFile(file);
    expect(preview.kind).toBe("image");
    expect(preview.title).toBe("foto.png");
    expect(preview.image?.startsWith("data:image/png;base64,")).toBe(true);
    expect(preview.detail).toContain("1400×900");

    const decoded = Buffer.from(preview.image!.split(",")[1] ?? "", "base64");
    const meta = await sharp(decoded).metadata();
    expect(meta.width).toBeLessThanOrEqual(560);
    expect(meta.height).toBeLessThanOrEqual(560);
    expect((await fs.stat(file)).size).toBe(before);
  });

  it("mostra le prime righe di un file di testo", async () => {
    const file = path.join(dir, "note.md");
    await fs.writeFile(file, "# Preventivo\n\nPrima riga.\nSeconda riga.\n");

    const preview = await previewFile(file);
    expect(preview.kind).toBe("document");
    expect(preview.text).toContain("# Preventivo");
    expect(preview.text).toContain("Seconda riga.");
  });

  it("per i formati che non sa disegnare dice tipo e peso", async () => {
    const file = path.join(dir, "pacchetto.zip");
    await fs.writeFile(file, Buffer.alloc(4096, 7));

    const preview = await previewFile(file);
    expect(preview.kind).toBe("info");
    expect(preview.detail).toBe("ZIP · 4 KB");
  });

  it("la prima pagina di un PDF diventa un'immagine", async () => {
    const document = await PDFDocument.create();
    const font = await document.embedFont(StandardFonts.Helvetica);
    const page = document.addPage([300, 300]);
    page.drawText("Preventivo", { x: 40, y: 240, size: 18, font });
    const file = path.join(dir, "preventivo.pdf");
    await fs.writeFile(file, await document.save());

    const preview = await previewFile(file);
    expect(preview.kind).toBe("image");
    expect(preview.detail).toContain("PDF");
    const bytes = Buffer.from(preview.image!.split(",")[1] ?? "", "base64");
    const meta = await sharp(bytes).metadata();
    expect(meta.width).toBeGreaterThan(100);
  });
});
