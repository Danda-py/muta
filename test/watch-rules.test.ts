import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { globMatch, matchFolderRule, watchFolders } from "../src/core/watch.js";

let dir: string;

async function write(relative: string, body = "# nota\n"): Promise<string> {
  const file = path.join(dir, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body, "utf8");
  return file;
}

/** Un file nuovo diventa stabile dopo un giro: due poll per convertirlo. */
async function settle(instance: ReturnType<typeof watchFolders>) {
  await instance.poll();
  return instance.poll();
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-watch-rules-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("globMatch", () => {
  it("distingue radice, un livello e profondità", () => {
    expect(globMatch("", "")).toBe(true);
    expect(globMatch("", "scansioni")).toBe(false);
    expect(globMatch("*", "scansioni")).toBe(true);
    expect(globMatch("*", "scansioni/pdf")).toBe(false);
    expect(globMatch("scansioni/**", "scansioni/pdf")).toBe(true);
    expect(globMatch("scansioni/**", "scansioni/pdf/2026")).toBe(true);
    expect(globMatch("**/pdf", "a/b/pdf")).toBe(true);
    expect(globMatch("scansioni", "archivio")).toBe(false);
  });

  it("la prima regola che combacia vince", () => {
    const rules = [
      { match: "scansioni/**", intent: "archive" },
      { match: "**/pdf", intent: "print" },
    ];
    expect(matchFolderRule("scansioni/pdf", rules)?.intent).toBe("archive");
    expect(matchFolderRule("altro/pdf", rules)?.intent).toBe("print");
    expect(matchFolderRule("altro", rules)).toBeUndefined();
  });
});

describe("watch ricorsivo", () => {
  it("senza --recursive ignora le sottocartelle", async () => {
    const instance = watchFolders({ dirs: [dir], to: "txt" });
    await instance.poll();

    await write("sub/annidato.md");
    await settle(instance);
    await expect(fs.access(path.join(dir, "sub", "annidato.txt"))).rejects.toThrow();
  });

  it("con recursive converte anche dentro le sottocartelle", async () => {
    const instance = watchFolders({ dirs: [dir], to: "txt", recursive: true });
    await instance.poll();

    await write("sub/annidato.md");
    await settle(instance);

    expect(await fs.readFile(path.join(dir, "sub", "annidato.txt"), "utf8")).toContain("nota");
  });

  it("regole diverse per sottocartella", async () => {
    const instance = watchFolders({
      dirs: [dir],
      to: "txt",
      recursive: true,
      rules: [{ match: "stampa", to: "pdf" }],
    });
    await instance.poll();

    await write("bozza.md");
    await write("stampa/definitivo.md");
    const results = await settle(instance);

    expect(results.map((result) => path.basename(result.output)).sort()).toEqual([
      "bozza.txt",
      "definitivo.pdf",
    ]);
    expect((await fs.readFile(path.join(dir, "stampa", "definitivo.pdf"))).subarray(0, 5).toString("latin1")).toBe(
      "%PDF-",
    );
  });

  it("una regola sulla radice non tocca le sottocartelle", async () => {
    const instance = watchFolders({
      dirs: [dir],
      to: "txt",
      recursive: true,
      rules: [{ match: "", to: "pdf" }],
    });
    await instance.poll();

    await write("radice.md");
    await write("sub/annidato.md");
    const results = await settle(instance);

    expect(results.map((result) => path.basename(result.output)).sort()).toEqual([
      "annidato.txt",
      "radice.pdf",
    ]);
  });
});

describe("log delle conversioni", () => {
  it("scrive una riga JSON per ogni conversione, con la regola usata", async () => {
    const logFile = path.join(dir, "logs", "watch.log");
    const instance = watchFolders({
      dirs: [dir],
      to: "txt",
      recursive: true,
      rules: [{ match: "stampa", to: "pdf" }],
      logFile,
    });
    await instance.poll();

    await write("bozza.md");
    await write("stampa/definitivo.md");
    await settle(instance);

    const lines = (await fs.readFile(logFile, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);

    const bozza = lines.find((entry) => entry.source.endsWith("bozza.md"));
    const definitivo = lines.find((entry) => entry.source.endsWith("definitivo.md"));
    expect(bozza.status).toBe("done");
    expect(bozza.output.endsWith("bozza.txt")).toBe(true);
    expect(bozza.rule).toBeUndefined();
    expect(definitivo.rule).toBe("stampa");
    expect(definitivo.output.endsWith("definitivo.pdf")).toBe(true);
    expect(typeof definitivo.time).toBe("string");
  });

  it("annota anche i fallimenti, senza fermare il sorvegliante", async () => {
    const logFile = path.join(dir, "log.jsonl");
    const instance = watchFolders({ dirs: [dir], to: "mp3", logFile });
    await instance.poll();

    await write("impossibile.md");
    await settle(instance);

    const entry = JSON.parse((await fs.readFile(logFile, "utf8")).trim());
    expect(entry.status).toBe("failed");
    expect(entry.error).toMatch(/nessuna rotta/);
  });
});
