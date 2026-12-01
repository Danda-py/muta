import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runTranscribe, whisperSetup } from "../src/core/transcribe.js";

/**
 * whisper.cpp non si installa in CI: qui il binario è uno script che scrive gli
 * stessi file che scriverebbe il vero whisper-cli. Conta il contratto — quali
 * argomenti partono, dove finiscono .txt e .srt, cosa succede senza modello.
 */

let dir: string;
let stub: string;
const saved = { cli: process.env.MUTA_WHISPER_CLI, model: process.env.MUTA_WHISPER_MODEL };

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-whisper-"));
  stub = path.join(dir, "whisper-cli");
  await fs.writeFile(
    stub,
    [
      "#!/bin/sh",
      'of=""; input=""; model=""',
      'while [ $# -gt 0 ]; do',
      '  case "$1" in',
      '    -m) model="$2"; shift 2;;',
      '    -f) input="$2"; shift 2;;',
      '    -of) of="$2"; shift 2;;',
      "    *) shift;;",
      "  esac",
      "done",
      'if [ -d "$input" ]; then echo "input non valido" >&2; exit 1; fi',
      'printf "trascrizione di %s con %s\\n" "$input" "$model" > "$of.txt"',
      'printf "1\\n00:00:00,000 --> 00:00:01,000\\nciao\\n" > "$of.srt"',
    ].join("\n"),
    "utf8",
  );
  await fs.chmod(stub, 0o755);
});

beforeEach(async () => {
  const model = path.join(dir, "ggml-base.bin");
  await fs.writeFile(model, "pesi finti", "utf8");
  process.env.MUTA_WHISPER_CLI = stub;
  process.env.MUTA_WHISPER_MODEL = model;
});

afterEach(async () => {
  if (saved.cli === undefined) delete process.env.MUTA_WHISPER_CLI;
  else process.env.MUTA_WHISPER_CLI = saved.cli;
  if (saved.model === undefined) delete process.env.MUTA_WHISPER_MODEL;
  else process.env.MUTA_WHISPER_MODEL = saved.model;
});

afterAll(async () => {
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Handle aperti su Windows: non è un motivo per far fallire il test.
  }
});

describe("trascrizione locale", () => {
  it("trova binario e modello", async () => {
    const setup = await whisperSetup();
    expect(setup?.binary).toBe(stub);
    expect(setup?.model).toMatch(/ggml-base\.bin$/);
  });

  // Lo stub è uno script `sh`: su Windows non si esegue, e il binario vero
  // di whisper.cpp lì ha un altro nome. Le altre prove restano portabili.
  const stubOnly = process.platform === "win32" ? it.skip : it;

  stubOnly("produce un .txt e un .srt accanto all'originale", async () => {
    const audio = path.join(dir, "intervista.mp3");
    await fs.writeFile(audio, "non è audio vero", "utf8");

    const outcome = await runTranscribe([audio], dir);

    expect(outcome.outputs.sort()).toEqual([
      path.join(dir, "intervista.trascrizione.srt"),
      path.join(dir, "intervista.trascrizione.txt"),
    ]);
    expect(await fs.readFile(path.join(dir, "intervista.trascrizione.txt"), "utf8")).toContain(
      "intervista.mp3",
    );
    const srt = await fs.readFile(path.join(dir, "intervista.trascrizione.srt"), "utf8");
    expect(srt).toContain("00:00:00,000 --> 00:00:01,000");
  });

  it("senza modello lo dice, invece di produrre un file vuoto", async () => {
    process.env.MUTA_WHISPER_MODEL = path.join(dir, "modello-che-non-c-e.bin");
    expect(await whisperSetup()).toBeNull();
    await expect(runTranscribe([path.join(dir, "x.mp3")])).rejects.toThrow(/whisper\.cpp/);
  });

  stubOnly("un file che whisper rifiuta finisce tra i saltati", async () => {
    const broken = path.join(dir, "rotto.wav");
    await fs.mkdir(broken);
    const outcome = await runTranscribe([broken], dir);
    expect(outcome.outputs).toHaveLength(0);
    expect(outcome.skipped).toEqual([broken]);
    expect(outcome.note).toBeTruthy();
  });
});
