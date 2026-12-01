import { convertFile } from "../core/convert.js";
import type { ConflictPolicy } from "../core/output.js";
import type { Recipe } from "../core/recipes.js";
import type { EngineOption } from "../core/types.js";

/**
 * Coda della UI: gli stessi `convertFile` della CLI, una voce per file,
 * concorrenza due (più di così il disco non guadagna e la barra non si muove
 * più in modo comprensibile). Ogni voce ha il suo AbortController: annullare
 * un file non ferma gli altri.
 */

export type ItemStatus = "waiting" | "running" | "done" | "skipped" | "failed" | "cancelled";

export interface QueueItem {
  id: string;
  source: string;
  status: ItemStatus;
  /** 0..1 */
  fraction: number;
  output?: string;
  bytes?: number;
  warnings?: string[];
  error?: string;
}

export interface RunSettings {
  to?: string;
  intent?: string;
  outDir?: string;
  policy?: ConflictPolicy;
  options?: EngineOption;
  recipes?: Recipe[];
}

export interface RunEntry {
  id: string;
  source: string;
}

export type Emit = (item: QueueItem) => void;

export class QueueRunner {
  private readonly controllers = new Map<string, AbortController>();
  private stopped = false;

  constructor(
    private readonly entries: RunEntry[],
    private readonly settings: RunSettings,
    private readonly emit: Emit,
    private readonly concurrency = 2,
  ) {}

  async start(): Promise<void> {
    const queue = [...this.entries];

    const worker = async (): Promise<void> => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        if (this.stopped) {
          this.emit({ id: next.id, source: next.source, status: "cancelled", fraction: 0 });
          continue;
        }
        await this.runOne(next);
      }
    };

    await Promise.all(Array.from({ length: Math.max(1, this.concurrency) }, worker));
  }

  /** Ferma un singolo file; se non è ancora partito, lo salta. */
  cancelItem(id: string): void {
    this.controllers.get(id)?.abort();
    const entry = this.entries.find((candidate) => candidate.id === id);
    if (entry && !this.controllers.has(id)) {
      this.emit({ id, source: entry.source, status: "cancelled", fraction: 0 });
    }
  }

  cancelAll(): void {
    this.stopped = true;
    for (const controller of this.controllers.values()) controller.abort();
  }

  private async runOne(entry: RunEntry): Promise<void> {
    const controller = new AbortController();
    this.controllers.set(entry.id, controller);
    const base = { id: entry.id, source: entry.source };

    this.emit({ ...base, status: "running", fraction: 0 });

    try {
      const result = await convertFile({
        source: entry.source,
        to: this.settings.to,
        intent: this.settings.intent,
        outDir: this.settings.outDir || undefined,
        policy: this.settings.policy,
        options: this.settings.options,
        recipes: this.settings.recipes,
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === "progress") {
            this.emit({ ...base, status: "running", fraction: Math.min(0.99, event.fraction) });
          }
        },
      });

      this.emit({
        ...base,
        status: result.skipped ? "skipped" : "done",
        fraction: 1,
        output: result.output,
        bytes: result.bytes,
        warnings: result.warnings,
      });
    } catch (error) {
      const cancelled = controller.signal.aborted;
      this.emit({
        ...base,
        status: cancelled ? "cancelled" : "failed",
        fraction: 0,
        error: cancelled ? "annullato" : error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.controllers.delete(entry.id);
    }
  }
}
