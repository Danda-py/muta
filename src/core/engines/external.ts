import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import type { Engine, RunInput, RunResult } from "../types.js";
import { findBinary } from "./binary.js";
import { ENGINE_CATALOG } from "./catalog.js";

export { findBinary };

/**
 * Motore esterno (FFmpeg). MUTA non lo installa e non lo scarica: se c'è
 * lo usa, altrimenti lo dichiara non disponibile e il planner lo esclude,
 * così la ruota dei formati non promette ciò che non può mantenere.
 */
export function externalBinaryEngine(config: {
  id: string;
  label: string;
  binary: string;
  input: string[];
  output: string[];
  argsFor?(input: RunInput, binaryPath: string): string[];
}): Engine {
  return {
    id: config.id,
    label: config.label,
    input: config.input,
    output: config.output,
    cost: 0,
    requires: config.binary,

    costOf(_from, to) {
      return to === "mp4" || to === "webm" || to === "mp3" ? 1 : 0;
    },

    noteOf(_from, to) {
      if (to === "gif") return "12 fps, 480 px: una GIF pesa presto";
      if (to === "mp4" || to === "webm") return "ricodifica video";
      if (to === "mp3") return "ricodifica audio";
      return undefined;
    },

    async available() {
      return (await findBinary(config.binary)) !== null;
    },

    async run(input: RunInput): Promise<RunResult> {
      const binaryPath = await findBinary(config.binary);
      if (!binaryPath) throw new Error(`${config.binary} non è installato`);

      const args = config.argsFor
        ? config.argsFor(input, binaryPath)
        : ["-hide_banner", "-loglevel", "error", "-y", "-i", input.source, input.target];

      await new Promise<void>((resolve, reject) => {
        const child = execFile(binaryPath, args, { maxBuffer: 8 * 1024 * 1024 }, (error) => {
          if (error) reject(new Error(`${config.binary}: ${error.message}`));
          else resolve();
        });
        input.signal?.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });
      });

      const stat = await fs.stat(input.target);
      input.onProgress?.(1);
      return { bytes: stat.size, warnings: [] };
    },
  };
}

/** Il catalogo FFmpeg usato dai test e dal CLI. */
export const ffmpegEngine = externalBinaryEngine({
  id: ENGINE_CATALOG.ffmpeg.id,
  label: ENGINE_CATALOG.ffmpeg.label,
  binary: ENGINE_CATALOG.ffmpeg.requires ?? "ffmpeg",
  input: ENGINE_CATALOG.ffmpeg.input,
  output: ENGINE_CATALOG.ffmpeg.output,
  argsFor(input) {
    const quality =
      input.to === "gif" ? ["-vf", "fps=12,scale=480:-1:flags=lanczos", "-loop", "0"]
      : input.to === "mp3" ? ["-c:a", "libmp3lame", "-q:a", "2"]
      : input.to === "wav" ? ["-c:a", "pcm_s16le"]
      : input.to === "webm" ? ["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0", "-c:a", "libopus"]
      : ["-c:v", "libx264", "-crf", "23", "-preset", "medium", "-c:a", "aac", "-b:a", "128k"];
    return ["-hide_banner", "-loglevel", "error", "-y", "-i", input.source, ...quality, input.target];
  },
});
