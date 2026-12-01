import path from "node:path";
import fs from "node:fs/promises";
import type { Engine, EngineOption, Route } from "./types.js";
import { formatOf, parseFormatName } from "./formats.js";
import { planRoute, routeSummary } from "./planner.js";
import { findRecipe, ruleFor, type Recipe } from "./recipes.js";
import { ensureDir, publish, reserveOutput, tempPathFor, type ConflictPolicy } from "./output.js";
import { loadEngines } from "./engines/index.js";

export type JobEvent =
  | { type: "queued"; source: string }
  | { type: "started"; source: string; output: string; route: Route }
  | { type: "progress"; source: string; fraction: number }
  | { type: "done"; source: string; output: string; bytes: number; warnings: string[] }
  | { type: "skipped"; source: string; output: string }
  | { type: "failed"; source: string; error: string };

export interface ConvertRequest {
  source: string;
  /** Formato di destinazione, es. "webp". */
  to?: string;
  /** Ricetta di intento, es. "web". */
  intent?: string;
  /** Ricette aggiuntive (importate o caricate da file) oltre a quelle incorporate. */
  recipes?: Recipe[];
  /** Cartella di uscita; default: accanto all'originale. */
  outDir?: string;
  policy?: ConflictPolicy;
  options?: EngineOption;
  engines?: Engine[];
  signal?: AbortSignal;
  onEvent?: (event: JobEvent) => void;
}

export interface ConvertResult {
  source: string;
  output: string;
  route: Route;
  bytes: number;
  warnings: string[];
  skipped: boolean;
}

/** Sceglie formato e opzioni a partire da formato esplicito o ricetta. */
export function resolveTarget(
  category: string,
  request: Pick<ConvertRequest, "to" | "intent" | "options" | "recipes">,
): { target: string; options: EngineOption; warnings: string[] } {
  if (request.to) {
    const format = parseFormatName(request.to);
    if (!format) throw new Error(`formato sconosciuto: ${request.to}`);
    return { target: format.id, options: request.options ?? {}, warnings: [] };
  }

  if (request.intent) {
    const recipe = findRecipe(request.intent, request.recipes ?? []);
    if (!recipe) throw new Error(`ricetta sconosciuta: ${request.intent}`);
    const rule = ruleFor(recipe, category);
    if (!rule) throw new Error(`la ricetta "${recipe.id}" non dice nulla per i file ${category}`);
    return {
      target: rule.target,
      options: { ...rule.options, ...request.options },
      warnings: [],
    };
  }

  throw new Error("serve un formato (--to) oppure un intento (--intent)");
}

export async function convertFile(request: ConvertRequest): Promise<ConvertResult> {
  const { source, signal, onEvent } = request;
  onEvent?.({ type: "queued", source });

  const sourceFormat = formatOf(source);
  if (!sourceFormat) throw new Error(`estensione non riconosciuta: ${source}`);

  const { target: targetId, options } = resolveTarget(sourceFormat.category, request);
  const targetFormat = parseFormatName(targetId);
  if (!targetFormat) throw new Error(`formato di destinazione sconosciuto: ${targetId}`);

  const engines = request.engines ?? (await loadEngines());
  const route = await planRoute(engines, sourceFormat.id, targetFormat.id);
  if (!route) {
    throw new Error(
      `nessuna rotta da ${sourceFormat.id} a ${targetFormat.id} con i motori disponibili` +
        (engines.some((engine) => engine.requires) ? " (manca un programma esterno?)" : ""),
    );
  }

  const outDir = request.outDir ? path.resolve(request.outDir) : path.dirname(path.resolve(source));
  await ensureDir(outDir);

  const allocation = await reserveOutput(
    outDir,
    path.parse(source).name,
    targetFormat.id,
    request.policy ?? "suffix",
  );

  if (allocation.skip) {
    onEvent?.({ type: "skipped", source, output: allocation.path });
    return {
      source,
      output: allocation.path,
      route,
      bytes: 0,
      warnings: [],
      skipped: true,
    };
  }

  onEvent?.({ type: "started", source, output: allocation.path, route });

  const temps: string[] = [];
  let current = path.resolve(source);
  let bytes = 0;
  const warnings: string[] = [];

  try {
    for (const [index, step] of route.steps.entries()) {
      if (signal?.aborted) throw new Error("annullato");
      const engine = engines.find((candidate) => candidate.id === step.engine);
      if (!engine) throw new Error(`motore mancante: ${step.engine}`);

      const isLast = index === route.steps.length - 1;
      const temp = isLast
        ? await tempPathFor(allocation.path)
        : await tempPathFor(path.join(outDir, `intermediate.${step.to}`));
      temps.push(temp);

      const result = await engine.run({
        source: current,
        target: temp,
        from: step.from,
        to: step.to,
        options,
        signal,
        onProgress: (fraction) => {
          const base = index / route.steps.length;
          onEvent?.({ type: "progress", source, fraction: base + fraction / route.steps.length });
        },
      });
      warnings.push(...result.warnings);
      bytes = result.bytes;
      current = temp;
    }

    // Nessun passo: stesso formato. È una copia, non un rinomina
    // dell'originale — l'input non si tocca mai.
    if (route.steps.length === 0) {
      const temp = await tempPathFor(allocation.path);
      temps.push(temp);
      await fs.copyFile(current, temp);
      current = temp;
    }

    bytes = (await fs.stat(current)).size;
    await publish(current, allocation.path);
  } catch (error) {
    // La prenotazione del nome non deve restare come file vuoto. Con policy
    // "overwrite" non abbiamo creato nulla: quel file non è nostro.
    if (allocation.reason !== "overwrite") await fs.rm(allocation.path, { force: true });
    throw error;
  } finally {
    for (const temp of temps) await fs.rm(temp, { force: true });
  }

  onEvent?.({ type: "done", source, output: allocation.path, bytes, warnings });
  return { source, output: allocation.path, route, bytes, warnings, skipped: false };
}

/** Coda con concorrenza limitata: la UI resta reattiva su un batch grande. */
export async function convertAll(
  sources: string[],
  request: Omit<ConvertRequest, "source">,
  concurrency = 2,
): Promise<ConvertResult[]> {
  const results: ConvertResult[] = [];
  const queue = [...sources];

  async function worker(): Promise<void> {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      try {
        results.push(await convertFile({ ...request, source: next }));
      } catch (error) {
        request.onEvent?.({
          type: "failed",
          source: next,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return results;
}

export { routeSummary };
