import fs from "node:fs/promises";
import path from "node:path";
import PDFDocument from "pdfkit";
import { ensureDir, publish, reserveOutput, tempPathFor } from "./output.js";
import { parseXml } from "./xml.js";
import { readZip } from "./zip.js";

/**
 * Fogli di calcolo: XLSX e ODS sono archivi ZIP con XML dentro, quindi bastano
 * il lettore ZIP e il parser XML già in casa — nessuna dipendenza di sistema e
 * nessun Office richiesto. Esporta CSV/TSV (primo foglio), JSON (tutti i fogli)
 * e PDF (tutte le tabelle, una pagina per foglio).
 */

export type SheetTarget = "csv" | "tsv" | "json" | "pdf";

export interface Sheet {
  name: string;
  rows: string[][];
}

export interface Workbook {
  sheets: Sheet[];
}

// XLSM (con macro) e XLTX (modello) sono ZIP con lo stesso XML di XLSX: il
// lettore è lo stesso, cambia solo l'estensione. XLS è binario e resta fuori.
export const SHEET_SOURCE = ["xlsx", "xlsm", "xltx", "ods"] as const;

type Node = Record<string, unknown>;

const listOf = (value: unknown): unknown[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

const nodeOf = (value: unknown): Node | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Node) : undefined;

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";

const entry = (entries: Map<string, Buffer>, name: string): string | undefined =>
  entries.get(name)?.toString("utf8");

export function readWorkbook(bytes: Buffer, kind: string): Workbook {
  const entries = readZip(bytes);
  const workbook = kind === "ods" ? readOds(entries) : readXlsx(entries);
  if (workbook.sheets.length === 0) throw new Error("il foglio non contiene nessun foglio di lavoro");
  if (workbook.sheets.every((sheet) => sheet.rows.length === 0)) {
    throw new Error("il foglio è vuoto: niente da esportare");
  }
  return workbook;
}

function readXlsx(entries: Map<string, Buffer>): Workbook {
  const workbookXml = entry(entries, "xl/workbook.xml");
  if (!workbookXml) throw new Error("XLSX non valido: manca xl/workbook.xml");
  const book = nodeOf(nodeOf(parseXml(workbookXml))?.workbook) ?? nodeOf(parseXml(workbookXml));
  // parseXml restituisce il contenuto della radice, non la radice stessa:
  // qui la mappa è già `{ Relationship: [...] }`.
  const relationsXml = entry(entries, "xl/_rels/workbook.xml.rels");
  const relRoot = relationsXml ? nodeOf(parseXml(relationsXml)) : undefined;
  const targets = new Map<string, string>();
  for (const value of listOf(relRoot?.Relationship)) {
    const relation = nodeOf(value);
    if (!relation) continue;
    targets.set(String(relation["@Id"] ?? ""), String(relation["@Target"] ?? ""));
  }

  const strings = sharedStrings(entries);
  const sheets: Sheet[] = [];
  for (const value of listOf(nodeOf(book?.sheets)?.sheet)) {
    const sheet = nodeOf(value);
    if (!sheet) continue;
    const name = String(sheet["@name"] ?? `Foglio ${sheets.length + 1}`);
    const raw = targets.get(String(sheet["@r:id"] ?? "")) ?? "";
    const file = raw.replace(/^\/?/, "").startsWith("xl/") ? raw.replace(/^\//, "") : `xl/${raw.replace(/^\//, "")}`;
    const xml = entry(entries, file);
    if (!xml) throw new Error(`XLSX non valido: manca il foglio ${name} (${file})`);
    sheets.push({ name, rows: readSheetXml(xml, strings) });
  }
  return { sheets };
}

function sharedStrings(entries: Map<string, Buffer>): string[] {
  const xml = entry(entries, "xl/sharedStrings.xml");
  if (!xml) return [];
  const root = nodeOf(parseXml(xml));
  const pool = nodeOf(root?.sst) ?? root;
  return listOf(pool?.si).map((value) => {
    const item = nodeOf(value);
    // `<si><t>ciao</t></si>` arriva già come stringa; i run formattati
    // (`<si><r><t>a</t></r><r><t>b</t></r></si>`) vanno concatenati.
    if (!item || typeof value === "string") return textOf(value);
    if (typeof item.t === "string") return item.t;
    return listOf(item.r)
      .map((run) => textOf(nodeOf(run)?.t))
      .join("");
  });
}

function columnOf(reference: string): number {
  const letters = /^([A-Z]+)/.exec(reference)?.[1] ?? "";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return Math.max(0, index - 1);
}

function readSheetXml(xml: string, strings: string[]): string[][] {
  const root = nodeOf(parseXml(xml));
  const worksheet = nodeOf(root?.worksheet) ?? root;
  const rows: string[][] = [];

  for (const value of listOf(nodeOf(worksheet?.sheetData)?.row)) {
    const row = nodeOf(value);
    if (!row) continue;
    const cells: string[] = [];
    for (const cellValue of listOf(row.c)) {
      const cell = nodeOf(cellValue);
      if (!cell) continue;
      const type = String(cell["@t"] ?? "");
      const index = columnOf(typeof cell["@r"] === "string" ? cell["@r"] : "");
      let value = "";
      if (type === "s") value = strings[Number(textOf(cell.v))] ?? "";
      else if (type === "inlineStr") value = textOf(nodeOf(cell.is)?.t ?? cell.is);
      else if (type === "b") value = textOf(cell.v) === "1" ? "VERO" : "FALSO";
      else value = textOf(cell.v);
      while (cells.length < index) cells.push("");
      cells[index] = value;
    }
    while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
    if (cells.length > 0) rows.push(cells);
  }

  return rows;
}

function readOds(entries: Map<string, Buffer>): Workbook {
  const xml = entry(entries, "content.xml");
  if (!xml) throw new Error("ODS non valido: manca content.xml");
  const root = nodeOf(parseXml(xml));
  const document = nodeOf(root?.["office:document-content"]) ?? root;
  const spreadsheet = nodeOf(nodeOf(document?.["office:body"])?.["office:spreadsheet"]);
  const sheets: Sheet[] = [];

  for (const value of listOf(spreadsheet?.["table:table"])) {
    const table = nodeOf(value);
    if (!table) continue;
    const name = String(table["@table:name"] ?? `Foglio ${sheets.length + 1}`);
    const rows: string[][] = [];

    for (const rowValue of listOf(table["table:table-row"])) {
      const row = nodeOf(rowValue);
      if (!row) continue;
      const cells: string[] = [];
      for (const cellValue of listOf(row["table:table-cell"])) {
        const cell = nodeOf(cellValue);
        if (!cell) continue;
        const repeated = Math.min(Math.max(Number(cell["@table:number-columns-repeated"] ?? 1) || 1, 1), 256);
        const text = flattenText(listOf(cell["text:p"]).map((part) => textOf(part) || textOf(nodeOf(part)?.["#text"])).join(" "));
        for (let index = 0; index < repeated; index += 1) cells.push(text);
      }
      while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
      if (cells.length === 0) continue;
      const repeatedRows = Math.min(Math.max(Number(row["@table:number-rows-repeated"] ?? 1) || 1, 1), 64);
      for (let index = 0; index < repeatedRows; index += 1) rows.push([...cells]);
    }

    sheets.push({ name, rows });
  }

  return { sheets };
}

function flattenText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(flattenText).join("");
  if (value && typeof value === "object") {
    return Object.entries(value as Node)
      .filter(([key]) => !key.startsWith("@"))
      .map(([, child]) => flattenText(child))
      .join("");
  }
  return "";
}

export function workbookToCsv(workbook: Workbook, separator = ","): string {
  const rows = workbook.sheets[0]?.rows ?? [];
  return `${rows.map((row) => row.map((cell) => quote(cell, separator)).join(separator)).join("\n")}\n`;
}

export function workbookToJson(workbook: Workbook): string {
  const value: Record<string, string[][]> = {};
  for (const sheet of workbook.sheets) value[sheet.name] = sheet.rows;
  return `${JSON.stringify(value, null, 2)}\n`;
}

function quote(cell: string, separator: string): string {
  if (cell.includes('"') || cell.includes("\n") || cell.includes("\r") || cell.includes(separator)) {
    return `"${cell.replace(/"/g, '""')}"`;
  }
  return cell;
}

export async function workbookToPdf(workbook: Workbook, target: string): Promise<void> {
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 36 });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<void>((resolve, reject) => {
    doc.on("end", () => resolve());
    doc.on("error", reject);
  });

  const usable = doc.page.width - doc.page.margins.left - doc.page.margins.right;

  workbook.sheets.forEach((sheet, sheetIndex) => {
    if (sheetIndex > 0) doc.addPage();
    doc.font("Helvetica-Bold").fontSize(13).fillColor("#141210").text(sheet.name);
    doc.moveDown(0.4);

    if (sheet.rows.length === 0) {
      doc.font("Helvetica").fontSize(9).fillColor("#666").text("foglio vuoto");
      return;
    }

    const columns = Math.min(12, Math.max(...sheet.rows.map((row) => row.length)));
    const weights = new Array<number>(columns).fill(0);
    for (const row of sheet.rows) {
      for (let index = 0; index < columns; index += 1) {
        weights[index] = Math.max(weights[index], (row[index] ?? "").length);
      }
    }
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;
    let widths = weights.map((weight) => Math.max(52, (weight / totalWeight) * usable));
    const scale = usable / widths.reduce((sum, width) => sum + width, 0);
    widths = widths.map((width) => width * scale);

    const rowHeight = 15;
    let y = doc.y;

    for (const row of sheet.rows) {
      if (y > doc.page.height - doc.page.margins.bottom - rowHeight) {
        doc.addPage();
        y = doc.page.margins.top;
      }
      let x = doc.page.margins.left;
      const clipped = row.slice(0, columns);
      clipped.forEach((cell, index) => {
        doc
          .font(index === 0 ? "Helvetica-Bold" : "Helvetica")
          .fontSize(7.5)
          .fillColor("#141210")
          .text(cell, x + 2, y + 3, { width: widths[index] - 4, height: rowHeight - 4, ellipsis: true });
        x += widths[index];
      });
      // riga sottile di separazione: resta leggibile anche stampata
      doc
        .moveTo(doc.page.margins.left, y + rowHeight)
        .lineTo(doc.page.margins.left + usable, y + rowHeight)
        .lineWidth(0.3)
        .strokeColor("#d8d2c9")
        .stroke();
      y += rowHeight;
    }
  });

  doc.end();
  await finished;

  const temp = await tempPathFor(target);
  try {
    await fs.writeFile(temp, Buffer.concat(chunks));
    await publish(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}

export async function exportSheet(
  source: string,
  target: SheetTarget,
  outDir?: string,
): Promise<string> {
  const kind = path.extname(source).slice(1).toLowerCase();
  if (!(SHEET_SOURCE as readonly string[]).includes(kind)) {
    throw new Error(
      `fogli di calcolo: ${kind || "estensione sconosciuta"} non supportato (${SHEET_SOURCE.join(", ")})`,
    );
  }

  const workbook = readWorkbook(await fs.readFile(source), kind);
  const dir = outDir ? path.resolve(outDir) : path.dirname(path.resolve(source));
  await ensureDir(dir);
  const allocation = await reserveOutput(dir, path.parse(source).name, target);

  if (target === "pdf") {
    await workbookToPdf(workbook, allocation.path);
    return allocation.path;
  }

  const text = target === "json" ? workbookToJson(workbook) : workbookToCsv(workbook, target === "tsv" ? "\t" : ",");
  const temp = await tempPathFor(allocation.path);
  try {
    await fs.writeFile(temp, text, "utf8");
    await publish(temp, allocation.path);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
  return allocation.path;
}
