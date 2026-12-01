import type { Engine, PlanOptions, Route, Step } from "./types.js";
import { formatById } from "./formats.js";

const DEFAULT_MAX_STEPS = 3;

/**
 * Cerca la rotta più economica da `from` a `to`.
 *
 * Costo minimo prima, poi numero di passi: una rotta che perde meno vince
 * anche se richiede un passaggio in più, ma a parità di costo si preferisce
 * la catena corta. Le rotte oltre `maxSteps` sono scartate: le catene lunghe
 * degradano il file in modo imprevedibile.
 */
export async function planRoute(
  engines: Engine[],
  from: string,
  to: string,
  options: PlanOptions = {},
): Promise<Route | null> {
  if (from === to) {
    return { steps: [], cost: 0, lossless: true, warnings: [] };
  }

  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const blocked = new Set(options.blockedFormats ?? []);
  if (blocked.has(from) || blocked.has(to)) return null;

  const usable: Engine[] = [];
  for (const engine of engines) {
    if (await engine.available()) usable.push(engine);
  }

  interface Node {
    format: string;
    cost: number;
    steps: Step[];
  }

  const best = new Map<string, number>();
  const queue: Node[] = [{ format: from, cost: 0, steps: [] }];

  let winner: Node | null = null;

  while (queue.length > 0) {
    // Grafo piccolo: la scansione lineare tiene l'intento leggibile.
    queue.sort((a, b) => a.cost - b.cost || a.steps.length - b.steps.length);
    const current = queue.shift()!;

    if (winner && current.cost > winner.cost) break;
    if (current.steps.length >= maxSteps) continue;

    for (const engine of usable) {
      if (!engine.input.includes(current.format)) continue;
      for (const output of engine.output) {
        if (output === current.format) continue;
        if (blocked.has(output)) continue;

        const cost = engine.costOf ? engine.costOf(current.format, output) : engine.cost;
        const step: Step = {
          engine: engine.id,
          from: current.format,
          to: output,
          cost,
          note: engine.noteOf?.(current.format, output) ?? engine.note,
        };
        const next: Node = {
          format: output,
          cost: current.cost + cost,
          steps: [...current.steps, step],
        };

        if (output === to) {
          if (
            !winner ||
            next.cost < winner.cost ||
            (next.cost === winner.cost && next.steps.length < winner.steps.length)
          ) {
            winner = next;
          }
          continue;
        }

        const known = best.get(output);
        if (known !== undefined && known <= next.cost) continue;
        best.set(output, next.cost);
        queue.push(next);
      }
    }
  }

  if (!winner) return null;
  return describeRoute(winner.steps);
}

export function describeRoute(steps: Step[]): Route {
  const warnings = new Set<string>();
  let cost = 0;
  let lossless = true;

  for (const step of steps) {
    cost += step.cost;
    if (step.cost > 0) lossless = false;
    const target = formatById(step.to);
    if (step.note) warnings.add(step.note);
    else if (target?.lossy && target.caveat) warnings.add(target.caveat);
  }

  return { steps, cost, lossless, warnings: [...warnings] };
}

/** Testo pronto per l'interfaccia, es. "PNG → WEBP (1 passo)". */
export function routeSummary(route: Route, from: string, to: string): string {
  const chain = [from, ...route.steps.map((step) => step.to)]
    .map((id) => formatById(id)?.id.toUpperCase() ?? id.toUpperCase())
    .join(" → ");
  const steps = route.steps.length === 1 ? "1 passo" : `${route.steps.length} passi`;
  return `${chain} (${steps})`;
}
