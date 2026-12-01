import fs from "node:fs/promises";
import crypto from "node:crypto";
import path from "node:path";

export type ConflictPolicy = "suffix" | "overwrite" | "skip" | "fail";

export interface Allocation {
  path: string;
  /** true quando la policy ha deciso di non toccare nulla (skip). */
  skip: boolean;
  /** Perché è stato scelto questo nome, per la UI. */
  reason: "free" | "renamed" | "overwrite" | "skip";
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sceglie il percorso finale senza mai sorprendere l'utente.
 * `foto.webp` occupato diventa `foto (1).webp` (policy "suffix").
 */
export async function allocateOutput(
  dir: string,
  baseName: string,
  ext: string,
  policy: ConflictPolicy = "suffix",
): Promise<Allocation> {
  const clean = ext.replace(/^\./, "");
  const candidate = path.join(dir, `${baseName}.${clean}`);

  if (!(await exists(candidate))) {
    return { path: candidate, skip: false, reason: "free" };
  }

  switch (policy) {
    case "overwrite":
      return { path: candidate, skip: false, reason: "overwrite" };
    case "skip":
      return { path: candidate, skip: true, reason: "skip" };
    case "fail":
      throw new Error(`esiste già: ${candidate}`);
    case "suffix":
    default: {
      for (let i = 1; i < 10_000; i += 1) {
        const next = path.join(dir, `${baseName} (${i}).${clean}`);
        if (!(await exists(next))) return { path: next, skip: false, reason: "renamed" };
      }
      throw new Error(`troppe copie di ${baseName} in ${dir}`);
    }
  }
}

/**
 * Come `allocateOutput`, ma prenota il nome creando un file vuoto in modo
 * esclusivo (`wx`). Serve quando due conversioni girano in parallelo — coda
 * della UI, batch della CLI: `foto.png` e `foto.tiff` che finiscono entrambe
 * in `foto.webp` devono ottenere `foto.webp` e `foto (1).webp`, non lo stesso
 * percorso scritto due volte. Chi prenota deve rimuovere il segnaposto se la
 * conversione fallisce: `reason` diverso da "overwrite" lo identifica.
 */
export async function reserveOutput(
  dir: string,
  baseName: string,
  ext: string,
  policy: ConflictPolicy = "suffix",
): Promise<Allocation> {
  const clean = ext.replace(/^\./, "");
  const first = path.join(dir, `${baseName}.${clean}`);

  if (policy === "overwrite") {
    return { path: first, skip: false, reason: "overwrite" };
  }

  if (policy === "skip" || policy === "fail") {
    if (await exists(first)) {
      if (policy === "skip") return { path: first, skip: true, reason: "skip" };
      throw new Error(`esiste già: ${first}`);
    }
  }

  for (let i = 0; i < 10_000; i += 1) {
    const candidate = i === 0 ? first : path.join(dir, `${baseName} (${i}).${clean}`);
    try {
      await fs.writeFile(candidate, "", { flag: "wx" });
      return { path: candidate, skip: false, reason: i === 0 ? "free" : "renamed" };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }

  throw new Error(`troppe copie di ${baseName} in ${dir}`);
}

/** File temporaneo nella stessa cartella: la rename finale resta atomica. */
export async function tempPathFor(target: string): Promise<string> {
  const dir = path.dirname(target);
  const token = crypto.randomBytes(6).toString("hex");
  return path.join(dir, `.${path.basename(target)}.muta-${token}.tmp`);
}

/** rename nella stessa partizione: o il file c'è intero, o non c'è. */
export async function publish(temp: string, target: string): Promise<void> {
  await fs.rm(target, { force: true });
  try {
    await fs.rename(temp, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EXDEV") throw error;
    // Volumi diversi: copia e rimuovi. Non atomico, ma l'utente vede
    // il file comparire solo alla fine perché copiamo su un .partial.
    const partial = `${target}.partial`;
    await fs.copyFile(temp, partial);
    await fs.rename(partial, target);
    await fs.rm(temp, { force: true });
  }
}

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}
