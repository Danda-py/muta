import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { convertFile, resolveTarget } from "../src/core/convert.js";
import { documentEngine } from "../src/core/engines/document.js";
import { loadEngines } from "../src/core/engines/index.js";
import { formatOf } from "../src/core/formats.js";
import { planRoute } from "../src/core/planner.js";

let dir: string;

const MARKDOWN = `# Rapporto MUTA

Primo paragrafo con **grassetto** e un [link](https://example.com).

## Elenco

- primo punto
- secondo punto

1. passo uno
2. passo due

> una citazione

\`\`\`
const x = 1;
\`\`\`
`;

async function write(name: string, body: string): Promise<string> {
  const file = path.join(dir, name);
  await fs.writeFile(file, body, "utf8");
  return file;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-doc-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("catalogo", () => {
  it("conosce DOCX come documento", () => {
    expect(formatOf("verbale.docx")?.id).toBe("docx");
    expect(formatOf("verbale.docx")?.category).toBe("document");
  });

  it("il motore documenti è nel set di default e sempre disponibile", async () => {
    expect((await loadEngines()).map((engine) => engine.id)).toContain("document");
    expect(await documentEngine.available()).toBe(true);
  });
});

describe("markdown in uscita", () => {
  it("md → txt toglie la sintassi e tiene il testo", async () => {
    const source = await write("nota.md", MARKDOWN);
    const result = await convertFile({ source, to: "txt" });
    const text = await fs.readFile(result.output, "utf8");

    expect(text).toContain("Rapporto MUTA");
    expect(text).toContain("Primo paragrafo con grassetto");
    expect(text).toContain("- primo punto");
    expect(text).not.toContain("**");
    expect(text).not.toContain("](");
    expect(result.route.warnings.join(" ")).toMatch(/perdi titoli/);
  });

  it("txt → md resta testo, senza perdite dichiarate", async () => {
    const source = await write("nota.txt", "riga uno\nriga due\n");
    const result = await convertFile({ source, to: "md" });
    expect(await fs.readFile(result.output, "utf8")).toBe("riga uno\nriga due\n");
    expect(result.route.steps[0].cost).toBe(0);
  });
});

describe("PDF", () => {
  it("produce un PDF vero da markdown", async () => {
    const source = await write("nota.md", MARKDOWN);
    const result = await convertFile({ source, to: "pdf" });
    const bytes = await fs.readFile(result.output);

    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(bytes.byteLength).toBeGreaterThan(800);
    expect(result.route.warnings.join(" ")).toMatch(/impaginazione semplice/);
  });

  it("legge il testo di un PDF e lo restituisce in txt", async () => {
    const source = await write("nota.md", MARKDOWN);
    const pdf = await convertFile({ source, to: "pdf" });
    const text = await convertFile({ source: pdf.output, to: "txt" });
    const body = await fs.readFile(text.output, "utf8");

    expect(body).toContain("Rapporto MUTA");
    expect(body).toContain("Primo paragrafo");
    expect(text.route.warnings.join(" ")).toMatch(/perdi impaginazione/);
  });

  it("dichiara quando i caratteri non latini non sono rappresentabili", async () => {
    const source = await write("nota.md", "# Привет\n\nΜια γραμμή\n");
    const result = await convertFile({ source, to: "pdf" });
    expect(result.warnings.join(" ")).toMatch(/non latini/);
  });
});

describe("DOCX", () => {
  it("produce un DOCX valido (zip) da markdown", async () => {
    const source = await write("nota.md", MARKDOWN);
    const result = await convertFile({ source, to: "docx" });
    const bytes = await fs.readFile(result.output);

    expect(bytes.subarray(0, 2).toString("latin1")).toBe("PK");
    expect(bytes.byteLength).toBeGreaterThan(1000);
  });

  it("DOCX → md conserva titoli ed elenchi", async () => {
    const source = await write("nota.md", MARKDOWN);
    const docx = await convertFile({ source, to: "docx" });
    const md = await convertFile({ source: docx.output, to: "md" });
    const body = await fs.readFile(md.output, "utf8");

    expect(body).toContain("Rapporto MUTA");
    expect(body).toContain("primo punto");
    expect(md.route.warnings.join(" ")).toMatch(/tabelle e immagini/);
  });

  it("DOCX → txt estrae il testo senza formattazione", async () => {
    const source = await write("nota.md", MARKDOWN);
    const docx = await convertFile({ source, to: "docx" });
    const txt = await convertFile({ source: docx.output, to: "txt" });
    const body = await fs.readFile(txt.output, "utf8");

    expect(body).toContain("Rapporto MUTA");
    expect(body).toContain("primo punto");
    expect(txt.route.steps[0].cost).toBe(2);
  });

  it("DOCX → PDF ricostruisce dal testo e lo dichiara", async () => {
    const source = await write("nota.md", MARKDOWN);
    const docx = await convertFile({ source, to: "docx" });
    const pdf = await convertFile({ source: docx.output, to: "pdf" });
    const bytes = await fs.readFile(pdf.output);

    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(pdf.route.steps).toHaveLength(1);
    expect(pdf.route.steps[0].cost).toBe(2);
    expect(pdf.route.warnings.join(" ")).toMatch(/tabelle e immagini/);
  });

  it("il DOCX di partenza non viene mai toccato", async () => {
    const source = await write("nota.md", MARKDOWN);
    const docx = await convertFile({ source, to: "docx" });
    const before = await fs.stat(docx.output);
    await convertFile({ source: docx.output, to: "txt" });
    const after = await fs.stat(docx.output);
    expect(after.size).toBe(before.size);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });
});

describe("rotte e intenti sui documenti", () => {
  it("l'intento stampa manda i documenti in PDF", () => {
    expect(resolveTarget("document", { intent: "print" }).target).toBe("pdf");
  });

  it("l'intento ufficio produce DOCX", () => {
    expect(resolveTarget("document", { intent: "ufficio" }).target).toBe("docx");
  });

  it("docx → pdf costa come una ricostruzione, non come una copia", async () => {
    const route = await planRoute(await loadEngines(), "docx", "pdf");
    expect(route?.steps).toHaveLength(1);
    expect(route?.lossless).toBe(false);
    expect(route?.cost).toBe(2);
  });

  it("pdf → docx è dichiarato come ricostruzione dal testo", async () => {
    const route = await planRoute(await loadEngines(), "pdf", "docx");
    expect(route?.steps).toHaveLength(1);
    expect(route?.warnings.join(" ")).toMatch(/niente impaginazione/);
  });

  it("un formato non raggiungibile resta senza rotta", async () => {
    expect(await planRoute(await loadEngines(), "pdf", "mp4")).toBeNull();
  });
});
