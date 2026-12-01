import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, publish, reserveOutput, tempPathFor } from "./output.js";

/**
 * Modelli locali: riassunto di documenti con un modello che gira sulla
 * macchina dell'utente, senza rete e senza account.
 *
 * MUTA non scarica pesi e non avvia un runtime: parla con Ollama, il modo più
 * diffuso di servire un modello locale, su `127.0.0.1`. Se non c'è, la voce
 * della ruota è disabilitata e dice cosa manca — la stessa regola di FFmpeg e
 * Ghostscript: niente promesse che non possiamo mantenere.
 *
 * Il testo si estrae con quello che c'è già (`unpdf`, `mammoth`): il modello
 * riceve testo, non byte, quindi nessun file lascia la macchina.
 */

export type AiOp = "summarize";

export interface AiConfig {
  url: string;
  model?: string;
}

export interface AiOutcome {
  outputs: string[];
  skipped: string[];
  /** Spiegazione quando non c'è un file da mostrare. */
  note?: string;
}

export const AI_LABEL = "Riassumi";
export const AI_HINT = "modello locale";

const DEFAULT_URL = "http://127.0.0.1:11434";
/** Il modello deve rispondere in fretta o non c'è: la ruota non aspetta invano. */
const PROBE_TIMEOUT_MS = 900;
/** Un riassunto lungo su una macchina lenta può prendere minuti. */
const GENERATE_TIMEOUT_MS = 180_000;
/** Oltre questa soglia il prompt cresce senza migliorare il risultato. */
const MAX_CHARS = 16_000;

/** Preferisce un modello già pronto a chiacchierare, non un embedding. */
const PREFERRED = /(llama3|llama-3|qwen|mistral|gemma|phi|granite)/i;

export function aiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  const url = (overrides.url ?? process.env.MUTA_AI_URL ?? DEFAULT_URL).replace(/\/+$/, "");
  const model = overrides.model ?? process.env.MUTA_AI_MODEL?.trim() ?? undefined;
  return { url, model: model || undefined };
}

/** Il modello da usare, o `null` se nessun runtime locale risponde. */
export async function localModel(config: AiConfig = aiConfig()): Promise<string | null> {
  try {
    const response = await fetch(`${config.url}/api/tags`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { models?: { name?: string }[] };
    const names = (body.models ?? [])
      .map((entry) => entry.name)
      .filter((name): name is string => typeof name === "string" && name.length > 0);
    if (names.length === 0) return null;
    // Se l'utente ha scelto un modello ma non c'è più, meglio dirlo subito
    // che usare di nascosto un altro modello.
    if (config.model) return names.includes(config.model) ? config.model : null;
    return names.find((name) => PREFERRED.test(name)) ?? names[0];
  } catch {
    return null;
  }
}

export async function aiAvailable(config: AiConfig = aiConfig()): Promise<boolean> {
  return (await localModel(config)) !== null;
}

/** Il testo di un file, quando il formato lo contiene. */
async function sourceText(file: string): Promise<string> {
  const ext = path.extname(file).toLowerCase();

  if (TEXTUAL.has(ext)) return fs.readFile(file, "utf8");

  if (ext === ".pdf") {
    const { extractText } = await import("unpdf");
    const bytes = new Uint8Array(await fs.readFile(file));
    const extracted = await extractText(bytes, { mergePages: true });
    return extracted.text ?? "";
  }

  if (ext === ".docx") {
    const mammoth = (await import("mammoth")).default as unknown as {
      extractRawText(input: { path: string }): Promise<{ value: string }>;
    };
    const extracted = await mammoth.extractRawText({ path: file });
    return extracted.value;
  }

  throw new Error(`${path.basename(file)}: non c'è testo da leggere (serve PDF, DOCX, MD o TXT)`);
}

const TEXTUAL = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".ini",
]);

function promptFor(text: string, name: string): string {
  return [
    "Riassumi il documento qui sotto in al massimo cinque punti.",
    "Rispondi nella stessa lingua del documento, in Markdown, senza preamboli",
    "e senza ripetere questa istruzione.",
    "",
    `Documento: ${name}`,
    "---",
    text,
    "---",
  ].join("\n");
}

async function complete(config: AiConfig & { model: string }, prompt: string): Promise<string> {
  const response = await fetch(`${config.url}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: config.model,
      prompt,
      stream: false,
      options: { temperature: 0.2 },
    }),
    signal: AbortSignal.timeout(GENERATE_TIMEOUT_MS),
  });

  if (!response.ok) throw new Error(`modello locale: HTTP ${response.status}`);
  const body = (await response.json()) as { response?: string; error?: string };
  if (body.error) throw new Error(`modello locale: ${body.error}`);
  const text = (body.response ?? "").trim();
  if (!text) throw new Error("il modello locale non ha risposto");
  return text;
}

/**
 * Un riassunto per file, scritto accanto all'originale come `<nome>.riassunto.md`.
 * I file senza testo (immagini, archivi) finiscono in `skipped`, non in errore:
 * un lavoro parziale è meglio di nessun lavoro.
 */
export async function runAiOp(
  op: AiOp,
  sources: string[],
  outDir?: string,
  config: AiConfig = aiConfig(),
): Promise<AiOutcome> {
  if (op !== "summarize") throw new Error(`operazione AI sconosciuta: ${op}`);

  const model = await localModel(config);
  if (!model) {
    throw new Error("nessun modello locale: avvia Ollama (ollama serve) e riprova");
  }

  const outcome: AiOutcome = { outputs: [], skipped: [] };

  for (const source of sources) {
    let content: string;
    try {
      content = (await sourceText(source)).trim();
    } catch {
      outcome.skipped.push(source);
      continue;
    }

    if (content.length === 0) {
      outcome.skipped.push(source);
      continue;
    }

    const clipped = content.length > MAX_CHARS ? content.slice(0, MAX_CHARS) : content;
    const summary = await complete({ ...config, model }, promptFor(clipped, path.basename(source)));

    const dir = outDir ? path.resolve(outDir) : path.dirname(path.resolve(source));
    await ensureDir(dir);
    const parsed = path.parse(source);
    const target = await reserveOutput(dir, `${parsed.name}.riassunto`, "md", "suffix");
    if (target.skip) {
      outcome.skipped.push(source);
      continue;
    }

    const temp = await tempPathFor(target.path);
    const body = [
      `# ${parsed.name}`,
      "",
      summary,
      "",
      "---",
      "",
      `_Riassunto di \`${path.basename(source)}\` · modello locale \`${model}\`_`,
      "",
    ].join("\n");

    try {
      await fs.writeFile(temp, body, "utf8");
      await publish(temp, target.path);
    } catch (error) {
      await fs.rm(temp, { force: true });
      throw error;
    }

    outcome.outputs.push(target.path);
  }

  if (outcome.outputs.length === 0 && outcome.skipped.length > 0 && !outcome.note) {
    outcome.note = "niente testo da riassumere";
  }
  return outcome;
}
