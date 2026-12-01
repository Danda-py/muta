import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { convertAll, convertFile, resolveTarget } from "../src/core/convert.js";
import { findRecipe, ruleFor } from "../src/core/recipes.js";

let dir: string;

async function makePng(name: string): Promise<string> {
  const file = path.join(dir, name);
  await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 120, b: 200 } },
  })
    .png()
    .toFile(file);
  return file;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-conv-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("resolveTarget", () => {
  it("usa l'intento per scegliere formato e opzioni", () => {
    const resolved = resolveTarget("image", { intent: "web" });
    expect(resolved.target).toBe("webp");
    expect(resolved.options.quality).toBe(80);
  });

  it("le opzioni esplicite vincono su quelle della ricetta", () => {
    const resolved = resolveTarget("image", { intent: "web", options: { quality: 40 } });
    expect(resolved.options.quality).toBe(40);
  });

  it("errore chiaro se l'intento non copre la categoria", () => {
    expect(() => resolveTarget("media", { intent: "web" })).toThrow(/non dice nulla/);
  });

  it("errore se non c'è né formato né intento", () => {
    expect(() => resolveTarget("image", {})).toThrow(/serve un formato/);
  });

  it("ogni ricetta incorporata è coerente", () => {
    for (const recipe of [findRecipe("web")!, findRecipe("print")!, findRecipe("archive")!]) {
      expect(ruleFor(recipe, "image")?.target).toBeTruthy();
    }
  });
});

describe("convertFile", () => {
  it("converte accanto all'originale senza toccarlo", async () => {
    const source = await makePng("foto.png");
    const before = await fs.stat(source);

    const result = await convertFile({ source, to: "webp" });

    expect(result.output).toBe(path.join(dir, "foto.webp"));
    expect(result.bytes).toBeGreaterThan(0);
    expect(result.route.steps).toHaveLength(1);
    const after = await fs.stat(source);
    expect(after.size).toBe(before.size);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it("scrive BMP 24 bit e ICO con dentro un PNG", async () => {
    const source = await makePng("icona.png");

    const bmp = await convertFile({ source, to: "bmp" });
    const bmpBytes = await fs.readFile(bmp.output);
    expect(bmpBytes.subarray(0, 2).toString("ascii")).toBe("BM");
    expect(bmpBytes.readUInt32LE(18)).toBe(64);
    expect(bmpBytes.readUInt32LE(22)).toBe(64);
    expect(bmpBytes.readUInt16LE(28)).toBe(24);
    expect(bmpBytes.length).toBe(54 + 64 * 192);

    const ico = await convertFile({ source, to: "ico" });
    const icoBytes = await fs.readFile(ico.output);
    expect(icoBytes.readUInt16LE(2)).toBe(1);
    expect(icoBytes.readUInt16LE(4)).toBe(1);
    expect(icoBytes.readUInt8(6)).toBe(64);
    expect(icoBytes.readUInt8(7)).toBe(64);
    expect(icoBytes.subarray(22, 26).toString("hex")).toBe("89504e47");
  });

  it("non sovrascrive: la seconda conversione diventa (1)", async () => {
    const source = await makePng("foto.png");
    const first = await convertFile({ source, to: "webp" });
    const second = await convertFile({ source, to: "webp" });
    expect(first.output.endsWith("foto.webp")).toBe(true);
    expect(second.output.endsWith("foto (1).webp")).toBe(true);
  });

  it("rispetta --out e crea la cartella", async () => {
    const source = await makePng("foto.png");
    const out = path.join(dir, "uscita", "nested");
    const result = await convertFile({ source, to: "webp", outDir: out });
    expect(result.output).toBe(path.join(out, "foto.webp"));
    expect((await fs.stat(result.output)).isFile()).toBe(true);
  });

  it("due sorgenti con lo stesso nome non si sovrascrivono in parallelo", async () => {
    const png = await makePng("scatto.png");
    const tiff = path.join(dir, "scatto.tiff");
    await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 9, g: 9, b: 9 } } })
      .tiff()
      .toFile(tiff);

    const results = await convertAll([png, tiff], { to: "webp" });
    const outputs = results.map((result) => path.basename(result.output)).sort();

    expect(outputs).toEqual(["scatto (1).webp", "scatto.webp"]);
    for (const result of results) {
      expect((await fs.stat(result.output)).size).toBeGreaterThan(0);
    }
  });

  it("un errore a metà non lascia il nome prenotato", async () => {
    const source = await makePng("rotta.png");
    // Target non valido: il motore immagini non produce mp3 e la rotta manca,
    // quindi la prenotazione non deve nemmeno avvenire.
    await expect(convertFile({ source, to: "mp3" })).rejects.toThrow(/nessuna rotta/);
    const leftovers = (await fs.readdir(dir)).filter((name) => name.includes("muta-"));
    expect(leftovers).toEqual([]);
  });

  it("emette eventi di progresso e fine", async () => {
    const source = await makePng("foto.png");
    const types: string[] = [];
    await convertFile({ source, to: "jpeg", onEvent: (event) => types.push(event.type) });
    expect(types[0]).toBe("queued");
    expect(types).toContain("started");
    expect(types).toContain("done");
    expect(types.at(-1)).toBe("done");
  });

  it("rimuove i metadati per default e li conserva su richiesta", async () => {
    const source = path.join(dir, "conexif.jpg");
    await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .jpeg()
      .withMetadata({ exif: { IFD0: { Copyright: "MUTA test" } } })
      .toFile(source);

    const stripped = await convertFile({ source, to: "webp", outDir: path.join(dir, "a") });
    const kept = await convertFile({
      source,
      to: "webp",
      outDir: path.join(dir, "b"),
      options: { stripMetadata: false },
    });

    const strippedMeta = await sharp(stripped.output).metadata();
    const keptMeta = await sharp(kept.output).metadata();
    expect(strippedMeta.exif).toBeUndefined();
    expect(keptMeta.exif).toBeDefined();
  });

  it("errore comprensibile quando la rotta non esiste", async () => {
    const source = await makePng("foto.png");
    await expect(convertFile({ source, to: "mp3" })).rejects.toThrow(/nessuna rotta/);
  });
});

describe("convertAll", () => {
  it("converte un batch e riporta gli errori senza fermare gli altri", async () => {
    const a = await makePng("a.png");
    const b = await makePng("b.png");
    const failures: string[] = [];

    const results = await convertAll(
      [a, b, path.join(dir, "manca.png")],
      { to: "webp", onEvent: (event) => event.type === "failed" && failures.push(event.source) },
    );

    expect(results).toHaveLength(2);
    expect(failures).toHaveLength(1);
  });
});
