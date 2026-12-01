import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { renderPdfPage } from "./pdf.js";

/**
 * Anteprima di un file in attesa: quello che QuickLook mostra con Spazio, ma
 * dentro la ruota e senza aprire un'altra applicazione.
 *
 * Non è una conversione: niente viene scritto su disco. Immagini e prima
 * pagina dei PDF tornano come `data:` URL, i formati testuali come estratto,
 * il resto come scheda informativa (tipo e peso), perché promettere
 * un'anteprima che non si sa disegnare sarebbe la solita promessa vuota.
 */

export type PreviewKind = "image" | "document" | "info";

export interface Preview {
  kind: PreviewKind;
  /** Immagine già ridotta, come data URL. */
  image?: string;
  /** Prime righe del file, per i formati testuali. */
  text?: string;
  title: string;
  detail: string;
}

const IMAGE_EXT = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".avif",
  ".tif",
  ".tiff",
  ".gif",
  ".bmp",
  ".heic",
]);

const TEXT_EXT = new Set([
  ".txt",
  ".md",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".xml",
  ".ini",
  ".toml",
  ".log",
]);

/** Quanto testo si legge: un'anteprima, non il file. */
const TEXT_BYTES = 24_000;
const TEXT_CHARS = 1_600;

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function previewFile(file: string): Promise<Preview> {
  const info = await fs.stat(file);
  const ext = path.extname(file).toLowerCase();
  const title = path.basename(file);
  const size = humanSize(info.size);

  if (IMAGE_EXT.has(ext)) {
    const image = await sharp(file)
      .rotate() // rispetta l'orientamento EXIF: una foto girata resta girata
      .resize(560, 560, { fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
    const meta = await sharp(file).metadata();
    const dimensions = meta.width && meta.height ? `${meta.width}×${meta.height}` : ext.slice(1).toUpperCase();
    return {
      kind: "image",
      image: `data:image/png;base64,${image.toString("base64")}`,
      title,
      detail: `${dimensions} · ${size}`,
    };
  }

  if (ext === ".pdf") {
    const page = await renderPdfPage(file, 1, 1.6);
    return {
      kind: "image",
      image: `data:image/png;base64,${Buffer.from(page).toString("base64")}`,
      title,
      detail: `PDF · prima pagina · ${size}`,
    };
  }

  if (TEXT_EXT.has(ext)) {
    const handle = await fs.open(file, "r");
    try {
      const buffer = Buffer.alloc(TEXT_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, TEXT_BYTES, 0);
      const content = buffer.subarray(0, bytesRead).toString("utf8");
      const lines = content.split(/\r?\n/).slice(0, 60).join("\n").slice(0, TEXT_CHARS);
      return { kind: "document", text: lines, title, detail: `${size} · ${ext.slice(1).toUpperCase()}` };
    } finally {
      await handle.close();
    }
  }

  return { kind: "info", title, detail: `${ext.slice(1).toUpperCase() || "FILE"} · ${size}` };
}
