import { execFile } from "node:child_process";

/**
 * Ricerca di un binario di sistema (FFmpeg). Sta in un file suo perché lo
 * deve poter usare anche il catalogo dei motori, che non può importare il
 * motore esterno senza creare un ciclo.
 */

const cache = new Map<string, string | null>();

export async function findBinary(name: string): Promise<string | null> {
  if (cache.has(name)) return cache.get(name)!;
  const locator = process.platform === "win32" ? "where" : "which";
  const found = await new Promise<string | null>((resolve) => {
    execFile(locator, [name], (error, stdout) => {
      if (error) return resolve(null);
      const first = stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
      resolve(first ?? null);
    });
  });
  cache.set(name, found);
  return found;
}
