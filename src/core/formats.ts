import path from "node:path";
import type { Format } from "./types.js";

/**
 * Catalogo dei formati. L'ID è stabile e finisce nei file di ricetta,
 * quindi non cambia mai anche se il nome visualizzato cambia.
 */
export const FORMATS: Format[] = [
  // Immagini
  { id: "png", category: "image", ext: ["png"], lossy: false },
  { id: "jpeg", category: "image", ext: ["jpg", "jpeg"], lossy: true, caveat: "artefatti di compressione" },
  { id: "webp", category: "image", ext: ["webp"], lossy: true, caveat: "compressione con perdita" },
  { id: "avif", category: "image", ext: ["avif"], lossy: true, caveat: "compressione con perdita" },
  { id: "tiff", category: "image", ext: ["tif", "tiff"], lossy: false },
  { id: "gif", category: "image", ext: ["gif"], lossy: true, caveat: "massimo 256 colori" },
  { id: "bmp", category: "image", ext: ["bmp"], lossy: false },
  { id: "ico", category: "image", ext: ["ico"], lossy: false, caveat: "un'icona, lato massimo 256 px" },

  // Documenti e testi
  { id: "pdf", category: "document", ext: ["pdf"], lossy: false },
  { id: "docx", category: "document", ext: ["docx"], lossy: false },
  { id: "odt", category: "document", ext: ["odt"], lossy: true, caveat: "tabelle e immagini non importate" },
  { id: "txt", category: "document", ext: ["txt"], lossy: true, caveat: "perdi la formattazione" },
  { id: "md", category: "document", ext: ["md", "markdown"], lossy: false },

  // Dati strutturati
  { id: "json", category: "data", ext: ["json"], lossy: false },
  { id: "yaml", category: "data", ext: ["yaml", "yml"], lossy: false },
  { id: "csv", category: "data", ext: ["csv"], lossy: true, caveat: "perdi la struttura annidata" },
  { id: "tsv", category: "data", ext: ["tsv"], lossy: true, caveat: "perdi la struttura annidata" },
  { id: "xml", category: "data", ext: ["xml"], lossy: true, caveat: "tipi e struttura diventano testo" },
  { id: "ini", category: "data", ext: ["ini"], lossy: true, caveat: "solo sezioni e valori di testo" },
  { id: "jsonl", category: "data", ext: ["jsonl", "ndjson"], lossy: false },
  { id: "toml", category: "data", ext: ["toml"], lossy: false },

  // Media
  { id: "mp3", category: "media", ext: ["mp3"], lossy: true, caveat: "ricodifica audio" },
  { id: "wav", category: "media", ext: ["wav"], lossy: false },
  { id: "mp4", category: "media", ext: ["mp4", "m4v"], lossy: true, caveat: "ricodifica video" },
  { id: "webm", category: "media", ext: ["webm"], lossy: true, caveat: "ricodifica video" },
  { id: "flac", category: "media", ext: ["flac"], lossy: false },
  { id: "ogg", category: "media", ext: ["ogg", "oga"], lossy: true, caveat: "ricodifica audio" },
  { id: "m4a", category: "media", ext: ["m4a"], lossy: true, caveat: "ricodifica audio" },
  { id: "aac", category: "media", ext: ["aac"], lossy: true, caveat: "ricodifica audio" },
  { id: "mkv", category: "media", ext: ["mkv"], lossy: true, caveat: "ricodifica video" },
  { id: "avi", category: "media", ext: ["avi"], lossy: true, caveat: "ricodifica video" },
  { id: "mov", category: "media", ext: ["mov"], lossy: true, caveat: "ricodifica video" },

  // Archivi
  { id: "zip", category: "archive", ext: ["zip"], lossy: false },
  { id: "tar", category: "archive", ext: ["tar"], lossy: false },
  { id: "tgz", category: "archive", ext: ["tgz"], lossy: false },
  { id: "gz", category: "archive", ext: ["gz"], lossy: false },
  { id: "cbz", category: "archive", ext: ["cbz"], lossy: false },

  // 3D e vettoriale
  { id: "obj", category: "model3d", ext: ["obj"], lossy: false },
  { id: "stl", category: "model3d", ext: ["stl"], lossy: true, caveat: "perdi materiali e texture" },
  { id: "glb", category: "model3d", ext: ["glb"], lossy: false },
  { id: "svg", category: "vector", ext: ["svg"], lossy: false },
];

const BY_EXT = new Map<string, Format>();
const BY_ID = new Map<string, Format>();
for (const format of FORMATS) {
  BY_ID.set(format.id, format);
  for (const ext of format.ext) BY_EXT.set(ext, format);
}

export function formatById(id: string): Format | undefined {
  return BY_ID.get(id);
}

/** Riconosce il formato da un percorso, dall'estensione. */
export function formatOf(file: string): Format | undefined {
  const ext = path.extname(file).replace(/^\./, "").toLowerCase();
  return ext ? BY_EXT.get(ext) : undefined;
}

/** Accetta "webp", ".webp" o "image/webp". */
export function parseFormatName(name: string): Format | undefined {
  const clean = name.trim().toLowerCase().replace(/^\./, "");
  if (!clean) return undefined;
  return BY_ID.get(clean) ?? BY_EXT.get(clean);
}

export function formatsByCategory(category: Format["category"]): Format[] {
  return FORMATS.filter((format) => format.category === category);
}
