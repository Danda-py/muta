import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { imageEngine } from "../src/core/engines/image.js";
import { decodeBmp, decodeIco } from "../src/core/engines/raster.js";

/** BMP 24 bit, 2×2, righe dal basso: rosso, verde, blu, bianco. */
function bmp24(): Buffer {
  const width = 2;
  const height = 2;
  const stride = Math.ceil((width * 3) / 4) * 4;
  const pixels = Buffer.alloc(stride * height);
  const palette = [
    [0, 0, 255], // rosso (BGR)
    [0, 255, 0], // verde
    [255, 0, 0], // blu
    [255, 255, 255], // bianco
  ];
  // Riga 0 del file = riga in basso dell'immagine: blu, bianco.
  palette.forEach((bgr, index) => {
    const row = index < 2 ? 1 : 0;
    const column = index % 2;
    const at = row * stride + column * 3;
    pixels[at] = bgr[0];
    pixels[at + 1] = bgr[1];
    pixels[at + 2] = bgr[2];
  });

  const header = Buffer.alloc(54);
  header.write("BM", 0, "ascii");
  header.writeUInt32LE(54 + pixels.length, 2);
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(width, 18);
  header.writeInt32LE(height, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(24, 28);
  header.writeUInt32LE(pixels.length, 34);
  return Buffer.concat([header, pixels]);
}

async function icoWithPng(): Promise<Buffer> {
  const png = await sharp({
    create: { width: 16, height: 16, channels: 4, background: { r: 10, g: 132, b: 255, alpha: 1 } },
  })
    .png()
    .toBuffer();
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(16, 6);
  header.writeUInt8(16, 7);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png]);
}

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-raster-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle può restare aperto: non è un motivo per fallire.
  }
});

describe("BMP e ICO in ingresso", () => {
  it("legge i pixel di un BMP 24 bit non compresso", () => {
    const raw = decodeBmp(bmp24());
    expect(raw).not.toBeNull();
    expect(raw!.width).toBe(2);
    expect(raw!.height).toBe(2);
    // In alto a sinistra c'è il rosso, che nel file sta nell'ultima riga.
    expect([...raw!.data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
  });

  it("converte un BMP in PNG con sharp", async () => {
    const source = path.join(dir, "quadro.bmp");
    const target = path.join(dir, "quadro.png");
    await fs.writeFile(source, bmp24());

    const result = await imageEngine.run({ source, target, from: "bmp", to: "png", options: {} });

    expect(result.bytes).toBeGreaterThan(0);
    const meta = await sharp(target).metadata();
    expect(meta.width).toBe(2);
    expect(meta.height).toBe(2);
  });

  it("prende il PNG dentro un ICO e lo converte", async () => {
    const source = path.join(dir, "icona.ico");
    const target = path.join(dir, "icona.webp");
    await fs.writeFile(source, await icoWithPng());

    expect(decodeIco(await icoWithPng())?.png).toBeInstanceOf(Buffer);

    await imageEngine.run({ source, target, from: "ico", to: "webp", options: {} });
    const meta = await sharp(target).metadata();
    expect(meta.width).toBe(16);
    expect(meta.format).toBe("webp");
  });

  it("un BMP compresso lo dice invece di produrre pixel sbagliati", async () => {
    const bytes = bmp24();
    bytes.writeUInt32LE(1, 30); // BI_RLE8
    expect(decodeBmp(bytes)).toBeNull();
  });
});
