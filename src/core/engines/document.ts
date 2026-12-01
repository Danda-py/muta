import fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import path from "node:path";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import PDFDocument from "pdfkit";
import mammothImport from "mammoth";
import type { Engine, RunInput, RunResult } from "../types.js";
import { readOdt } from "../odt.js";
import { ENGINE_CATALOG } from "./catalog.js";

const meta = ENGINE_CATALOG.document;

interface MammothLib {
  convertToMarkdown(input: { path: string }): Promise<{ value: string; messages: unknown[] }>;
  extractRawText(input: { path: string }): Promise<{ value: string; messages: unknown[] }>;
}

const mammoth = mammothImport as unknown as MammothLib;

/**
 * Documenti e testi: PDF, DOCX, Markdown, testo semplice.
 *
 * Tutto in JavaScript puro (pdfkit, docx, mammoth, unpdf): nessun binario di
 * sistema, quindi i tre OS si comportano allo stesso modo e l'utente non deve
 * installare niente. Le conversioni passano dal Markdown come formato ponte,
 * così ogni coppia ha una sola implementazione da mantenere.
 *
 * Ciò che non sopravvive (immagini, tabelle complesse, impaginazione) è
 * dichiarato in `costOf`/`noteOf`, e la UI lo mostra prima di convertire.
 */

type Block =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "code"; text: string }
  | { type: "quote"; text: string }
  | { type: "rule" };

export const documentEngine: Engine = {
  id: meta.id,
  label: meta.label,
  input: meta.input,
  output: meta.output,
  cost: 1,

  costOf(from, to) {
    if (to === "txt") return from === "md" ? 1 : 2;
    if (to === "md") return from === "docx" ? 1 : from === "pdf" ? 2 : 0;
    if (to === "docx") return from === "pdf" ? 2 : from === "md" ? 1 : 0;
    if (to === "pdf") return from === "docx" ? 2 : from === "md" ? 1 : 0;
    return 1;
  },

  noteOf(from, to) {
    if (from === "odt") return "tabelle e immagini non vengono importate";
    if (to === "txt") {
      if (from === "md") return "perdi titoli, link ed elenchi";
      if (from === "docx") return "perdi formattazione, tabelle e immagini";
      if (from === "pdf") return "perdi impaginazione, tabelle e immagini";
    }
    if (to === "md") {
      if (from === "docx") return "tabelle e immagini non vengono importate";
      if (from === "pdf") return "perdi impaginazione, tabelle e immagini";
    }
    if (to === "docx") {
      if (from === "md") return "immagini e tabelle markdown non vengono importate";
      if (from === "pdf") return "ricostruito dal solo testo: niente impaginazione";
    }
    if (to === "pdf") {
      if (from === "md") return "impaginazione semplice, senza immagini";
      if (from === "docx") return "ricostruito dal testo: tabelle e immagini escluse";
    }
    return undefined;
  },

  available() {
    return true;
  },

  async run(input: RunInput): Promise<RunResult> {
    if (input.signal?.aborted) throw new Error("annullato");

    const warnings: string[] = [];
    const title = path.basename(input.source, path.extname(input.source));
    input.onProgress?.(0.1);

    let bytes: number;

    if (input.to === "pdf") {
      const blocks = await blocksFrom(input, warnings);
      bytes = await writePdf(blocks, input.target, title, warnings);
    } else if (input.to === "docx") {
      const blocks = await blocksFrom(input, warnings);
      bytes = await writeDocx(blocks, input.target, title);
    } else if (input.to === "md") {
      bytes = await writeText(input, await toMarkdown(input));
    } else if (input.to === "txt") {
      bytes = await writeText(input, await toPlainText(input, warnings));
    } else {
      throw new Error(`il motore documenti non produce ${input.to}`);
    }

    input.onProgress?.(1);
    return { bytes, warnings };
  },
};

/* ---------------------------------------------------------------- sorgenti */

/**
 * Ogni sorgente viene ridotta a blocchi. DOCX e PDF non hanno una struttura
 * comune da leggere, quindi passano dal loro testo: è una ricostruzione, e
 * `costOf`/`noteOf` la dichiarano per quello che è.
 */
async function blocksFrom(input: RunInput, warnings: string[]): Promise<Block[]> {
  if (input.from === "md" || input.from === "txt") {
    // Il testo semplice passa dallo stesso parser: paragrafi separati da riga
    // vuota, e in più titoli/elenchi se l'autore li ha scritti in markdown.
    const text = (await fs.readFile(input.source, "utf8")).replace(/\r\n/g, "\n");
    return parseMarkdown(text, warnings);
  }
  if (input.from === "pdf") {
    const text = await pdfText(input.source);
    warnings.push("ricostruito dal testo estratto dal PDF");
    return parseMarkdown(normalizeText(text), warnings);
  }
  if (input.from === "docx") {
    const markdown = await toMarkdown(input);
    return parseMarkdown(markdown, warnings);
  }
  if (input.from === "odt") {
    warnings.push("ODT letto come testo: tabelle, immagini e stili non vengono importati");
    return parseMarkdown(await readOdt(input.source), warnings);
  }
  throw new Error(`il motore documenti non impagina ${input.from}`);
}

async function toMarkdown(input: RunInput): Promise<string> {
  if (input.from === "txt") {
    const text = (await fs.readFile(input.source, "utf8")).replace(/\r\n/g, "\n").trim();
    if (!text) return "";
    return `${text}\n`;
  }
  if (input.from === "docx") {
    // mammoth espone convertToMarkdown a runtime ma i suoi tipi non lo
    // dichiarano: la forma è quella di `convert`, con l'HTML già ridotto.
    const result = await mammoth.convertToMarkdown({ path: input.source });
    return stripEmbeddedImages(result.value);
  }
  if (input.from === "pdf") {
    return normalizeText(await pdfText(input.source));
  }
  if (input.from === "odt") {
    return await readOdt(input.source);
  }
  throw new Error(`il motore documenti non legge ${input.from}`);
}

async function pdfText(source: string): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const data = new Uint8Array(await fs.readFile(source));
  const pdf = await getDocumentProxy(data);
  const { text } = await extractText(pdf, { mergePages: true });
  return text;
}

async function toPlainText(input: RunInput, warnings: string[]): Promise<string> {
  if (input.from === "pdf") {
    const text = await pdfText(input.source);
    warnings.push("estrazione testo: tabelle e colonne possono mescolarsi");
    return normalizeText(text);
  }
  if (input.from === "docx") {
    const result = await mammoth.extractRawText({ path: input.source });
    return normalizeText(result.value);
  }
  if (input.from === "md") {
    const markdown = await fs.readFile(input.source, "utf8");
    return blocksToText(parseMarkdown(markdown, warnings));
  }
  if (input.from === "odt") {
    return blocksToText(parseMarkdown(await readOdt(input.source), warnings));
  }
  throw new Error(`il motore documenti non legge ${input.from}`);
}

async function writeText(input: RunInput, text: string): Promise<number> {
  const body = text.endsWith("\n") ? text : `${text}\n`;
  await fs.writeFile(input.target, body, "utf8");
  return Buffer.byteLength(body);
}

/* -------------------------------------------------------------- markdown */

/** Parser a blocchi: copre ciò che serve a un documento, senza dipendenze. */
export function parseMarkdown(source: string, warnings: string[] = []): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let sawTable = false;

  const flush = () => {
    if (paragraph.length === 0) return;
    blocks.push({ type: "paragraph", text: paragraph.join(" ").trim() });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (/^\s*```/.test(line)) {
      flush();
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      blocks.push({ type: "code", text: body.join("\n") });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2].trim() });
      continue;
    }

    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      flush();
      blocks.push({ type: "rule" });
      continue;
    }

    const bullet = /^\s*([-*+])\s+(.*)$/.exec(line);
    const numbered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flush();
      const ordered = Boolean(numbered);
      const items: string[] = [];
      const test = (candidate: string) =>
        ordered ? /^\s*(\d+)[.)]\s+(.*)$/.exec(candidate) : /^\s*([-*+])\s+(.*)$/.exec(candidate);
      let match = test(line);
      let index = i;
      while (match) {
        items.push(match[2].trim());
        index += 1;
        match = index < lines.length ? test(lines[index]) : null;
      }
      i = index - 1;
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      flush();
      const quoted: string[] = [];
      let index = i;
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quoted.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }
      i = index - 1;
      blocks.push({ type: "quote", text: quoted.join(" ").trim() });
      continue;
    }

    // Le tabelle markdown richiedono una resa a griglia che nessuno dei due
    // formati di uscita garantisce: il testo delle celle va perso in modo
    // silenzioso, quindi lo dichiariamo.
    if (/^\s*\|.*\|\s*$/.test(line) && !sawTable) {
      sawTable = true;
      warnings.push("tabelle markdown rese come testo, senza griglia");
    }

    if (line.trim() === "") flush();
    else paragraph.push(line.trim());
  }

  flush();
  return blocks;
}

function blocksToText(blocks: Block[]): string {
  const out: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "heading":
        out.push(plain(block.text), "");
        break;
      case "paragraph":
        out.push(plain(block.text), "");
        break;
      case "list":
        block.items.forEach((item, index) => {
          out.push(`${block.ordered ? `${index + 1}.` : "-"} ${plain(item)}`);
        });
        out.push("");
        break;
      case "code":
        out.push(block.text, "");
        break;
      case "quote":
        out.push(`"${plain(block.text)}"`, "");
        break;
      case "rule":
        out.push("", "---", "");
        break;
    }
  }
  return normalizeText(out.join("\n"));
}

/** Toglie la sintassi inline, lasciando il testo leggibile. */
function plain(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeText(text: string): string {
  return `${text
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]+$/gm, "")
    .trim()}\n`;
}

/** Le immagini DOCX arrivano come data URI: nel markdown diventano rumore. */
function stripEmbeddedImages(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\(data:[^)]*\)/g, "![immagine](non-importata)")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "![immagine](non-importata)");
}

/* -------------------------------------------------------------------- pdf */

const PDF_MAP: Record<string, string> = {
  "\u2014": "--",
  "\u2013": "-",
  "\u2018": "'",
  "\u2019": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u2026": "...",
  "\u00a0": " ",
  "\u2022": "-",
  "\u2192": "->",
};

/** I font standard del PDF coprono Latin-1: il resto non è rappresentabile. */
function pdfSafe(text: string): { text: string; dropped: boolean } {
  let dropped = false;
  const out = [...text]
    .map((char) => {
      if (char === "\n" || char === "\t") return char;
      if (PDF_MAP[char]) return PDF_MAP[char];
      const code = char.codePointAt(0) ?? 0;
      if (code >= 0x20 && code <= 0xff) return char;
      dropped = true;
      return "?";
    })
    .join("");
  return { text: out, dropped };
}

async function writePdf(
  blocks: Block[],
  target: string,
  title: string,
  warnings: string[],
): Promise<number> {
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 56, bottom: 56, left: 56, right: 56 },
    info: { Title: title, Creator: "MUTA" },
  });
  const stream = createWriteStream(target);
  const finished = new Promise<void>((resolve, reject) => {
    stream.on("finish", () => resolve());
    stream.on("error", reject);
    doc.on("error", reject);
  });
  doc.pipe(stream);

  let dropped = false;
  const safe = (text: string): string => {
    const result = pdfSafe(text);
    if (result.dropped) dropped = true;
    return result.text;
  };

  doc.font("Helvetica").fontSize(11);
  for (const block of blocks) {
    switch (block.type) {
      case "heading": {
        const size = block.level === 1 ? 20 : block.level === 2 ? 15 : 12.5;
        doc.moveDown(block.level === 1 ? 0.6 : 0.5);
        doc.font("Helvetica-Bold").fontSize(size).text(safe(plain(block.text)), { lineGap: 2 });
        doc.font("Helvetica").fontSize(11).moveDown(0.3);
        break;
      }
      case "paragraph":
        doc.fontSize(11).text(safe(plain(block.text)), { lineGap: 3 });
        doc.moveDown(0.7);
        break;
      case "list":
        block.items.forEach((item, index) => {
          doc.fontSize(11).text(`${block.ordered ? `${index + 1}.` : "-"}  ${safe(plain(item))}`, {
            indent: 14,
            lineGap: 2,
          });
        });
        doc.moveDown(0.5);
        break;
      case "code":
        doc.font("Courier").fontSize(9).text(safe(block.text), { indent: 8 });
        doc.font("Helvetica").fontSize(11).moveDown(0.7);
        break;
      case "quote":
        doc.font("Helvetica-Oblique").fontSize(11).text(safe(plain(block.text)), {
          indent: 18,
          lineGap: 3,
        });
        doc.font("Helvetica").fontSize(11).moveDown(0.6);
        break;
      case "rule": {
        const y = doc.y + 4;
        doc.moveTo(56, y).lineTo(doc.page.width - 56, y).strokeColor("#c8c8c8").stroke();
        doc.moveDown(0.9);
        break;
      }
    }
  }

  if (dropped) warnings.push("i caratteri non latini non sono rappresentabili nel PDF");
  doc.end();
  await finished;
  return (await fs.stat(target)).size;
}

/* ------------------------------------------------------------------- docx */

const HEADINGS: Record<number, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
  4: HeadingLevel.HEADING_4,
  5: HeadingLevel.HEADING_5,
  6: HeadingLevel.HEADING_6,
};

/** Grassetto, corsivo, codice e link sopravvivono nel DOCX. */
export function inlineRuns(text: string): TextRun[] {
  const runs: TextRun[] = [];
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|_[^_]+_|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let cursor = 0;

  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > cursor) runs.push(new TextRun(text.slice(cursor, start)));
    const token = match[0];

    if (token.startsWith("**") || token.startsWith("__")) {
      runs.push(new TextRun({ text: token.slice(2, -2), bold: true }));
    } else if (token.startsWith("`")) {
      runs.push(new TextRun({ text: token.slice(1, -1), font: "Courier New" }));
    } else if (token.startsWith("[")) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      runs.push(
        new TextRun({
          text: link?.[1] ?? token,
          color: "1F5FBF",
          underline: {},
        }),
      );
    } else {
      runs.push(new TextRun({ text: token.slice(1, -1), italics: true }));
    }
    cursor = start + token.length;
  }

  if (cursor < text.length) runs.push(new TextRun(text.slice(cursor)));
  return runs;
}

async function writeDocx(blocks: Block[], target: string, title: string): Promise<number> {
  const children: Paragraph[] = [];

  for (const block of blocks) {
    switch (block.type) {
      case "heading":
        children.push(
          new Paragraph({
            heading: HEADINGS[Math.min(6, Math.max(1, block.level))],
            spacing: { before: 240, after: 120 },
            children: inlineRuns(block.text),
          }),
        );
        break;
      case "paragraph":
        children.push(
          new Paragraph({ spacing: { after: 140 }, children: inlineRuns(block.text) }),
        );
        break;
      case "list":
        block.items.forEach((item, index) => {
          children.push(
            new Paragraph({
              ...(block.ordered
                ? { children: [new TextRun(`${index + 1}. `), ...inlineRuns(item)] }
                : { bullet: { level: 0 }, children: inlineRuns(item) }),
              spacing: { after: 60 },
            }),
          );
        });
        break;
      case "code":
        block.text.split("\n").forEach((line, index, all) => {
          children.push(
            new Paragraph({
              spacing: { after: index === all.length - 1 ? 160 : 0 },
              children: [new TextRun({ text: line, font: "Courier New", size: 18 })],
            }),
          );
        });
        break;
      case "quote":
        children.push(
          new Paragraph({
            spacing: { after: 140 },
            indent: { left: 360 },
            children: [new TextRun({ text: plain(block.text), italics: true })],
          }),
        );
        break;
      case "rule":
        children.push(
          new Paragraph({
            spacing: { after: 160 },
            border: { bottom: { style: "single", size: 6, color: "C8C8C8", space: 1 } },
            children: [],
          }),
        );
        break;
    }
  }

  const document = new Document({
    creator: "MUTA",
    title,
    sections: [{ properties: {}, children }],
  });
  const buffer = await Packer.toBuffer(document);
  await fs.writeFile(target, buffer);
  return buffer.byteLength;
}
