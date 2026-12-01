import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveTarget } from "../src/core/convert.js";
import {
  configDir,
  exportRecipeFile,
  findRecipe,
  importRecipeFile,
  listRecipes,
  loadRecipes,
  removeRecipe,
  validateRecipe,
} from "../src/core/recipes.js";

let dir: string;
let previous: string | undefined;

const CUSTOM = {
  id: "fatture",
  label: "Fatture",
  description: "Documenti pronti da archiviare",
  version: 1,
  rules: [{ category: ["document"], target: "pdf" }],
};

beforeEach(async () => {
  previous = process.env.MUTA_CONFIG_DIR;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-recipe-"));
  process.env.MUTA_CONFIG_DIR = path.join(dir, "config");
});

afterEach(async () => {
  if (previous === undefined) delete process.env.MUTA_CONFIG_DIR;
  else process.env.MUTA_CONFIG_DIR = previous;
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Su Windows un handle puo restare aperto: la cartella temporanea del
    // runner non e un motivo per far fallire il test.
  }
});

describe("validateRecipe", () => {
  it("accetta una ricetta completa", () => {
    expect(validateRecipe(CUSTOM).id).toBe("fatture");
  });

  it("rifiuta un formato che non esiste nel catalogo", () => {
    expect(() =>
      validateRecipe({ ...CUSTOM, rules: [{ category: ["document"], target: "pages" }] }),
    ).toThrow(/formato sconosciuto/);
  });

  it("rifiuta ricette senza regole", () => {
    expect(() => validateRecipe({ ...CUSTOM, rules: [] })).toThrow(/non ha regole/);
  });
});

describe("libreria dell'utente", () => {
  it("configDir segue MUTA_CONFIG_DIR", () => {
    expect(configDir()).toBe(path.join(dir, "config"));
  });

  it("importa una ricetta e la rende disponibile per intento", async () => {
    const file = path.join(dir, "fatture.json");
    await fs.writeFile(file, JSON.stringify(CUSTOM), "utf8");

    const imported = await importRecipeFile(file);
    expect(imported.path).toBe(path.join(dir, "config", "recipes", "fatture.json"));

    const loaded = await loadRecipes();
    expect(loaded.map((recipe) => recipe.id)).toEqual(["fatture"]);
    expect(findRecipe("fatture", loaded)?.label).toBe("Fatture");

    const resolved = resolveTarget("document", { intent: "fatture", recipes: loaded });
    expect(resolved.target).toBe("pdf");
  });

  it("esporta una ricetta su un file leggibile", async () => {
    const target = path.join(dir, "export.json");
    const result = await exportRecipeFile("web", target);
    const written = JSON.parse(await fs.readFile(result.path, "utf8"));

    expect(written.id).toBe("web");
    expect(written.rules.length).toBeGreaterThan(0);
    expect(result.recipe.label).toBe("Per il web");
  });

  it("esporta anche le ricette importate", async () => {
    const file = path.join(dir, "fatture.json");
    await fs.writeFile(file, JSON.stringify(CUSTOM), "utf8");
    await importRecipeFile(file);

    const out = path.join(dir, "giro.json");
    await exportRecipeFile("fatture", out);
    expect(JSON.parse(await fs.readFile(out, "utf8")).label).toBe("Fatture");
  });

  it("non lascia sovrascrivere una ricetta incorporata", async () => {
    const file = path.join(dir, "fake.json");
    await fs.writeFile(file, JSON.stringify({ ...CUSTOM, id: "web" }), "utf8");
    await expect(importRecipeFile(file)).rejects.toThrow(/incorporata/);
  });

  it("salta i file rotti invece di non partire", async () => {
    const recipesDir = path.join(dir, "config", "recipes");
    await fs.mkdir(recipesDir, { recursive: true });
    await fs.writeFile(path.join(recipesDir, "rotto.json"), "{ non json", "utf8");
    await fs.writeFile(path.join(recipesDir, "buono.json"), JSON.stringify(CUSTOM), "utf8");

    expect((await loadRecipes()).map((recipe) => recipe.id)).toEqual(["fatture"]);
  });

  it("elenca incorporate e importate insieme", async () => {
    const ids = (await listRecipes()).map((recipe) => recipe.id);
    expect(ids).toContain("web");
    expect(ids).toContain("ufficio");
  });

  it("rimuove una ricetta importata", async () => {
    const file = path.join(dir, "fatture.json");
    await fs.writeFile(file, JSON.stringify(CUSTOM), "utf8");
    await importRecipeFile(file);

    expect(await removeRecipe("fatture")).toBe(true);
    expect(await loadRecipes()).toHaveLength(0);
  });
});
