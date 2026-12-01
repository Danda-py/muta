import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { convertFile } from "../src/core/convert.js";
import type { Engine } from "../src/core/types.js";

/**
 * Le rotte dati che FLIP ha e MUTA no: XML, INI e JSON Lines. Un formato si
 * considera supportato solo se il file prodotto si rilegge, quindi i test
 * fanno andata e ritorno, e verificano che i casi impossibili falliscano
 * **senza** lasciare mezzi file.
 */

let engines: Engine[];

beforeAll(async () => {
  const { loadEngines } = await import("../src/core/engines/index.js");
  engines = await loadEngines();
});

async function workdir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "muta-data-"));
}

describe("dati strutturati: XML", () => {
  it("scrive elementi, liste ripetute e attributi", async () => {
    const dir = await workdir();
    const source = path.join(dir, "dati.json");
    await fs.writeFile(source, JSON.stringify({ titolo: "prova", voci: [{ nome: "a" }, { nome: "b" }] }));

    const result = await convertFile({ source, to: "xml", engines });
    const xml = await fs.readFile(result.output, "utf8");

    expect(xml).toContain("<titolo>prova</titolo>");
    expect(xml).toContain("<voci><item><nome>a</nome></item><item><nome>b</nome></item></voci>");
  });

  it("rilegge XML in JSON, attributi e testo compresi", async () => {
    const dir = await workdir();
    const source = path.join(dir, "config.xml");
    await fs.writeFile(source, '<?xml version="1.0"?><!-- prova --><root><voce id="1">testo</voce></root>');

    const result = await convertFile({ source, to: "json", engines });
    const parsed = JSON.parse(await fs.readFile(result.output, "utf8"));

    expect(parsed).toEqual({ voce: { "@id": "1", "#text": "testo" } });
  });

  it("rifiuta XML malformato e non scrive niente", async () => {
    const dir = await workdir();
    const source = path.join(dir, "rotto.xml");
    await fs.writeFile(source, "<root><a></root>");

    await expect(convertFile({ source, to: "json", engines })).rejects.toThrow(/XML non valido/);
    expect((await fs.readdir(dir)).filter((name) => name.endsWith(".json"))).toEqual([]);
  });
});

describe("dati strutturati: INI e JSON Lines", () => {
  it("legge sezioni INI ignorando commenti e righe vuote", async () => {
    const dir = await workdir();
    const source = path.join(dir, "config.ini");
    await fs.writeFile(source, "; commento\n[server]\nhost=localhost\nporta=8080\n\n[utente]\nnome=Ada\n");

    const result = await convertFile({ source, to: "json", engines });
    const parsed = JSON.parse(await fs.readFile(result.output, "utf8"));

    expect(parsed).toEqual({ server: { host: "localhost", porta: "8080" }, utente: { nome: "Ada" } });
  });

  it("rifiuta liste in INI invece di scrivere [object Object]", async () => {
    const dir = await workdir();
    const source = path.join(dir, "liste.json");
    await fs.writeFile(source, JSON.stringify({ voci: [{ nome: "a" }] }));

    await expect(convertFile({ source, to: "ini", engines })).rejects.toThrow(/INI non ha liste/);
    expect((await fs.readdir(dir)).filter((name) => name.endsWith(".ini"))).toEqual([]);
  });

  it("legge e scrive TOML, sezioni e tipi compresi", async () => {
    const dir = await workdir();
    const source = path.join(dir, "config.toml");
    await fs.writeFile(source, '[server]\nhost = "localhost"\nporta = 8080\nattivo = true\n');

    const asJson = await convertFile({ source, to: "json", engines });
    expect(JSON.parse(await fs.readFile(asJson.output, "utf8"))).toEqual({
      server: { host: "localhost", porta: 8080, attivo: true },
    });

    const back = await convertFile({ source: asJson.output, to: "toml", engines });
    expect((await fs.readFile(back.output, "utf8")).trim()).toBe(
      '[server]\nhost = "localhost"\nporta = 8080\nattivo = true',
    );
  });

  it("rifiuta una lista in cima a TOML", async () => {
    const dir = await workdir();
    const source = path.join(dir, "lista.json");
    await fs.writeFile(source, JSON.stringify([1, 2, 3]));

    await expect(convertFile({ source, to: "toml", engines })).rejects.toThrow(/TOML/);
    expect((await fs.readdir(dir)).filter((name) => name.endsWith(".toml"))).toEqual([]);
  });

  it("scrive e rilegge JSON Lines, una riga per elemento", async () => {
    const dir = await workdir();
    const source = path.join(dir, "righe.json");
    await fs.writeFile(source, JSON.stringify([{ a: 1 }, { a: 2 }]));

    const written = await convertFile({ source, to: "jsonl", engines });
    const text = await fs.readFile(written.output, "utf8");
    expect(text.trim().split("\n")).toEqual(['{"a":1}', '{"a":2}']);

    const back = await convertFile({ source: written.output, to: "json", engines });
    expect(JSON.parse(await fs.readFile(back.output, "utf8"))).toEqual([{ a: 1 }, { a: 2 }]);
  });
});
