import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, publish, reserveOutput, tempPathFor } from "./output.js";

/**
 * Modelli locali: riassunto di documenti con un modello che gira sulla
 * macchina dell'utente, senza rete e senza account.
 *
 * Due motori, in quest'ordine: Ollama su `127.0.0.1` se è in ascolto, altrimenti
 * un riassunto estrattivo incluso nel programma (nessun peso da scaricare,
 * nessun processo da avviare, nessuna attesa). Così la voce non è mai spenta e
 * non promette un modello che non c'è: se Ollama manca, il risultato lo dice.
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
  /** Chi ha scritto il riassunto: il server locale o il motore incluso. */
  engine?: AiEngine;
}

export type AiEngine = "ollama" | "incluso";

export const AI_LABEL = "Riassumi";
export const AI_HINT = "modello locale";
export const FALLBACK_LABEL = "modello incluso";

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

/* ------------------------------------------------- riassunto senza modello */

/**
 * Parole che non dicono di cosa parla un testo. Toglierle non è eleganza: se
 * restano, "della" e "sono" pesano quanto i termini che contano e il riassunto
 * sceglie le frasi sbagliate.
 */
const STOPWORDS = new Set(
  (
    "a ad al alla alle allo agli ai anche che chi ci come con cosa da dal dalla dalle dallo dei del " +
    "della delle dello dentro di e ed era essere fra gli ha hanno il in lo ma mi nei nel nella nelle " +
    "nello non o per più può quale quando se sei sia siamo sono su sul sulla tra un una uno " +
    "the and are as at be been but by for from had has have her his how into its of on or our " +
    "she than that the their them then there these they this was were what when where which who will with you your "
  ).split(" "),
);

const SENTENCE_MIN = 25;
/** Oltre questa lunghezza una frase non è più un punto, è un paragrafo. */
const SENTENCE_MAX = 320;

function plainText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_>|]/g, " ")
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ");
}

function sentencesOf(text: string): string[] {
  return plainText(text)
    .split(/(?<=[.!?])\s+|\n{2,}/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= SENTENCE_MIN && sentence.length <= SENTENCE_MAX);
}

function wordsOf(text: string): string[] {
  const words = text.toLowerCase().match(/[a-zà-öø-ÿ0-9']{3,}/gi) ?? [];
  return words.filter((word) => !STOPWORDS.has(word));
}

function shorten(sentence: string, limit = 200): string {
  if (sentence.length <= limit) return sentence;
  const cut = sentence.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * Riassunto estrattivo: sceglie le frasi che contengono i termini più ricorrenti
 * del documento, lasciandole nell'ordine in cui compaiono. Non inventa niente e
 * non riscrive: per questo è il ripiego giusto quando manca un modello vero.
 */
export function localSummary(text: string, maxPoints = 5): string {
  const sentences = sentencesOf(text);
  if (sentences.length === 0) {
    const clean = plainText(text).trim().replace(/\s+/g, " ");
    return clean ? `- ${shorten(clean, 240)}` : "";
  }

  const frequency = new Map<string, number>();
  for (const sentence of sentences) {
    for (const word of wordsOf(sentence)) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  }

  const seen = new Set<string>();
  const scored = sentences.map((sentence, index) => {
    const words = wordsOf(sentence);
    const weight = words.reduce((total, word) => total + (frequency.get(word) ?? 0), 0);
    // Il peso si divide per la lunghezza: una frase lunga non deve vincere solo
    // perché contiene più parole.
    const score = weight / Math.sqrt(Math.max(words.length, 1));
    // Le prime frasi di un documento dicono già di cosa si tratta.
    const lead = index < 3 ? 1.15 : 1;
    return { sentence, index, score: score * lead };
  });

  const chosen = [...scored]
    .sort((left, right) => right.score - left.score)
    .filter((entry) => {
      const key = entry.sentence.toLowerCase().slice(0, 60);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, Math.max(1, maxPoints))
    .sort((left, right) => left.index - right.index);

  return chosen.map((entry) => `- ${shorten(entry.sentence)}`).join("\n");
}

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
  const engine: AiEngine = model ? "ollama" : "incluso";

  const outcome: AiOutcome = { outputs: [], skipped: [], engine };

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
    const summary = model
      ? await complete({ ...config, model }, promptFor(clipped, path.basename(source)))
      : localSummary(clipped);
    if (!summary.trim()) {
      outcome.skipped.push(source);
      continue;
    }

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
      `_Riassunto di \`${path.basename(source)}\` · ${model ? `modello locale \`${model}\`` : `riassunto ${FALLBACK_LABEL}`}_`,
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
