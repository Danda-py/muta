import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exportSheet, readWorkbook, workbookToCsv, workbookToJson } from "../src/core/sheets.js";
import { readZip } from "../src/core/zip.js";

let dir: string;

/**
 * ZIP "stored" scritto a mano: serve a costruire i file di prova senza
 * dipendere da `zip` di sistema, che non c'è su Windows.
 */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    const nameBytes = Buffer.from(name, "utf8");

    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(local, 30);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);

    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centrals.reduce((sum, buffer) => sum + buffer.length, 0), 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, ...centrals, end]);
}

const XLSX = zip({
  "xl/workbook.xml": `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
    <sheets><sheet name="Vendite" sheetId="1" r:id="rId1"/><sheet name="Note" sheetId="2" r:id="rId2"/></sheets>
  </workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships>
    <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
    <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
  </Relationships>`,
  "xl/sharedStrings.xml": `<sst><si><t>Prodotto</t></si><si><t>Pezzi</t></si><si><t>Mela, rossa</t></si><si><t>Pera</t></si></sst>`,
  "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
    <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>12</v></c></row>
    <row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>7</v></c></row>
  </sheetData></worksheet>`,
  "xl/worksheets/sheet2.xml": `<worksheet><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Nota</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>riga due</t></is></c></row>
  </sheetData></worksheet>`,
});

const ODS = zip({
  "content.xml": `<office:document-content>
    <office:body><office:spreadsheet>
      <table:table table:name="Dati">
        <table:table-row>
          <table:table-cell><text:p>Nome</text:p></table:table-cell>
          <table:table-cell table:number-columns-repeated="2"><text:p>Valore</text:p></table:table-cell>
          <table:table-cell><text:p>Extra</text:p></table:table-cell>
        </table:table-row>
        <table:table-row>
          <table:table-cell><text:p>Alfa</text:p></table:table-cell>
          <table:table-cell office:value-type="float" office:value="3"><text:p>3</text:p></table:table-cell>
          <table:table-cell><text:p>4</text:p></table:table-cell>
          <table:table-cell><text:p>fine</text:p></table:table-cell>
        </table:table-row>
      </table:table>
    </office:spreadsheet></office:body>
  </office:document-content>`,
});

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-sheets-"));
});

afterEach(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("zip", () => {
  it("legge le voci di un archivio senza compressione", () => {
    const entries = readZip(XLSX);
    expect(entries.get("xl/workbook.xml")?.toString("utf8")).toContain("Vendite");
  });

  it("rifiuta un file che non è uno ZIP", () => {
    expect(() => readZip(Buffer.from("non sono uno zip"))).toThrow(/ZIP/);
  });
});

describe("XLSX", () => {
  it("legge XLSM e XLTX con lo stesso lettore", () => {
    const expected = workbookToCsv(readWorkbook(XLSX, "xlsx"));
    expect(workbookToCsv(readWorkbook(XLSX, "xlsm"))).toBe(expected);
    expect(workbookToCsv(readWorkbook(XLSX, "xltx"))).toBe(expected);
  });

  it("legge tutti i fogli con stringhe condivise e inline", () => {
    const workbook = readWorkbook(XLSX, "xlsx");
    expect(workbook.sheets.map((sheet) => sheet.name)).toEqual(["Vendite", "Note"]);
    expect(workbook.sheets[0].rows).toEqual([
      ["Prodotto", "Pezzi"],
      ["Mela, rossa", "12"],
      ["Pera", "7"],
    ]);
    expect(workbook.sheets[1].rows).toEqual([["Nota"], ["riga due"]]);
  });

  it("scrive CSV con le virgolette solo dove servono", () => {
    const csv = workbookToCsv(readWorkbook(XLSX, "xlsx"));
    expect(csv).toBe('Prodotto,Pezzi\n"Mela, rossa",12\nPera,7\n');
  });

  it("scrive JSON con un foglio per chiave", () => {
    const json = JSON.parse(workbookToJson(readWorkbook(XLSX, "xlsx")));
    expect(json.Vendite[2]).toEqual(["Pera", "7"]);
    expect(json.Note[0]).toEqual(["Nota"]);
  });
});

describe("ODS", () => {
  it("espande le colonne ripetute e i nomi dei fogli", () => {
    const workbook = readWorkbook(ODS, "ods");
    expect(workbook.sheets[0].name).toBe("Dati");
    expect(workbook.sheets[0].rows[0]).toEqual(["Nome", "Valore", "Valore", "Extra"]);
    expect(workbook.sheets[0].rows[1]).toEqual(["Alfa", "3", "4", "fine"]);
  });
});

describe("esportazione su file", () => {
  it("scrive CSV accanto all'originale senza sovrascrivere", async () => {
    const source = path.join(dir, "vendite.xlsx");
    await fs.writeFile(source, XLSX);

    const first = await exportSheet(source, "csv");
    const second = await exportSheet(source, "csv");

    expect(path.basename(first)).toBe("vendite.csv");
    expect(path.basename(second)).toBe("vendite (1).csv");
    expect(await fs.readFile(first, "utf8")).toContain("Pera,7");
  });

  it("scrive un PDF con una pagina per foglio", async () => {
    const source = path.join(dir, "vendite.xlsx");
    await fs.writeFile(source, XLSX);

    const pdf = await exportSheet(source, "pdf");
    const bytes = await fs.readFile(pdf);
    expect(bytes.subarray(0, 4).toString()).toBe("%PDF");

    const document = await PDFDocument.load(bytes);
    expect(document.getPageCount()).toBe(2);
  });

  it("rifiuta fogli vuoti e formati diversi", async () => {
    const empty = path.join(dir, "vuoto.xlsx");
    await fs.writeFile(
      empty,
      zip({
        "xl/workbook.xml": `<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
        "xl/worksheets/sheet1.xml": `<worksheet><sheetData/></worksheet>`,
      }),
    );
    await expect(exportSheet(empty, "csv")).rejects.toThrow(/vuoto/);

    const text = path.join(dir, "nota.txt");
    await fs.writeFile(text, "x");
    await expect(exportSheet(text, "csv")).rejects.toThrow(/non supportato/);
  });
});
