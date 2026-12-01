import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allocateOutput, publish, tempPathFor } from "../src/core/output.js";

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-out-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("allocateOutput", () => {
  it("usa il nome libero quando non c'è conflitto", async () => {
    const allocation = await allocateOutput(dir, "foto", "webp");
    expect(allocation.path).toBe(path.join(dir, "foto.webp"));
    expect(allocation.reason).toBe("free");
  });

  it("aggiunge un suffisso invece di sovrascrivere", async () => {
    await fs.writeFile(path.join(dir, "foto.webp"), "x");
    const allocation = await allocateOutput(dir, "foto", "webp");
    expect(allocation.path).toBe(path.join(dir, "foto (1).webp"));
    expect(allocation.reason).toBe("renamed");
  });

  it("salta il file con policy skip", async () => {
    await fs.writeFile(path.join(dir, "foto.webp"), "x");
    const allocation = await allocateOutput(dir, "foto", "webp", "skip");
    expect(allocation.skip).toBe(true);
  });

  it("fallisce con policy fail", async () => {
    await fs.writeFile(path.join(dir, "foto.webp"), "x");
    await expect(allocateOutput(dir, "foto", "webp", "fail")).rejects.toThrow(/esiste già/);
  });

  it("accetta l'estensione senza punto", async () => {
    const allocation = await allocateOutput(dir, "nota", ".json");
    expect(allocation.path.endsWith("nota.json")).toBe(true);
  });
});

describe("publish", () => {
  it("pubblica in modo atomico e rimuove il temporaneo", async () => {
    const target = path.join(dir, "out.webp");
    const temp = await tempPathFor(target);
    await fs.writeFile(temp, "convertito");
    await publish(temp, target);
    expect(await fs.readFile(target, "utf8")).toBe("convertito");
    await expect(fs.access(temp)).rejects.toThrow();
  });

  it("sostituisce il file esistente", async () => {
    const target = path.join(dir, "out.webp");
    await fs.writeFile(target, "vecchio");
    const temp = await tempPathFor(target);
    await fs.writeFile(temp, "nuovo");
    await publish(temp, target);
    expect(await fs.readFile(target, "utf8")).toBe("nuovo");
  });
});
