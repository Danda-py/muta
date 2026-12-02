import { describe, expect, it } from "vitest";
import { applyMask, normalizeScores } from "../src/core/engines/segmentation.js";

/**
 * Il modello non è installabile in CI (pesa decine di MB e non è nel
 * repository): qui si prova la parte che si può sbagliare comunque, cioè come
 * la maschera viene riportata in 0–255 e applicata all'alfa.
 */

describe("maschera di segmentazione", () => {
  it("riporta i punteggi grezzi su tutto l'intervallo", () => {
    const mask = normalizeScores([0.02, 0.1, 0.31]);
    expect(mask[0]).toBe(0);
    expect(mask[1]).toBeGreaterThan(0);
    expect(mask[2]).toBe(255);
  });

  it("una maschera piatta non rende opaco niente", () => {
    expect(Array.from(normalizeScores([0.4, 0.4, 0.4]))).toEqual([0, 0, 0]);
  });

  it("moltiplica l'alfa senza toccare i colori", () => {
    const rgba = Buffer.alloc(4 * 4, 120);
    for (let pixel = 0; pixel < 4; pixel += 1) rgba[pixel * 4 + 3] = 255;

    applyMask(rgba, 2, 2, { width: 2, height: 2, data: new Uint8Array([0, 255, 255, 255]) });

    expect(rgba[3]).toBe(0);
    expect(rgba[7]).toBe(255);
    expect(rgba[0]).toBe(120);
  });
});
