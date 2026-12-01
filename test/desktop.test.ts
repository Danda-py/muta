import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadEngines } from "../src/core/engines/index.js";
import type { Engine } from "../src/core/types.js";
import { BUILTIN_RECIPES } from "../src/core/recipes.js";
import { dragSignal } from "../src/desktop/dragwatch.js";
import { collectPaths, planSources } from "../src/desktop/plan.js";
import { QueueRunner, type QueueItem } from "../src/desktop/queue.js";
import { bandAt, bandPath, fitCenter, labelPoint, sectorAt, sectorPath } from "../src/desktop/wheel.js";

let dir: string;

async function write(name: string, body = "# nota\n"): Promise<string> {
  const file = path.join(dir, name);
  await fs.writeFile(file, body, "utf8");
  return file;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-desktop-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("geometria della ruota", () => {
  it("un settore solo occupa l'anello intero invece di restare vuoto", () => {
    // Un arco che parte e finisce nello stesso punto non disegna niente: era
    // il motivo per cui la seconda corona di Dati e Fogli sembrava rotta.
    const path = sectorPath(0, 1, { inner: 60, outer: 90, center: { x: 0, y: 0 } });
    expect((path.match(/A /g) ?? []).length).toBe(4);
    expect(path).toContain("M 0 -90.00");
  });

  it("con più settori resta la geometria a spicchi", () => {
    const path = sectorPath(0, 4, { inner: 60, outer: 90, center: { x: 0, y: 0 } });
    expect((path.match(/A /g) ?? []).length).toBe(2);
    expect(path).toContain("M 0.00 -90.00");
  });
});

describe("collectPaths", () => {
  it("espande una cartella tenendo solo i formati noti", async () => {
    await write("nota.md");
    await write("foto.png", "non importa");
    await write("strano.xyz");
    await write(".nascosto.md");
    await fs.mkdir(path.join(dir, "sotto"));

    const files = await collectPaths([dir]);
    expect(files.map((file) => path.basename(file)).sort()).toEqual(["foto.png", "nota.md"]);
  });

  it("tiene i file passati direttamente e toglie i doppioni", async () => {
    const file = await write("nota.md");
    expect(await collectPaths([file, file])).toEqual([file]);
  });

  it("ignora percorsi che non esistono", async () => {
    expect(await collectPaths([path.join(dir, "manca.md")])).toEqual([]);
  });
});

describe("planSources", () => {
  let engines: Engine[];

  beforeAll(async () => {
    engines = await loadEngines();
  });

  it("usa l'intento per decidere formato e cosa si perde", async () => {
    const file = await write("nota.md");
    const [planned] = await planSources(engines, BUILTIN_RECIPES, { sources: [file], intent: "web" });

    expect(planned.format).toBe("md");
    expect(planned.target).toBe("pdf");
    expect(planned.summary).toContain("MD → PDF");
    expect(planned.warnings.length).toBeGreaterThan(0);
    expect(planned.error).toBeUndefined();
  });

  it("rispetta un formato esplicito", async () => {
    const file = await write("nota.md");
    const [planned] = await planSources(engines, [], { sources: [file], to: "docx" });
    expect(planned.target).toBe("docx");
  });

  it("spiega perché una rotta non esiste", async () => {
    const file = await write("nota.md");
    const [planned] = await planSources(engines, [], { sources: [file], to: "mp3" });
    expect(planned.error).toMatch(/nessun motore disponibile/);
  });

  it("segnala le estensioni che non conosce", async () => {
    const file = await write("nota.xyz");
    const [planned] = await planSources(engines, [], { sources: [file], to: "pdf" });
    expect(planned.error).toMatch(/non riconosciuta/);
  });

  it("dichiara quando la ricetta non copre la categoria", async () => {
    const file = await write("clip.mp3", "finto");
    const [planned] = await planSources(engines, BUILTIN_RECIPES, { sources: [file], intent: "email" });
    expect(planned.error).toMatch(/non dice nulla/);
  });
});

describe("dragSignal", () => {
  it("accetta solo le due righe che scrive l'aiutante", () => {
    expect(dragSignal("start\n")).toBe("start");
    expect(dragSignal(" end \n")).toBe("end");
    expect(dragSignal("")).toBeNull();
    expect(dragSignal("avviso")).toBeNull();
    expect(dragSignal("starting")).toBeNull();
  });
});

describe("geometria della ruota", () => {
  const layout = { outer: 126, inner: 54, center: { x: 200, y: 200 } };

  it("traduce la posizione del cursore nel settore, da sopra in senso orario", () => {
    expect(sectorAt({ x: 200, y: 96 }, layout, 5)).toBe(0);
    expect(sectorAt({ x: 304, y: 200 }, layout, 5)).toBe(1);
    expect(sectorAt({ x: 200, y: 304 }, layout, 5)).toBe(2);
    expect(sectorAt({ x: 96, y: 200 }, layout, 5)).toBe(3);
  });

  it("nel buco centrale e fuori dall'anello non sceglie nulla", () => {
    expect(sectorAt({ x: 200, y: 200 }, layout, 5)).toBeNull();
    expect(sectorAt({ x: 200, y: 245 }, layout, 5)).toBeNull();
    expect(sectorAt({ x: 60, y: 60 }, layout, 5)).toBeNull();
    expect(sectorAt({ x: 200, y: 96 }, layout, 0)).toBeNull();
  });

  it("tiene la ruota dentro la finestra, anche se il file è sul bordo", () => {
    expect(fitCenter({ x: 8, y: 8 }, 140, 900, 700)).toEqual({ x: 144, y: 144 });
    expect(fitCenter({ x: 880, y: 690 }, 140, 900, 700)).toEqual({ x: 756, y: 556 });
    expect(fitCenter({ x: 450, y: 350 }, 140, 900, 700)).toEqual({ x: 450, y: 350 });
  });

  it("ogni corona è una fascia: si colpisce solo dentro il suo raggio", () => {
    const band = { inner: 62, outer: 96 };
    const center = { x: 0, y: 0 };

    expect(bandAt({ x: 0, y: -80 }, center, band, 7)).toBe(0);
    expect(bandAt({ x: 0, y: -50 }, center, band, 7)).toBeNull();
    expect(bandAt({ x: 0, y: -110 }, center, band, 7)).toBeNull();
    expect(bandAt({ x: 0, y: -124 }, center, { inner: 100, outer: 134 }, 5)).toBe(0);
    expect(bandPath(0, 7, band)).toContain("A 96");
    expect(bandPath(0, 7, band)).toContain("A 62");
  });

  it("disegna un settore distinto per ogni intento, con il buco in mezzo", () => {
    const paths = new Set([0, 1, 2, 3, 4].map((index) => sectorPath(index, 5, layout)));
    expect(paths.size).toBe(5);
    for (const path of paths) {
      expect(path).toContain("A 126 126");
      expect(path).toContain("A 54 54");
      expect(path.trim().endsWith("Z")).toBe(true);
    }
  });

  it("mette l'etichetta nel mezzo del raggio, non sul bordo", () => {
    const point = labelPoint(0, 5, 92);
    expect(point.x).toBeCloseTo(92 * Math.sin(Math.PI / 5), 6);
    expect(point.y).toBeCloseTo(-92 * Math.cos(Math.PI / 5), 6);
    // Il primo settore è in alto, quindi la sua etichetta sta sopra il centro.
    expect(point.y).toBeLessThan(0);
  });
});

describe("QueueRunner", () => {
  function collect() {
    const events: QueueItem[] = [];
    return { events, onItem: (item: QueueItem) => events.push(item) };
  }

  it("converte tutti i file e riporta l'esito di ognuno", async () => {
    const files = await Promise.all([write("a.md"), write("b.md"), write("c.md")]);
    const { events, onItem } = collect();

    const runner = new QueueRunner(
      files.map((source, index) => ({ id: `i${index}`, source })),
      { to: "txt" },
      onItem,
    );
    await runner.start();

    const finals = events.filter((event) => event.status === "done");
    expect(finals).toHaveLength(3);
    for (const final of finals) {
      expect(final.output).toMatch(/\.txt$/);
      expect(await fs.readFile(final.output!, "utf8")).toContain("nota");
    }
  });

  it("un file che fallisce non ferma gli altri", async () => {
    const a = await write("a.md");
    const b = await write("b.md");
    const { events, onItem } = collect();

    const runner = new QueueRunner(
      [
        { id: "ok-1", source: a },
        { id: "rotto", source: path.join(dir, "manca.md") },
        { id: "ok-2", source: b },
      ],
      { to: "txt" },
      onItem,
    );
    await runner.start();

    const finals = events.filter((event) => event.status === "done" || event.status === "failed");
    expect(finals.map((event) => event.id).sort()).toEqual(["ok-1", "ok-2", "rotto"]);
    expect(finals.find((event) => event.id === "rotto")?.error).toMatch(/ENOENT|no such file/i);
  });

  it("annullare prima di partire non converte nulla", async () => {
    const file = await write("a.md");
    const { events, onItem } = collect();

    const runner = new QueueRunner([{ id: "i0", source: file }], { to: "txt" }, onItem);
    runner.cancelAll();
    await runner.start();

    expect(events.at(-1)?.status).toBe("cancelled");
    await expect(fs.access(path.join(dir, "a.txt"))).rejects.toThrow();
  });

  it("annullare un singolo file lo marca, senza toccare gli altri", async () => {
    const a = await write("a.md");
    const b = await write("b.md");
    const { events, onItem } = collect();

    const runner = new QueueRunner(
      [
        { id: "a", source: a },
        { id: "b", source: b },
      ],
      { to: "txt" },
      onItem,
      // Un solo worker: "b" resta in attesa mentre annulliamo.
      1,
    );

    const running = runner.start();
    runner.cancelItem("b");
    await running;

    expect(events.filter((event) => event.id === "a" && event.status === "done")).toHaveLength(1);
    expect(events.filter((event) => event.id === "b" && event.status === "cancelled")).toHaveLength(1);
  });
});
