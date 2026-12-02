import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runTool } from "../src/core/tools.js";

let dir: string;

async function image(name: string, width: number, height: number): Promise<string> {
  const file = path.join(dir, name);
  await sharp({ create: { width, height, channels: 3, background: "#336699" } })
    .png()
    .toFile(file);
  return file;
}

async function pdf(name: string, pages: number): Promise<string> {
  const document = await PDFDocument.create();
  for (let index = 0; index < pages; index += 1) document.addPage([200, 200]);
  const file = path.join(dir, name);
  await fs.writeFile(file, await document.save());
  return file;
}

async function size(file: string) {
  const meta = await sharp(file).metadata();
  return { width: meta.width, height: meta.height };
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-tools-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("strumenti immagine", () => {
  it("ridimensiona senza ingrandire e non tocca l'originale", async () => {
    const source = await image("larga.png", 800, 400);
    const before = await fs.readFile(source);

    const outcome = await runTool({ tool: "resize", sources: [source], width: 200 });

    expect(outcome.outputs).toHaveLength(1);
    expect(path.basename(outcome.outputs[0])).toBe("larga-ridimensionata.png");
    expect(await size(outcome.outputs[0])).toEqual({ width: 200, height: 100 });
    expect((await fs.readFile(source)).equals(before)).toBe(true);
  });

  it("ritaglia un quadrato al centro", async () => {
    const source = await image("orizzontale.png", 300, 120);
    const outcome = await runTool({ tool: "crop", sources: [source] });
    expect(await size(outcome.outputs[0])).toEqual({ width: 120, height: 120 });
  });

  it("ruota di 90 gradi scambiando i lati", async () => {
    const source = await image("ritto.png", 200, 100);
    const outcome = await runTool({ tool: "rotate", sources: [source] });
    expect(await size(outcome.outputs[0])).toEqual({ width: 100, height: 200 });
  });

  it("sfoca lasciando le dimensioni", async () => {
    const source = await image("netto.png", 120, 120);
    const outcome = await runTool({ tool: "blur", sources: [source], sigma: 4 });
    expect(await size(outcome.outputs[0])).toEqual({ width: 120, height: 120 });
  });

  it("salta i file non immagine e si ferma se non ne resta nessuno", async () => {
    const source = await image("buona.png", 80, 80);
    const other = path.join(dir, "testo.txt");
    await fs.writeFile(other, "ciao");

    const outcome = await runTool({ tool: "resize", sources: [source, other], width: 40 });
    expect(outcome.outputs).toHaveLength(1);
    expect(outcome.skipped).toEqual([other]);

    await expect(runTool({ tool: "resize", sources: [other], width: 40 })).rejects.toThrow(
      /nessun file compatibile/,
    );
  });

  it("toglie un fondo pieno lasciando il soggetto", async () => {
    const source = path.join(dir, "prodotto.png");
    const subject = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#c02020" } })
      .png()
      .toBuffer();
    await sharp({ create: { width: 100, height: 100, channels: 3, background: "#ffffff" } })
      .composite([{ input: subject, left: 30, top: 30 }])
      .png()
      .toFile(source);

    const outcome = await runTool({ tool: "background", sources: [source] });

    expect(path.basename(outcome.outputs[0])).toBe("prodotto-sfondo.png");
    const { data, info } = await sharp(outcome.outputs[0]).raw().toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(4);
    const alphaAt = (x: number, y: number) => data[(y * info.width + x) * 4 + 3];
    expect(alphaAt(2, 2)).toBe(0);
    expect(alphaAt(98, 98)).toBe(0);
    expect(alphaAt(50, 50)).toBe(255);
  });

  it("rifiuta una fotografia senza fondo uniforme", async () => {
    const source = path.join(dir, "rumore.png");
    const width = 64;
    const height = 64;
    const pixels = Buffer.alloc(width * height * 3);
    for (let index = 0; index < width * height; index += 1) {
      pixels[index * 3] = (index * 37) % 255;
      pixels[index * 3 + 1] = (index * 91) % 255;
      pixels[index * 3 + 2] = (index * 53) % 255;
    }
    await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toFile(source);

    await expect(runTool({ tool: "background", sources: [source] })).rejects.toThrow(/non è uniforme/);
  });

  it("non sovrascrive un risultato già presente", async () => {
    const source = await image("ripetuta.png", 200, 200);
    const first = await runTool({ tool: "resize", sources: [source], width: 100 });
    const second = await runTool({ tool: "resize", sources: [source], width: 100 });
    expect(second.outputs[0]).not.toBe(first.outputs[0]);
    expect(path.basename(second.outputs[0])).toBe("ripetuta-ridimensionata (1).png");
  });
});

describe("unione PDF", () => {
  it("mette le pagine in fila e salta i non PDF", async () => {
    const one = await pdf("primo.pdf", 2);
    const two = await pdf("secondo.pdf", 1);
    const text = path.join(dir, "nota.txt");
    await fs.writeFile(text, "x");

    const outcome = await runTool({ tool: "merge", sources: [one, text, two] });
    expect(outcome.outputs).toHaveLength(1);
    expect(path.basename(outcome.outputs[0])).toBe("unito.pdf");
    expect(outcome.skipped).toEqual([text]);

    const merged = await PDFDocument.load(await fs.readFile(outcome.outputs[0]));
    expect(merged.getPageCount()).toBe(3);
  });

  it("rifiuta un solo PDF", async () => {
    const one = await pdf("solo.pdf", 1);
    await expect(runTool({ tool: "merge", sources: [one] })).rejects.toThrow(/almeno due PDF/);
  });
});
