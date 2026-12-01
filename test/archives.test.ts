import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runArchiveOp } from "../src/core/archives.js";
import { readZip } from "../src/core/zip.js";

let dir: string;

/** ZIP con una voce arbitraria: serve a costruire un archivio ostile. */
function hostileZip(name: string): Buffer {
  const content = zlib.deflateRawSync(Buffer.from("malizia", "utf8"));
  const nameBytes = Buffer.from(name, "utf8");
  const local = Buffer.alloc(30 + nameBytes.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(7, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  nameBytes.copy(local, 30);

  const central = Buffer.alloc(46 + nameBytes.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(7, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(0, 42);
  nameBytes.copy(central, 46);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length + content.length, 16);

  return Buffer.concat([local, content, central, end]);
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-arch-"));
  await fs.mkdir(path.join(dir, "cartella", "dentro"), { recursive: true });
  await fs.writeFile(path.join(dir, "uno.txt"), "primo");
  await fs.writeFile(path.join(dir, "due.txt"), "secondo");
  await fs.writeFile(path.join(dir, "cartella", "nota.md"), "# nota");
  await fs.writeFile(path.join(dir, "cartella", "dentro", "fondo.txt"), "fondo");
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("TGZ, CBZ e GZ", () => {
  it("crea un TGZ e lo riapre", async () => {
    const created = await runArchiveOp("tgz", [path.join(dir, "cartella")]);
    expect(path.basename(created.outputs[0])).toBe("cartella.tgz");
    const opened = await runArchiveOp("untgz", created.outputs);
    expect(await fs.readFile(path.join(opened.outputs[0], "nota.md"), "utf8")).toBe("# nota");
  });

  it("crea un CBZ come ZIP e lo riapre", async () => {
    const created = await runArchiveOp("cbz", [
      path.join(dir, "uno.txt"),
      path.join(dir, "due.txt"),
    ]);
    expect(path.basename(created.outputs[0])).toBe("archivio.cbz");
    const opened = await runArchiveOp("uncbz", created.outputs);
    const files = await fs.readdir(opened.outputs[0]);
    expect(files.sort()).toEqual(["due.txt", "uno.txt"]);
  });

  it("comprime un file solo in GZ e lo riporta indietro", async () => {
    const created = await runArchiveOp("gz", [path.join(dir, "uno.txt")]);
    expect(path.basename(created.outputs[0])).toBe("uno.txt.gz");
    const opened = await runArchiveOp("ungz", created.outputs);
    expect(path.basename(opened.outputs[0])).toBe("uno (1).txt");
    expect(await fs.readFile(opened.outputs[0], "utf8")).toBe("primo");
  });

  it("rifiuta una cartella per GZ", async () => {
    await expect(runArchiveOp("gz", [path.join(dir, "cartella")])).rejects.toThrow(/TGZ/);
  });
});

describe("ZIP", () => {
  it("crea un archivio compresso, leggibile dal lettore proprio", async () => {
    const outcome = await runArchiveOp("zip", [
      path.join(dir, "uno.txt"),
      path.join(dir, "due.txt"),
    ]);
    expect(path.basename(outcome.outputs[0])).toBe("archivio.zip");

    const entries = readZip(await fs.readFile(outcome.outputs[0]));
    expect(entries.get("uno.txt")?.toString("utf8")).toBe("primo");
    expect(entries.get("due.txt")?.toString("utf8")).toBe("secondo");
  });

  it("include una cartella intera con i suoi file", async () => {
    const outcome = await runArchiveOp("zip", [path.join(dir, "cartella")]);
    expect(path.basename(outcome.outputs[0])).toBe("cartella.zip");
    const entries = readZip(await fs.readFile(outcome.outputs[0]));
    // il lettore ignora le voci di directory: restano i file, con il percorso
    expect([...entries.keys()].sort()).toEqual([
      "cartella/dentro/fondo.txt",
      "cartella/nota.md",
    ]);
  });

  it("estrae in una cartella nuova e non sovrascrive quella esistente", async () => {
    const created = await runArchiveOp("zip", [path.join(dir, "cartella")]);
    // L'archivio va in una cartella vuota: accanto c'è già "cartella".
    const alone = path.join(dir, "estrai");
    await fs.mkdir(alone);
    await fs.rename(created.outputs[0], path.join(alone, "cartella.zip"));

    const first = await runArchiveOp("unzip", [path.join(alone, "cartella.zip")]);
    expect(path.basename(first.outputs[0])).toBe("cartella");
    expect(await fs.readFile(path.join(first.outputs[0], "dentro", "fondo.txt"), "utf8")).toBe("fondo");

    const second = await runArchiveOp("unzip", [path.join(alone, "cartella.zip")]);
    expect(path.basename(second.outputs[0])).toBe("cartella (1)");
  });

  it("salta le voci che escono dalla cartella di destinazione", async () => {
    const evil = path.join(dir, "ostile.zip");
    await fs.writeFile(evil, hostileZip("../fuori.txt"));

    const outcome = await runArchiveOp("unzip", [evil]);
    expect(outcome.note).toMatch(/non sicuri/);
    expect(outcome.skipped).toContain("../fuori.txt");
    await expect(fs.access(path.join(dir, "fuori.txt"))).rejects.toBeTruthy();
  });

  it("di una cartella vuota conserva la voce di directory", async () => {
    const empty = path.join(dir, "vuota");
    await fs.mkdir(empty);
    const outcome = await runArchiveOp("zip", [empty]);
    expect(outcome.outputs).toHaveLength(1);

    // Il lettore salta le directory, quindi qui si guarda dentro il file:
    // la voce "vuota/" deve esserci comunque, altrimenti l'archivio è vuoto.
    const bytes = await fs.readFile(outcome.outputs[0]);
    expect(bytes.includes(Buffer.from("vuota/"))).toBe(true);
  });
});

describe("TAR", () => {
  it("crea un TAR e lo rilegge con i file intatti", async () => {
    const created = await runArchiveOp("tar", [
      path.join(dir, "uno.txt"),
      path.join(dir, "cartella"),
    ]);
    expect(path.basename(created.outputs[0])).toBe("archivio.tar");

    const extracted = await runArchiveOp("untar", [created.outputs[0]]);
    expect(await fs.readFile(path.join(extracted.outputs[0], "uno.txt"), "utf8")).toBe("primo");
    expect(
      await fs.readFile(path.join(extracted.outputs[0], "cartella", "dentro", "fondo.txt"), "utf8"),
    ).toBe("fondo");
  });

  it("rifiuta il formato sbagliato invece di leggere a caso", async () => {
    const zip = await runArchiveOp("zip", [path.join(dir, "uno.txt")]);
    await expect(runArchiveOp("untar", [zip.outputs[0]])).rejects.toThrow(/servono archivi \.tar/);
  });
});

describe("input", () => {
  it("rifiuta un elenco vuoto", async () => {
    await expect(runArchiveOp("zip", [])).rejects.toThrow(/servono dei file/);
  });
});
