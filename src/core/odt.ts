import { readZip } from "./zip.js";

/**
 * ODT in ingresso, senza LibreOffice.
 *
 * Un ODT è un archivio ZIP con dentro `content.xml`: lo stesso lettore ZIP che
 * serve a XLSX e ODS basta, più un estrattore di testo che tiene i paragrafi e
 * i titoli. Quello che si perde — tabelle, immagini, note, stili — è dichiarato
 * dal motore documenti, come per ogni altra ricostruzione.
 *
 * Non è un parser XML completo: è il sottoinsieme che un documento di testo
 * usa davvero, e quando manca qualcosa il risultato resta leggibile.
 */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decode(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, code: string) => {
    if (code.startsWith("#")) {
      const value =
        code[1] === "x" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(value) ? String.fromCodePoint(value) : whole;
    }
    return ENTITIES[code] ?? whole;
  });
}

/** Il testo di un frammento, con le pause che contano. */
function inline(xml: string): string {
  return decode(
    xml
      .replace(/<text:line-break\s*\/>/g, "\n")
      .replace(/<text:tab\s*\/>/g, "\t")
      .replace(/<text:s\b([^>]*)\/>/g, (_whole, attributes: string) => {
        const count = /text:c="(\d+)"/.exec(attributes);
        return " ".repeat(count ? Math.min(Number(count[1]), 8) : 1);
      })
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function outlineLevel(attributes: string): number | null {
  const match = /text:outline-level="(\d+)"/.exec(attributes);
  if (!match) return null;
  return Math.min(Math.max(Number(match[1]), 1), 6);
}

/** `content.xml` → Markdown: titoli con `#`, paragrafi separati da riga vuota. */
export function odtToMarkdown(bytes: Buffer): string {
  const entries = readZip(bytes);
  const content = entries.get("content.xml");
  if (!content) throw new Error("ODT senza content.xml: non è un documento OpenDocument");

  const blocks: string[] = [];
  const pattern = /<text:(h|p)\b([^>]*)>([\s\S]*?)<\/text:\1>/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(content.toString("utf8"))) !== null) {
    const [, tag, attributes, body] = match;
    const text = inline(body);
    if (!text) continue;

    if (tag === "h") {
      blocks.push(`${"#".repeat(outlineLevel(attributes) ?? 1)} ${text}`);
    } else if (outlineLevel(attributes)) {
      // Alcuni editor usano un paragrafo con livello di struttura invece di
      // un titolo vero: il senso è lo stesso, quindi diventa un titolo.
      blocks.push(`${"#".repeat(outlineLevel(attributes) ?? 1)} ${text}`);
    } else {
      blocks.push(text);
    }
  }

  return blocks.join("\n\n");
}

/** Il testo di un ODT, già letto dal file. */
export async function readOdt(file: string): Promise<string> {
  const fs = await import("node:fs/promises");
  return odtToMarkdown(await fs.readFile(file));
}
