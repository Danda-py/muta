import { findBinary } from "./binary.js";

/**
 * Cosa sa fare ogni motore, senza le librerie che servono a farlo.
 *
 * Questo file è leggero di proposito: contiene solo metadati (id, etichetta,
 * formati, eventuale binario di sistema). La finestra lo legge all'avvio per
 * disegnare i menu, quindi qui non possono entrare `sharp`, `pdfkit` o
 * `mammoth` — altrimenti aprire la UI costerebbe quanto una conversione.
 *
 * I motori veri prendono id, etichetta e formati da qui: una sola verità,
 * e nessun modo per il catalogo di promettere ciò che il motore non fa.
 */

export interface EngineMeta {
  id: string;
  label: string;
  input: string[];
  output: string[];
  /** Binario di sistema senza il quale il motore non è disponibile. */
  requires?: string;
}

export const ENGINE_CATALOG = {
  image: {
    id: "image",
    label: "Immagini (sharp)",
    input: ["png", "jpeg", "webp", "avif", "tiff", "gif", "svg", "bmp", "ico"],
    output: ["png", "jpeg", "webp", "avif", "tiff", "gif", "bmp", "ico"],
  },
  data: {
    id: "data",
    label: "Dati strutturati",
    input: ["json", "yaml", "csv", "tsv", "xml", "ini", "jsonl", "toml"],
    output: ["json", "yaml", "csv", "tsv", "xml", "ini", "jsonl", "toml"],
  },
  document: {
    id: "document",
    label: "Documenti (PDF, DOCX, Markdown)",
    input: ["pdf", "docx", "odt", "md", "txt"],
    output: ["pdf", "docx", "md", "txt"],
  },
  ffmpeg: {
    id: "ffmpeg",
    label: "Audio e video (FFmpeg)",
    input: ["mp3", "wav", "flac", "ogg", "m4a", "aac", "mp4", "webm", "mkv", "avi", "mov"],
    output: ["mp3", "wav", "flac", "ogg", "m4a", "aac", "mp4", "webm", "mkv", "avi", "mov", "gif"],
    requires: "ffmpeg",
  },
} satisfies Record<string, EngineMeta>;

export const ENGINE_ORDER = ["image", "data", "document", "ffmpeg"] as const;

export type EngineId = (typeof ENGINE_ORDER)[number];

/**
 * I formati di uscita che un motore *disponibile* sa davvero produrre.
 * È la stessa regola del planner (niente promesse vuote), ma calcolata sui
 * soli metadati: la UI può mostrare cosa è possibile prima di caricare un
 * solo motore.
 */
export async function availableTargets(): Promise<string[]> {
  const targets = new Set<string>();
  for (const id of ENGINE_ORDER) {
    const meta: EngineMeta = ENGINE_CATALOG[id];
    if (meta.requires && !(await findBinary(meta.requires))) continue;
    for (const output of meta.output) targets.add(output);
  }
  return [...targets];
}
