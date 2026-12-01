import type { Engine } from "../types.js";
import { ENGINE_ORDER, type EngineId } from "./catalog.js";

/**
 * I motori, caricati alla bisogna.
 *
 * `image`, `document` e `data` importano librerie grandi (libvips, pdfkit,
 * docx, mammoth): importarle qui vorrebbe dire pagarle all'avvio della CLI e
 * della finestra, anche quando l'utente non converte niente. Le import
 * dinamiche qui sotto le fanno entrare in memoria alla prima conversione, e
 * solo per la famiglia di file che serve davvero.
 */

const loaders: Record<EngineId, () => Promise<Engine>> = {
  image: async () => (await import("./image.js")).imageEngine,
  data: async () => (await import("./data.js")).dataEngine,
  document: async () => (await import("./document.js")).documentEngine,
  ffmpeg: async () => (await import("./external.js")).ffmpegEngine,
};

/** Motori disponibili in questo build, nell'ordine in cui li proviamo. */
export async function loadEngines(): Promise<Engine[]> {
  return Promise.all(ENGINE_ORDER.map((id) => loaders[id]()));
}

/** Un motore solo: la coda della UI non deve caricare anche gli altri. */
export function loadEngine(id: EngineId): Promise<Engine> {
  return loaders[id]();
}

export type { EngineId };
