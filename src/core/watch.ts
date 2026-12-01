import fs from "node:fs/promises";
import path from "node:path";
import { convertFile, type ConvertResult, type JobEvent } from "./convert.js";
import { formatOf } from "./formats.js";
import type { ConflictPolicy } from "./output.js";
import type { Recipe } from "./recipes.js";
import type { EngineOption } from "./types.js";

/**
 * Watch delle cartelle: stessa pipeline della CLI e della UI, senza
 * dipendenze native. Si appoggia al polling invece che a `fs.watch` perché
 * `fs.watch` su Linux non è ricorsivo e su macOS perde eventi quando il
 * disco è sotto carico; una scansione al secondo costa poco e non mente.
 *
 * Un file viene convertito solo quando la sua dimensione e la sua data di
 * modifica restano ferme per un giro: chi sta ancora copiando un file non
 * lo vede convertito a metà.
 */

/** Regola per sottocartella: vince la prima che combacia. */
export interface WatchRule {
  /**
   * Cartella relativa alla radice sorvegliata. `*` vale per un livello,
   * `**` per quanti si vuole; `""` è la radice stessa.
   */
  match: string;
  to?: string;
  intent?: string;
  outDir?: string;
  policy?: ConflictPolicy;
}

export interface WatchOptions {
  dirs: string[];
  to?: string;
  intent?: string;
  outDir?: string;
  policy?: ConflictPolicy;
  options?: EngineOption;
  /** Ricette aggiuntive (importate) da usare con `intent`. */
  recipes?: Recipe[];
  /** Ogni quanto guardare le cartelle, in millisecondi. */
  intervalMs?: number;
  /** Converte anche i file già presenti all'avvio. */
  includeExisting?: boolean;
  /** Guarda dentro le sottocartelle. */
  recursive?: boolean;
  /** Eccezioni per sottocartella, valutate in ordine. */
  rules?: WatchRule[];
  /** File JSONL in cui annotare ogni conversione. */
  logFile?: string;
  engines?: Parameters<typeof convertFile>[0]["engines"];
  onEvent?: (event: JobEvent) => void;
}

interface Fingerprint {
  size: number;
  mtimeMs: number;
}

export interface ScanEntry extends Fingerprint {
  /** Cartella del file, relativa alla radice sorvegliata ("" = radice). */
  relDir: string;
  /** Radice da cui è stato trovato. */
  root: string;
}

export interface LogEntry {
  time: string;
  status: "done" | "skipped" | "failed";
  source: string;
  output?: string;
  bytes?: number;
  warnings?: string[];
  error?: string;
  /** Regola applicata, quando una regola ha deciso per questo file. */
  rule?: string;
}

const DEFAULT_INTERVAL = 1000;
const MAX_DEPTH = 16;

/** `*` = un livello, `**` = uno o più livelli. */
export function globMatch(pattern: string, relDir: string): boolean {
  const clean = pattern.trim().replace(/^\.?\/+/, "").replace(/\/+$/, "");
  if (clean === "" || clean === ".") return relDir === "";
  const parts = clean.split("/").filter(Boolean);
  const target = relDir === "" ? [] : relDir.split("/").filter(Boolean);

  const memo = new Map<string, boolean>();
  const walk = (i: number, j: number): boolean => {
    const key = `${i}:${j}`;
    const known = memo.get(key);
    if (known !== undefined) return known;

    let result: boolean;
    if (i === parts.length) result = j === target.length;
    else if (parts[i] === "**") result = walk(i + 1, j) || (j < target.length && walk(i, j + 1));
    else result = j < target.length && (parts[i] === "*" || parts[i] === target[j]) && walk(i + 1, j + 1);

    memo.set(key, result);
    return result;
  };

  return walk(0, 0);
}

export function matchFolderRule(relDir: string, rules: WatchRule[]): WatchRule | undefined {
  return rules.find((rule) => globMatch(rule.match, relDir));
}

export async function appendLog(file: string, entry: LogEntry): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, `${JSON.stringify(entry)}\n`, "utf8");
}

export class FolderWatcher {
  private readonly options: WatchOptions;
  private known = new Map<string, ScanEntry>();
  private pending = new Set<string>();
  /** File scritti da noi: non li riconvertiamo (sarebbe un ciclo infinito). */
  private produced = new Set<string>();
  private baselined = false;
  private timer: NodeJS.Timeout | null = null;
  private loop: Promise<void> | null = null;
  private stopped = false;

  constructor(options: WatchOptions) {
    this.options = { ...options, intervalMs: options.intervalMs ?? DEFAULT_INTERVAL };
  }

  /** Avvia il ciclo. Ritorna subito: si ferma con `stop()`. */
  start(): void {
    if (this.timer) return;
    this.stopped = false;
    const tick = async () => {
      if (this.stopped) return;
      try {
        await this.poll();
      } catch (error) {
        this.options.onEvent?.({
          type: "failed",
          source: this.options.dirs.join(", "),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    // Il timer tiene vivo il processo: senza, `muta watch` uscirebbe subito
    // perché una promise in attesa non basta a mantenere l'event loop.
    this.timer = setInterval(() => {
      this.loop = this.loop ? this.loop.then(tick, tick) : tick();
    }, this.options.intervalMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.loop;
    this.loop = null;
  }

  /**
   * Un giro di scansione: converte i file diventati stabili e restituisce
   * i risultati. Esposto per i test e per un uso manuale.
   */
  async poll(): Promise<ConvertResult[]> {
    const seen = await this.scan();

    if (!this.baselined) {
      this.baselined = true;
      if (!this.options.includeExisting) {
        for (const [file, entry] of seen) this.known.set(file, entry);
        return [];
      }
    }

    const ready: string[] = [];
    for (const [file, entry] of seen) {
      if (this.produced.has(file)) continue;

      const previous = this.known.get(file);
      const changed =
        !previous || previous.size !== entry.size || previous.mtimeMs !== entry.mtimeMs;
      if (changed) {
        this.known.set(file, entry);
        // Prima volta che lo vedo: aspetto che smetta di crescere.
        if (formatOf(file)) this.pending.add(file);
        continue;
      }

      if (this.pending.has(file)) {
        this.pending.delete(file);
        ready.push(file);
      }
    }

    for (const file of [...this.pending]) {
      if (!seen.has(file)) this.pending.delete(file);
    }

    const results: ConvertResult[] = [];
    for (const file of ready.sort()) {
      const entry = seen.get(file)!;
      const rule = this.options.rules ? matchFolderRule(entry.relDir, this.options.rules) : undefined;
      const settings = {
        to: rule?.to ?? this.options.to,
        intent: rule?.to ? undefined : (rule?.intent ?? this.options.intent),
        outDir: rule?.outDir ?? this.options.outDir,
        policy: rule?.policy ?? this.options.policy,
      };

      try {
        const result = await convertFile({
          source: file,
          to: settings.to,
          intent: settings.intent,
          outDir: settings.outDir,
          policy: settings.policy,
          options: this.options.options,
          recipes: this.options.recipes,
          engines: this.options.engines,
          onEvent: this.options.onEvent,
        });
        if (!result.skipped) this.produced.add(result.output);
        results.push(result);
        await this.record({
          time: new Date().toISOString(),
          status: result.skipped ? "skipped" : "done",
          source: file,
          output: result.output,
          bytes: result.bytes,
          warnings: result.warnings,
          ...(rule ? { rule: rule.match } : {}),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.options.onEvent?.({ type: "failed", source: file, error: message });
        await this.record({
          time: new Date().toISOString(),
          status: "failed",
          source: file,
          error: message,
          ...(rule ? { rule: rule.match } : {}),
        });
      }
    }
    return results;
  }

  /** Fotografia delle cartelle sorvegliate, una radice alla volta. */
  async scan(): Promise<Map<string, ScanEntry>> {
    const seen = new Map<string, ScanEntry>();
    for (const root of this.options.dirs) await this.walk(root, root, 0, seen);
    return seen;
  }

  private async walk(
    root: string,
    dir: string,
    depth: number,
    out: Map<string, ScanEntry>,
  ): Promise<void> {
    if (depth > MAX_DEPTH) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (this.options.recursive) await this.walk(root, full, depth + 1, out);
        continue;
      }
      if (!entry.isFile()) continue;

      const stat = await fs.stat(full).catch(() => null);
      if (!stat) continue;
      out.set(full, {
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        relDir: path.relative(root, dir).split(path.sep).join("/"),
        root,
      });
    }
  }

  private async record(entry: LogEntry): Promise<void> {
    if (!this.options.logFile) return;
    try {
      await appendLog(this.options.logFile, entry);
    } catch {
      // Un log che non si scrive non deve fermare le conversioni.
    }
  }
}

export function watchFolders(options: WatchOptions): FolderWatcher {
  return new FolderWatcher(options);
}
