import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findBinary } from "./engines/binary.js";
import { ensureDir, publish, reserveOutput } from "./output.js";

/**
 * Trascrizione locale con whisper.cpp.
 *
 * Come FFmpeg, Ghostscript e Tesseract: MUTA non scarica pesi e non impacchetta
 * un runtime audio, ma se `whisper-cli` e un modello `ggml-*.bin` ci sono li usa.
 * Il modello è grosso (da 75 MB a 1,5 GB), quindi la scelta di quale scaricare
 * resta dell'utente: `MUTA_WHISPER_MODEL=/percorso/ggml-base.bin`.
 *
 * Se manca uno dei due la voce «Trascrivi» è disabilitata e lo dice: nessuna
 * promessa, stessa regola del resto dell'app.
 */

export const TRANSCRIBE_LABEL = "Trascrivi";
export const TRANSCRIBE_HINT = "whisper.cpp";

export interface TranscribeOutcome {
  outputs: string[];
  skipped: string[];
  note?: string;
}

export interface WhisperSetup {
  binary: string;
  model: string;
}

/** I nomi con cui whisper.cpp si installa, in ordine di preferenza. */
const BINARIES = ["whisper-cli", "whisper-cpp", "whisper"];

const MODEL_DIRS = [
  path.join(os.homedir(), ".cache", "whisper"),
  path.join(os.homedir(), "whisper.cpp", "models"),
  "/opt/homebrew/share/whisper.cpp/models",
  "/usr/local/share/whisper.cpp/models",
  "/usr/share/whisper.cpp/models",
];

const FAVOURITE_MODEL = /ggml-(base|small|medium)[^/]*\.bin$/;

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function resolveBinary(): Promise<string | null> {
  const explicit = process.env.MUTA_WHISPER_CLI?.trim();
  if (explicit) return (await exists(explicit)) ? explicit : null;
  for (const name of BINARIES) {
    const found = await findBinary(name);
    if (found) return found;
  }
  return null;
}

async function resolveModel(): Promise<string | null> {
  const explicit = process.env.MUTA_WHISPER_MODEL?.trim();
  if (explicit) return (await exists(explicit)) ? explicit : null;

  let best: string | null = null;
  for (const dir of MODEL_DIRS) {
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.endsWith(".bin")) continue;
      const file = path.join(dir, entry);
      // Un `base` è il compromesso giusto per un'app: veloce e leggibile.
      if (FAVOURITE_MODEL.test(entry)) return file;
      best ??= file;
    }
  }
  return best;
}

export async function whisperSetup(): Promise<WhisperSetup | null> {
  const [binary, model] = await Promise.all([resolveBinary(), resolveModel()]);
  return binary && model ? { binary, model } : null;
}

function run(binary: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { maxBuffer: 16 * 1024 * 1024 }, (error, _stdout, stderr) => {
      if (error) reject(new Error(`whisper: ${(stderr || error.message).trim().split("\n")[0]}`));
      else resolve();
    });
  });
}

/**
 * Un file audio o video alla volta: whisper.cpp è CPU-bound, e due modelli in
 * parallelo su una macchina normale finiscono più tardi di uno in fila.
 */
export async function runTranscribe(sources: string[], outDir?: string): Promise<TranscribeOutcome> {
  const setup = await whisperSetup();
  if (!setup) {
    throw new Error("serve whisper.cpp: installa whisper-cli e un modello ggml (MUTA_WHISPER_MODEL)");
  }

  const outcome: TranscribeOutcome = { outputs: [], skipped: [] };

  for (const source of sources) {
    const dir = outDir ? path.resolve(outDir) : path.dirname(path.resolve(source));
    await ensureDir(dir);

    const parsed = path.parse(source);
    const stamp = `${process.pid}-${Date.now().toString(36)}`;
    const scratch = path.join(dir, `.${parsed.name}.muta-whisper-${stamp}`);

    try {
      await run(setup.binary, [
        "-m",
        setup.model,
        "-f",
        path.resolve(source),
        "-otxt",
        "-osrt",
        "-of",
        scratch,
      ]);
    } catch (error) {
      outcome.skipped.push(source);
      if (!outcome.note) outcome.note = error instanceof Error ? error.message : String(error);
      continue;
    }

    for (const [suffix, ext] of [
      [".trascrizione", "txt"],
      [".trascrizione", "srt"],
    ] as const) {
      const produced = `${scratch}.${ext}`;
      if (!(await exists(produced))) continue;
      const target = await reserveOutput(dir, `${parsed.name}${suffix}`, ext, "suffix");
      if (target.skip) {
        await fs.rm(produced, { force: true });
        continue;
      }
      try {
        await publish(produced, target.path);
        outcome.outputs.push(target.path);
      } catch {
        await fs.rm(produced, { force: true });
      }
    }

    await fs.rm(scratch, { force: true }).catch(() => undefined);
  }

  if (outcome.outputs.length === 0 && outcome.skipped.length > 0 && !outcome.note) {
    outcome.note = "niente da trascrivere";
  }
  return outcome;
}
