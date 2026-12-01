import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { documentEngine } from "../src/core/engines/document.js";
import { odtToMarkdown } from "../src/core/odt.js";

/** ZIP minimale con voci non compresse: basta per un ODT di prova. */
function zipStored(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const [name, body] of Object.entries(entries)) {
    const data = Buffer.from(body, "utf8");
    const nameBytes = Buffer.from(name, "utf8");
    const crc = zlib.crc32(data);

    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8); // nessun flag: stored
    local.writeUInt16LE(0, 10); // metodo 0
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(local, 30);
    locals.push(local, data);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10); // metodo 0
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);
    centrals.push(central);

    offset += local.length + data.length;
  }

  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length, 8);
  end.writeUInt16LE(centrals.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralBytes, end]);
}

const CONTENT = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
  <office:body>
    <office:text>
      <text:h text:outline-level="1">Titolo &amp; sottotitolo</text:h>
      <text:p text:style-name="Standard">Primo <text:span>paragrafo</text:span>.</text:p>
      <text:p>Secondo<text:s text:c="2"/>paragrafo con a capo<text:line-break/>qui.</text:p>
      <text:h text:outline-level="2">Sezione</text:h>
      <text:p>Ultimo.</text:p>
    </office:text>
  </office:body>
</office:document-content>`;

function odt(): Buffer {
  return zipStored({
    "mimetype": "application/vnd.oasis.opendocument.text",
    "content.xml": CONTENT,
  });
}

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-odt-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Handle aperti su Windows: non è un motivo per far fallire il test.
  }
});

describe("ODT in ingresso", () => {
  it("legge titoli, paragrafi ed entità", () => {
    const markdown = odtToMarkdown(odt());
    expect(markdown).toContain("# Titolo & sottotitolo");
    expect(markdown).toContain("Primo paragrafo.");
    expect(markdown).toContain("Secondo  paragrafo con a capo\nqui.");
    expect(markdown).toContain("## Sezione");
  });

  it("converte ODT in Markdown e in testo", async () => {
    const source = path.join(dir, "verbale.odt");
    await fs.writeFile(source, odt());

    const mdTarget = path.join(dir, "verbale.md");
    await documentEngine.run({ source, target: mdTarget, from: "odt", to: "md", options: {} });
    expect(await fs.readFile(mdTarget, "utf8")).toContain("# Titolo & sottotitolo");

    const txtTarget = path.join(dir, "verbale.txt");
    await documentEngine.run({ source, target: txtTarget, from: "odt", to: "txt", options: {} });
    expect(await fs.readFile(txtTarget, "utf8")).toContain("Primo paragrafo.");
  });

  it("un ODT senza content.xml lo dice", () => {
    expect(() => odtToMarkdown(zipStored({ "mimetype": "text/plain" }))).toThrow(/content\.xml/);
  });
});
