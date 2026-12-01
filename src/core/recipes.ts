import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { EngineOption } from "./types.js";
import { parseFormatName } from "./formats.js";

/**
 * Una ricetta descrive un'intenzione, non un formato. L'utente sceglie
 * "per il web" e MUTA decide il formato e le opzioni per famiglia di file.
 * Le ricette sono JSON leggibile: si possono esportare, versionare, condividere.
 */
export interface RecipeRule {
  /** Categorie a cui si applica la regola. */
  category: string[];
  target: string;
  options?: EngineOption;
  /** Rimuove i metadati (EXIF, GPS, autore) quando il motore lo permette. */
  stripMetadata?: boolean;
}

export interface Recipe {
  id: string;
  label: string;
  description: string;
  version: number;
  rules: RecipeRule[];
}

export const BUILTIN_RECIPES: Recipe[] = [
  {
    id: "web",
    label: "Per il web",
    description: "Leggero, senza metadati, con nomi compatibili con ogni browser.",
    version: 1,
    rules: [
      { category: ["image"], target: "webp", options: { quality: 80 }, stripMetadata: true },
      { category: ["data"], target: "json", stripMetadata: true },
      { category: ["document"], target: "pdf", stripMetadata: true },
    ],
  },
  {
    id: "print",
    label: "Per la stampa",
    description: "Nessuna perdita: TIFF per le immagini, PDF per i documenti.",
    version: 1,
    rules: [
      { category: ["image"], target: "tiff", stripMetadata: false },
      { category: ["document"], target: "pdf", stripMetadata: false },
    ],
  },
  {
    id: "archive",
    label: "Archivio",
    description: "Formati aperti e senza perdita, metadati conservati.",
    version: 1,
    rules: [
      { category: ["image"], target: "png", stripMetadata: false },
      { category: ["data"], target: "json", stripMetadata: false },
    ],
  },
  {
    id: "email",
    label: "Alleggerisci per email",
    description: "Il più piccolo possibile accettando una qualità media.",
    version: 1,
    rules: [
      { category: ["image"], target: "webp", options: { quality: 55 }, stripMetadata: true },
    ],
  },
  {
    id: "ufficio",
    label: "Ufficio (Word)",
    description: "Documenti modificabili in Word, con titoli ed elenchi veri.",
    version: 1,
    rules: [{ category: ["document"], target: "docx", stripMetadata: false }],
  },
];

export function findRecipe(id: string, extra: Recipe[] = []): Recipe | undefined {
  return [...BUILTIN_RECIPES, ...extra].find((recipe) => recipe.id === id);
}

export function ruleFor(recipe: Recipe, category: string): RecipeRule | undefined {
  return recipe.rules.find((rule) => rule.category.includes(category));
}

export async function loadRecipeFile(file: string): Promise<Recipe> {
  const raw = await fs.readFile(file, "utf8");
  return validateRecipe(JSON.parse(raw));
}

export function validateRecipe(value: unknown): Recipe {
  const recipe = value as Partial<Recipe>;
  if (!recipe || typeof recipe !== "object") throw new Error("ricetta non valida");
  if (typeof recipe.id !== "string" || !recipe.id) throw new Error("ricetta senza id");
  if (!Array.isArray(recipe.rules) || recipe.rules.length === 0) {
    throw new Error(`la ricetta "${recipe.id}" non ha regole`);
  }
  for (const rule of recipe.rules) {
    if (!Array.isArray(rule.category) || typeof rule.target !== "string") {
      throw new Error(`regola non valida nella ricetta "${recipe.id}"`);
    }
    // Una ricetta non può promettere un formato che non esiste nel catalogo.
    if (!parseFormatName(rule.target)) {
      throw new Error(`la ricetta "${recipe.id}" punta a un formato sconosciuto: ${rule.target}`);
    }
  }
  return {
    id: recipe.id,
    label: recipe.label ?? recipe.id,
    description: recipe.description ?? "",
    version: recipe.version ?? 1,
    rules: recipe.rules,
  };
}

export function serializeRecipe(recipe: Recipe): string {
  return `${JSON.stringify(recipe, null, 2)}\n`;
}

/* ------------------------------------------------------- libreria dell'utente */

/**
 * Dove vivono le ricette importate. Segue le convenzioni di ogni sistema
 * operativo, e `MUTA_CONFIG_DIR` permette di spostarla (test, installazioni
 * portabili, ambienti condivisi).
 */
export function configDir(): string {
  const override = process.env.MUTA_CONFIG_DIR;
  if (override) return path.resolve(override);
  const home = os.homedir();
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA ?? path.join(home, "AppData", "Roaming"), "MUTA");
  }
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "MUTA");
  }
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, ".config"), "muta");
}

export function userRecipeDir(): string {
  return path.join(configDir(), "recipes");
}

/** Ricette importate. Un file rotto non impedisce di usare gli altri. */
export async function loadRecipes(dir: string = userRecipeDir()): Promise<Recipe[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }

  const recipes: Recipe[] = [];
  for (const entry of entries.filter((name) => name.endsWith(".json")).sort()) {
    try {
      const recipe = await loadRecipeFile(path.join(dir, entry));
      recipes.push(recipe);
    } catch {
      // Preferiamo ignorare una ricetta scritta male che non avviarsi.
    }
  }
  return recipes;
}

export async function listRecipes(dir?: string): Promise<Recipe[]> {
  return [...BUILTIN_RECIPES, ...(await loadRecipes(dir))];
}

export async function exportRecipeFile(
  id: string,
  out?: string,
  dir?: string,
): Promise<{ recipe: Recipe; path: string }> {
  const recipe = findRecipe(id, await loadRecipes(dir));
  if (!recipe) throw new Error(`ricetta sconosciuta: ${id}`);
  const target = out ? path.resolve(out) : path.join(process.cwd(), `${recipe.id}.muta.json`);
  await fs.writeFile(target, serializeRecipe(recipe), "utf8");
  return { recipe, path: target };
}

/**
 * Importa una ricetta nella libreria dell'utente. Le ricette incorporate non
 * si sovrascrivono: cambierebbero significato a un comando già scritto.
 */
export async function importRecipeFile(
  file: string,
  dir: string = userRecipeDir(),
): Promise<{ recipe: Recipe; path: string }> {
  const recipe = await loadRecipeFile(path.resolve(file));
  if (BUILTIN_RECIPES.some((builtin) => builtin.id === recipe.id)) {
    throw new Error(`"${recipe.id}" è una ricetta incorporata: scegli un altro id`);
  }
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, `${recipe.id}.json`);
  await fs.writeFile(target, serializeRecipe(recipe), "utf8");
  return { recipe, path: target };
}

export async function removeRecipe(id: string, dir: string = userRecipeDir()): Promise<boolean> {
  const target = path.join(dir, `${id}.json`);
  try {
    await fs.rm(target, { force: true });
    return true;
  } catch {
    return false;
  }
}
