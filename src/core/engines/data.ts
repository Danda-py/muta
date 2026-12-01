import fs from "node:fs/promises";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import YAML from "yaml";
import { parseXml } from "../xml.js";
import type { Engine, RunInput, RunResult } from "../types.js";
import { ENGINE_CATALOG } from "./catalog.js";

const meta = ENGINE_CATALOG.data;

/**
 * Dati strutturati: JSON, YAML e tabelle. Nessuna dipendenza di sistema,
 * quindi funziona identico sui tre OS. Passare a CSV/TSV perde la
 * struttura annidata: il costo lo dichiara e la UI lo mostra.
 */
export const dataEngine: Engine = {
  id: meta.id,
  label: meta.label,
  input: meta.input,
  output: meta.output,
  cost: 0,

  costOf(_from, to) {
    return to === "csv" || to === "tsv" || to === "xml" || to === "ini" ? 1 : 0;
  },

  noteOf(_from, to) {
    if (to === "csv" || to === "tsv") return "perdi la struttura annidata";
    if (to === "xml") return "tipi e struttura diventano testo";
    if (to === "ini") return "solo sezioni e valori di testo";
    return undefined;
  },

  available() {
    return true;
  },

  async run(input: RunInput): Promise<RunResult> {
    const warnings: string[] = [];
    const text = await fs.readFile(input.source, "utf8");
    const value = parse(text, input.from);

    if ((input.to === "csv" || input.to === "tsv") && !isTable(value)) {
      throw new Error("per CSV/TSV servono righe omogenee (una lista di oggetti)");
    }

    const serialized =
      input.to === "json"
        ? `${JSON.stringify(value, null, 2)}\n`
        : input.to === "yaml"
          ? YAML.stringify(value)
          : input.to === "toml"
            ? toToml(value)
            : input.to === "jsonl"
              ? toJsonl(value)
            : input.to === "xml"
              ? toXml(value)
              : input.to === "ini"
                ? toIni(value)
                : toTable(value as Record<string, unknown>[], input.to === "tsv" ? "\t" : ",");

    await fs.writeFile(input.target, serialized, "utf8");
    input.onProgress?.(1);

    if (input.to === "csv" || input.to === "tsv") warnings.push("struttura annidata appiattita");
    return { bytes: Buffer.byteLength(serialized), warnings };
  },
};

function parse(text: string, format: string): unknown {
  switch (format) {
    case "json":
      return JSON.parse(text);
    case "yaml":
      return YAML.parse(text);
    case "csv":
      return fromTable(text, ",");
    case "tsv":
      return fromTable(text, "\t");
    case "xml":
      return parseXml(text);
    case "ini":
      return fromIni(text);
    case "jsonl":
      return fromJsonl(text);
    case "toml":
      return fromToml(text);
    default:
      throw new Error(`il motore dati non legge ${format}`);
  }
}

function isTable(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((row) => row !== null && typeof row === "object" && !Array.isArray(row))
  );
}

/** Parser CSV minimale ma corretto su virgolette, virgole interne e righe vuote. */
function fromTable(text: string, separator: string): Record<string, string>[] {
  const rows = splitRows(text, separator);
  if (rows.length === 0) return [];
  const [header, ...body] = rows;
  return body
    .filter((row) => row.some((cell) => cell.length > 0))
    .map((row) => {
      const record: Record<string, string> = {};
      header.forEach((key, index) => {
        record[key] = row[index] ?? "";
      });
      return record;
    });
}

function splitRows(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === separator) {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows;
}

/* ------------------------------------------------------------- xml, ini, jsonl */

function toXml(value: unknown): string {
  const escape = (text: string): string =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const tagName = (name: string): string => {
    const clean = name.replace(/[^A-Za-z0-9._-]/g, "_");
    return /^[A-Za-z_]/.test(clean) ? clean : `_${clean}`;
  };

  const render = (name: string, node: unknown): string => {
    if (Array.isArray(node)) {
      return `<${name}>${node.map((entry) => render("item", entry)).join("")}</${name}>`;
    }
    if (node !== null && typeof node === "object") {
      const entries = Object.entries(node as Record<string, unknown>);
      const attrs = entries
        .filter(([key]) => key.startsWith("@"))
        .map(([key, child]) => ` ${tagName(key.slice(1))}="${escape(String(child ?? ""))}"`)
        .join("");
      const body = entries
        .filter(([key]) => !key.startsWith("@") && key !== "#text")
        .map(([key, child]) => render(tagName(key), child))
        .join("");
      const text = (node as Record<string, unknown>)["#text"];
      const inner = `${body}${text === undefined ? "" : escape(String(text))}`;
      return `<${name}${attrs}>${inner}</${name}>`;
    }
    return `<${name}>${escape(node === null || node === undefined ? "" : String(node))}</${name}>`;
  };

  return `<?xml version="1.0" encoding="UTF-8"?>\n${render("root", value)}\n`;
}

/** INI: sezioni e valori, niente annidamenti. Formato di scambio, non di archivio. */
function fromIni(text: string): Record<string, unknown> {
  const result: Record<string, Record<string, string>> = {};
  let section = "";

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;

    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      section = header[1].trim();
      result[section] ??= {};
      continue;
    }
    const pair = /^([^=:]+)[=:](.*)$/.exec(line);
    if (!pair) throw new Error(`riga INI non valida: ${line}`);
    result[section] ??= {};
    result[section][pair[1].trim()] = pair[2].trim();
  }

  for (const key of Object.keys(result)) {
    if (Object.keys(result[key]).length === 0) delete result[key];
  }
  return result;
}

function toIni(value: unknown): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("per INI serve un oggetto di sezioni");
  }

  const lines: string[] = [];
  for (const [section, content] of Object.entries(value as Record<string, unknown>)) {
    // Una lista in un file INI non ha posto: meglio un errore chiaro che un
    // `[object Object]` scritto su disco e spacciato per conversione.
    if (Array.isArray(content)) throw new Error(`INI non ha liste: "${section}"`);
    if (content === null || typeof content !== "object") {
      lines.push(`${section}=${String(content ?? "")}`);
      continue;
    }
    lines.push(`[${section}]`);
    for (const [key, child] of Object.entries(content as Record<string, unknown>)) {
      if (child !== null && typeof child === "object") {
        throw new Error(`INI non ha strutture annidate: "${section}.${key}"`);
      }
      lines.push(`${key}=${String(child ?? "")}`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * TOML: il formato dei file di configurazione. In cima vuole una tabella, non
 * una lista: se il documento non è compatibile lo si dice invece di scrivere
 * un file che nessun lettore accetterà.
 */
function fromToml(text: string): unknown {
  try {
    return parseToml(text);
  } catch (error) {
    throw new Error(`TOML non valido: ${(error as Error).message}`);
  }
}

function toToml(value: unknown): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("per TOML serve un oggetto in cima (niente liste)");
  }
  return stringifyToml(value as Parameters<typeof stringifyToml>[0]);
}

/** JSON Lines: un oggetto per riga, il formato che i log e i dataset usano. */
function fromJsonl(text: string): unknown[] {
  return text
    .split(/\r?\n/)
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => line.trim().length > 0)
    .map(({ line, number }) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`riga ${number} di JSONL non valida: ${(error as Error).message}`);
      }
    });
}

function toJsonl(value: unknown): string {
  const rows = Array.isArray(value) ? value : [value];
  return `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
}

function toTable(rows: Record<string, unknown>[], separator: string): string {
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) if (!columns.includes(key)) columns.push(key);
  }
  const quote = (value: unknown): string => {
    const text = value === null || value === undefined ? "" : String(value);
    return new RegExp(`["\\n${separator === "\t" ? "\\t" : ","}]`).test(text)
      ? `"${text.replace(/"/g, '""')}"`
      : text;
  };
  const lines = [columns.map(quote).join(separator)];
  for (const row of rows) lines.push(columns.map((key) => quote(row[key])).join(separator));
  return `${lines.join("\n")}\n`;
}
