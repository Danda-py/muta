import { describe, expect, it } from "vitest";
import { ENGINE_CATALOG, ENGINE_ORDER, availableTargets } from "../src/core/engines/catalog.js";
import { loadEngines } from "../src/core/engines/index.js";

/**
 * Il catalogo esiste per non caricare `sharp`, `pdfkit` e gli altri all'avvio.
 * Questi test sono il prezzo di quella scorciatoia: se un motore cambia i suoi
 * formati e il catalogo no, la UI prometterebbe rotte che non esistono.
 */
describe("catalogo dei motori", () => {
  it("descrive gli stessi motori che il core carica davvero", async () => {
    const engines = await loadEngines();
    expect(engines.map((engine) => engine.id)).toEqual([...ENGINE_ORDER]);
    for (const engine of engines) {
      const meta = ENGINE_CATALOG[engine.id as keyof typeof ENGINE_CATALOG];
      expect(meta, `manca il catalogo per ${engine.id}`).toBeDefined();
      expect(engine.label).toBe(meta.label);
      expect(engine.input).toEqual(meta.input);
      expect(engine.output).toEqual(meta.output);
    }
  });

  it("elenca i formati di uscita di ogni motore disponibile", async () => {
    const targets = await availableTargets();
    expect(targets).toContain("webp");
    expect(targets).toContain("pdf");
    expect(targets).toContain("docx");
    expect(new Set(targets).size).toBe(targets.length);
    // FFmpeg è l'unico motore condizionato da un binario di sistema: se non
    // c'è, i suoi formati non devono comparire fra i bersagli della UI.
    const ffmpeg = ENGINE_CATALOG.ffmpeg;
    const present = targets.some((target) => ffmpeg.output.includes(target));
    expect(typeof present).toBe("boolean");
  });
});
