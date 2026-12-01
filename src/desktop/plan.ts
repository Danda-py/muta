import fs from "node:fs/promises";
import path from "node:path";
import { resolveTarget } from "../core/convert.js";
import { formatOf, parseFormatName } from "../core/formats.js";
import { planRoute, routeSummary } from "../core/planner.js";
import type { Recipe } from "../core/recipes.js";
import type { Engine } from "../core/types.js";

/**
 * Logica della finestra che non ha bisogno di Electron: si importa nei test
 * e nel processo principale, così ciò che la UI mostra è esattamente ciò che
 * il core calcola.
 */

export interface PlannedItem {
  source: string;
  name: string;
  bytes: number;
  format?: string;
  target?: string;
  summary?: string;
  warnings: string[];
  lossless?: boolean;
  error?: string;
}

/**
 * Percorsi trascinati o scelti: le cartelle sono espanse di un livello,
 * i file nascosti e le estensioni sconosciute restano fuori.
 */
export async function collectPaths(input: string[]): Promise<string[]> {
  const files: string[] = [];

  for (const raw of input) {
    const target = path.resolve(raw);
    const stat = await fs.stat(target).catch(() => null);
    if (!stat) continue;

    if (stat.isDirectory()) {
      const entries = await fs.readdir(target).catch(() => [] as string[]);
      for (const entry of entries.sort()) {
        if (entry.startsWith(".")) continue;
        const file = path.join(target, entry);
        const info = await fs.stat(file).catch(() => null);
        if (info?.isFile() && formatOf(file)) files.push(file);
      }
    } else if (stat.isFile() && formatOf(target)) {
      files.push(target);
    }
  }

  return [...new Set(files)];
}

export async function planSources(
  engines: Engine[],
  recipes: Recipe[],
  payload: { sources: string[]; to?: string; intent?: string },
): Promise<PlannedItem[]> {
  return Promise.all(
    payload.sources.map(async (source): Promise<PlannedItem> => {
      const stat = await fs.stat(source).catch(() => null);
      const base: PlannedItem = {
        source,
        name: path.basename(source),
        bytes: stat?.size ?? 0,
        warnings: [],
      };

      const format = formatOf(source);
      if (!format) return { ...base, error: "estensione non riconosciuta" };

      try {
        const { target } = resolveTarget(format.category, {
          to: payload.to,
          intent: payload.intent,
          recipes,
        });
        const targetFormat = parseFormatName(target);
        if (!targetFormat) return { ...base, format: format.id, error: `formato sconosciuto: ${target}` };

        const route = await planRoute(engines, format.id, targetFormat.id);
        if (!route) {
          return {
            ...base,
            format: format.id,
            target: targetFormat.id,
            error: `nessun motore disponibile per ${format.id.toUpperCase()} → ${targetFormat.id.toUpperCase()}`,
          };
        }

        return {
          ...base,
          format: format.id,
          target: targetFormat.id,
          summary: routeSummary(route, format.id, targetFormat.id),
          warnings: route.warnings,
          lossless: route.lossless,
        };
      } catch (error) {
        return {
          ...base,
          format: format.id,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );
}
