import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FolderWatcher, watchFolders } from "../src/core/watch.js";

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-watch-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

function watcher(overrides: Partial<Parameters<typeof watchFolders>[0]> = {}): FolderWatcher {
  return watchFolders({ dirs: [dir], to: "txt", ...overrides });
}

describe("FolderWatcher", () => {
  it("ignora quello che c'era già al primo giro", async () => {
    await fs.writeFile(path.join(dir, "vecchio.md"), "# vecchio\n");
    const instance = watcher();

    expect(await instance.poll()).toHaveLength(0);
    expect(await instance.poll()).toHaveLength(0);
    await expect(fs.access(path.join(dir, "vecchio.txt"))).rejects.toThrow();
  });

  it("converte i file nuovi solo quando sono stabili", async () => {
    await fs.writeFile(path.join(dir, "esistente.md"), "# x\n");
    const instance = watcher();
    await instance.poll();

    await fs.writeFile(path.join(dir, "nuovo.md"), "# nuovo\n");
    // Primo avvistamento: potrebbe essere ancora in copia, non si converte.
    expect(await instance.poll()).toHaveLength(0);
    const results = await instance.poll();

    expect(results).toHaveLength(1);
    expect(results[0].output).toBe(path.join(dir, "nuovo.txt"));
    expect(await fs.readFile(results[0].output, "utf8")).toContain("nuovo");
  });

  it("aspetta che un file smetta di crescere", async () => {
    const instance = watcher();
    await instance.poll();

    const file = path.join(dir, "copia.md");
    await fs.writeFile(file, "# metà\n");
    expect(await instance.poll()).toHaveLength(0);

    await fs.appendFile(file, "altra metà\n");
    // Ancora in crescita: il giro che vede il cambio non converte niente.
    expect(await instance.poll()).toHaveLength(0);

    // Un giro intero senza cambi: il file è stabile, si converte.
    const results = await instance.poll();
    expect(results).toHaveLength(1);
    expect(await fs.readFile(results[0].output, "utf8")).toContain("altra metà");
  });

  it("non riconverte i file che ha prodotto lui", async () => {
    const instance = watcher();
    await instance.poll();

    await fs.writeFile(path.join(dir, "nota.md"), "# nota\n");
    await instance.poll();
    const first = await instance.poll();
    expect(first).toHaveLength(1);

    // nota.txt è un formato sorgente valido: senza guardia sarebbe un ciclo.
    expect(await instance.poll()).toHaveLength(0);
    expect(await instance.poll()).toHaveLength(0);
  });

  it("con includeExisting converte anche ciò che trova", async () => {
    await fs.writeFile(path.join(dir, "presente.md"), "# presente\n");
    const instance = watcher({ includeExisting: true });

    await instance.poll();
    const results = await instance.poll();
    expect(results).toHaveLength(1);
  });

  it("ignora i file nascosti e le estensioni che non conosce", async () => {
    const instance = watcher();
    await instance.poll();

    await fs.writeFile(path.join(dir, ".nascosto.md"), "# x\n");
    await fs.writeFile(path.join(dir, "strano.xyz"), "x");
    await instance.poll();
    expect(await instance.poll()).toHaveLength(0);
  });

  it("riporta l'errore senza fermarsi quando una conversione fallisce", async () => {
    const failures: string[] = [];
    const instance = watcher({
      to: "mp3", // nessun motore: rotta assente
      onEvent: (event) => {
        if (event.type === "failed") failures.push(event.error);
      },
    });
    await instance.poll();

    await fs.writeFile(path.join(dir, "nota.md"), "# nota\n");
    await instance.poll();
    expect(await instance.poll()).toHaveLength(0);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/nessuna rotta/);
  });

  it("legge più cartelle insieme", async () => {
    const other = await fs.mkdtemp(path.join(os.tmpdir(), "muta-watch-b-"));
    try {
      const instance = watchFolders({ dirs: [dir, other], to: "txt" });
      await instance.poll();

      await fs.writeFile(path.join(dir, "a.md"), "# a\n");
      await fs.writeFile(path.join(other, "b.md"), "# b\n");
      await instance.poll();
      const results = await instance.poll();

      expect(results.map((result) => path.basename(result.output)).sort()).toEqual(["a.txt", "b.txt"]);
    } finally {
      await fs.rm(other, { recursive: true, force: true });
    }
  });

  it("start e stop non lasciano timer appesi", async () => {
    const instance = watcher({ intervalMs: 20 });
    instance.start();
    await new Promise((resolve) => setTimeout(resolve, 60));
    await instance.stop();
    expect(await instance.poll()).toHaveLength(0);
  });
});
