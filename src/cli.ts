#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { convertAll, resolveTarget, routeSummary, type JobEvent } from "./core/convert.js";
import { FORMATS, formatOf, parseFormatName } from "./core/formats.js";
import { planRoute } from "./core/planner.js";
import {
  BUILTIN_RECIPES,
  configDir,
  exportRecipeFile,
  findRecipe,
  importRecipeFile,
  loadRecipeFile,
  loadRecipes,
  removeRecipe,
  type Recipe,
} from "./core/recipes.js";
import { exportSheet, type SheetTarget } from "./core/sheets.js";
import { ARCHIVE_OP_LABELS, runArchiveOp, type ArchiveOp } from "./core/archives.js";
import { AI_LABEL, runAiOp } from "./core/ai.js";
import { TRANSCRIBE_LABEL, runTranscribe } from "./core/transcribe.js";
import { runOcr } from "./core/ocr.js";
import { runPdfOp, type PdfOp } from "./core/pdf.js";
import { runTool, type ToolId } from "./core/tools.js";
import { watchFolders, type WatchRule } from "./core/watch.js";
import { loadEngines } from "./core/engines/index.js";
import type { ConflictPolicy } from "./core/output.js";
import type { Category } from "./core/types.js";

const HELP = `muta — trascina un file, dimmi a cosa ti serve.

uso:
  muta convert <file...> --to <formato>        converti in un formato preciso
  muta convert <file...> --intent <ricetta>    converti secondo un'intenzione
  muta plan <file> --to <formato>              mostra la rotta e cosa perdi
  muta watch <cartella...> --intent <ricetta>  converti i file che arrivano
  muta formats                                 formati e ricette disponibili

strumenti (l'originale non viene mai modificato):
  muta tool resize <file...> [--width 1600]
  muta tool crop <file...>                   ritaglio quadrato al centro
  muta tool rotate <file...> [--angle 90]
  muta tool blur <file...> [--sigma 6]
  muta tool background <file...> [--model m.onnx]   toglie lo sfondo, esce in PNG
  muta tool merge <pdf...>                   unisce i PDF in "unito.pdf"

fogli di calcolo:
  muta sheets <file.xlsx|file.ods> --to <csv|tsv|json|pdf>

archivi:
  muta archive zip <file o cartelle...>         crea un .zip (archivio.zip o il nome del file)
  muta archive unzip <file.zip...>             estrae in una cartella accanto all'archivio
  muta archive tar <file o cartelle...>         crea un .tar
  muta archive untar <file.tar...>             estrae in una cartella

testo:
  muta ocr <immagini o PDF...>               estrae il testo (Vision su macOS, Tesseract altrove)
  muta ai <documenti...>                     riassume in locale (Ollama, o il motore incluso)
  muta transcribe <audio o video...>         trascrive con whisper.cpp → .txt e .srt

PDF:
  muta pdf compress <file...>                 riscrive la struttura, se conviene
  muta pdf text <file...>                     estrae il testo in .txt
  muta pdf pdfa <file...>                     PDF/A-2b (richiede Ghostscript)
  muta pdf merge <file...>                    unisce i PDF in "unito.pdf"
  muta pdf pages <file...>                    ogni pagina in un PNG

opzioni:
  --out <cartella>     dove scrivere (default: accanto all'originale)
  --policy <modo>      suffix | overwrite | skip | fail   (default: suffix)
  --quality <1-100>    qualità per i motori che la supportano
  --keep-metadata      conserva EXIF/GPS (default: rimossi)
  --recipe <file>      usa anche una ricetta presa da file
  --json               output leggibile da un programma

watch:
  --interval <ms>      ogni quanto guardare (default: 1000)
  --existing           converti anche i file già presenti all'avvio
  --recursive          guarda dentro le sottocartelle
  --rule <cart>=<x>    regola per sottocartella (ripetibile), es. "scansioni=archive"
  --log <file>         dove annotare le conversioni (default: <config>/logs/watch.log)
  --no-log             nessun log su file

ricette:
  muta recipes list                     incorpora e importate
  muta recipes export <id> [--out f]    scrive la ricetta su file
  muta recipes import <file>            aggiunge una ricetta alla tua libreria
  muta recipes remove <id>              toglie una ricetta importata
`;

interface Args {
  command: string;
  files: string[];
  flags: Map<string, string | boolean>;
  /** Flag ripetibili, nell'ordine in cui compaiono (`--rule`). */
  multi: Map<string, string[]>;
}

function parseArgs(argv: string[]): Args {
  const [command = "help", ...rest] = argv;
  const files: string[] = [];
  const flags = new Map<string, string | boolean>();
  const multi = new Map<string, string[]>();

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token.startsWith("--")) {
      const name = token.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags.set(name, next);
        const values = multi.get(name) ?? [];
        values.push(next);
        multi.set(name, values);
        i += 1;
      } else {
        flags.set(name, true);
      }
    } else {
      files.push(token);
    }
  }
  return { command, files, flags, multi };
}

function text(value: string | boolean | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberFlag(flags: Args["flags"], name: string): number | undefined {
  const raw = text(flags.get(name));
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`--${name} deve essere un numero`);
  return value;
}

/** Messaggi identici per CLI, watch e UI: un solo modo di raccontare un job. */
function printer(json: boolean): (event: JobEvent) => void {
  return (event) => {
    if (json) return;
    if (event.type === "started") {
      process.stdout.write(`→ ${path.basename(event.source)}: ${event.output}\n`);
    } else if (event.type === "progress") {
      return;
    } else if (event.type === "done") {
      process.stdout.write(`✓ ${path.basename(event.output)} (${event.bytes} byte)\n`);
      for (const warning of event.warnings) process.stdout.write(`    nota: ${warning}\n`);
    } else if (event.type === "skipped") {
      process.stdout.write(`- ${path.basename(event.source)}: esiste già, saltato\n`);
    } else if (event.type === "failed") {
      process.stderr.write(`✗ ${path.basename(event.source)}: ${event.error}\n`);
    }
  };
}

/** Ricette: quelle importate, più eventuali file passati con --recipe. */
async function recipesFor(flags: Args["flags"]): Promise<Recipe[]> {
  const imported = await loadRecipes();
  const file = text(flags.get("recipe"));
  if (!file) return imported;
  const single = await loadRecipeFile(path.resolve(file));
  return [single, ...imported];
}

async function recipesCommand(args: Args): Promise<number> {
  const [action = "list", target] = args.files;

  if (action === "list") {
    const imported = await loadRecipes();
    const importedIds = new Set(imported.map((recipe) => recipe.id));
    process.stdout.write("incorporate:\n");
    for (const recipe of BUILTIN_RECIPES) {
      process.stdout.write(`  ${recipe.id.padEnd(10)} ${recipe.label} — ${recipe.description}\n`);
    }
    process.stdout.write(`\nimportate (${imported.length}):\n`);
    if (imported.length === 0) {
      process.stdout.write("  nessuna — usa `muta recipes import <file.json>`\n");
    }
    for (const recipe of imported) {
      const mark = importedIds.has(recipe.id) ? " " : "?";
      process.stdout.write(`  ${recipe.id.padEnd(10)} ${recipe.label}${mark}\n`);
      for (const rule of recipe.rules) {
        process.stdout.write(`             ${rule.category.join("/")} → ${rule.target}\n`);
      }
    }
    return 0;
  }

  if (action === "export") {
    if (!target) throw new Error("serve una ricetta: muta recipes export <id> --out <file>");
    const result = await exportRecipeFile(target, text(args.flags.get("out")));
    process.stdout.write(`${result.path}\n`);
    return 0;
  }

  if (action === "import") {
    if (!target) throw new Error("serve un file: muta recipes import <file.json>");
    const result = await importRecipeFile(target);
    process.stdout.write(`✓ ${result.recipe.id} → ${result.path}\n`);
    return 0;
  }

  if (action === "remove") {
    if (!target) throw new Error("serve una ricetta: muta recipes remove <id>");
    const removed = await removeRecipe(target);
    process.stdout.write(removed ? `rimossa: ${target}\n` : `non c'era: ${target}\n`);
    return removed ? 0 : 1;
  }

  throw new Error(`azione sconosciuta: ${action}`);
}

/** `--rule "scansioni=archive"`: una cartella, un intento o un formato. */
function parseWatchRule(spec: string, recipes: Recipe[]): WatchRule {
  const separator = spec.indexOf("=");
  if (separator <= 0 || separator === spec.length - 1) {
    throw new Error(`regola non valida: "${spec}" — usa "cartella=ricetta" (es. "scansioni=archive")`);
  }
  const match = spec.slice(0, separator).trim();
  const target = spec.slice(separator + 1).trim();

  if (findRecipe(target, recipes)) return { match, intent: target };
  const format = parseFormatName(target);
  if (format) return { match, to: format.id };
  throw new Error(`"${target}" non è né una ricetta né un formato (regola: ${spec})`);
}

async function watchCommand(args: Args): Promise<number> {
  if (args.files.length === 0) {
    throw new Error("serve almeno una cartella: muta watch <cartella...> --intent <ricetta>");
  }
  const dirs = args.files.map((dir) => path.resolve(dir));
  for (const dir of dirs) {
    const stat = await fs.stat(dir).catch(() => null);
    if (!stat?.isDirectory()) throw new Error(`non è una cartella: ${dir}`);
  }

  const intent = text(args.flags.get("intent"));
  const to = text(args.flags.get("to"));
  const recursive = args.flags.has("recursive");
  const recipes = await recipesFor(args.flags);
  const rules = (args.multi.get("rule") ?? []).map((spec) => parseWatchRule(spec, recipes));

  if (!intent && !to && rules.length === 0) throw new Error("serve --intent oppure --to (o delle --rule)");
  if (intent && !findRecipe(intent, recipes)) throw new Error(`ricetta sconosciuta: ${intent}`);
  for (const rule of rules) {
    if (rule.intent && !findRecipe(rule.intent, recipes)) throw new Error(`ricetta sconosciuta: ${rule.intent}`);
  }

  const interval = Number(text(args.flags.get("interval")) ?? 1000);
  const explicitLog = text(args.flags.get("log"));
  const logFile = args.flags.has("no-log")
    ? undefined
    : explicitLog
      ? path.resolve(explicitLog)
      : path.join(configDir(), "logs", "watch.log");
  const json = args.flags.has("json");

  const watcher = watchFolders({
    dirs,
    intent,
    to,
    outDir: text(args.flags.get("out")),
    policy: (text(args.flags.get("policy")) ?? "suffix") as ConflictPolicy,
    options: {
      stripMetadata: !args.flags.has("keep-metadata"),
      ...(text(args.flags.get("quality")) ? { quality: Number(text(args.flags.get("quality"))) } : {}),
    },
    recipes,
    intervalMs: Number.isFinite(interval) && interval > 0 ? interval : 1000,
    includeExisting: args.flags.has("existing"),
    recursive,
    rules,
    logFile,
    onEvent: printer(json),
  });

  process.stdout.write(`sorveglio ${dirs.join(", ")}${recursive ? " (con sottocartelle)" : ""} — Ctrl+C per fermare\n`);
  for (const rule of rules) {
    process.stdout.write(`  regola: ${rule.match || "."} → ${rule.intent ?? rule.to}\n`);
  }
  if (logFile) process.stdout.write(`  log: ${logFile}\n`);
  watcher.start();
  await new Promise<void>((resolve) => {
    const stop = () => {
      process.stdout.write("\nfermo il sorvegliante\n");
      void watcher.stop().then(resolve);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  if (args.command === "help" || args.flags.has("help")) {
    process.stdout.write(HELP);
    return 0;
  }

  if (args.command === "formats") {
    const byCategory = new Map<Category, string[]>();
    for (const format of FORMATS) {
      if (!byCategory.has(format.category)) byCategory.set(format.category, []);
      byCategory.get(format.category)!.push(format.id);
    }
    for (const [category, ids] of byCategory) {
      process.stdout.write(`${category.padEnd(12)} ${ids.join(", ")}\n`);
    }
    process.stdout.write("\nricette:\n");
    for (const recipe of BUILTIN_RECIPES) {
      process.stdout.write(`  ${recipe.id.padEnd(10)} ${recipe.label} — ${recipe.description}\n`);
    }
    return 0;
  }

  if (args.command === "recipes") return recipesCommand(args);

  if (args.command === "watch") return watchCommand(args);

  if (args.command === "plan") {
    const file = args.files[0];
    if (!file) throw new Error("serve un file: muta plan <file> --to <formato>");
    const sourceFormat = formatOf(file);
    if (!sourceFormat) throw new Error(`estensione non riconosciuta: ${file}`);
    const { target } = resolveTarget(sourceFormat.category, {
      to: text(args.flags.get("to")),
      intent: text(args.flags.get("intent")),
      recipes: await recipesFor(args.flags),
    });
    const targetFormat = parseFormatName(target);
    if (!targetFormat) throw new Error(`formato sconosciuto: ${target}`);
    const route = await planRoute(await loadEngines(), sourceFormat.id, targetFormat.id);

    if (args.flags.has("json")) {
      process.stdout.write(`${JSON.stringify({ route, from: sourceFormat.id, to: targetFormat.id }, null, 2)}\n`);
      return route ? 0 : 2;
    }
    if (!route) {
      process.stderr.write(`nessuna rotta da ${sourceFormat.id} a ${targetFormat.id}\n`);
      return 2;
    }
    process.stdout.write(`${routeSummary(route, sourceFormat.id, targetFormat.id)}\n`);
    for (const step of route.steps) {
      process.stdout.write(`  ${step.from} → ${step.to} · ${step.engine}` +
        (step.note ? ` · ${step.note}` : "") + "\n");
    }
    if (route.warnings.length > 0) {
      process.stdout.write("cosa perdi:\n");
      for (const warning of route.warnings) process.stdout.write(`  - ${warning}\n`);
    }
    return 0;
  }

  if (args.command === "tool") {
    const [name, ...sources] = args.files;
    if (!name) throw new Error("serve uno strumento: resize, crop, rotate, blur, background, merge");
    if (sources.length === 0) throw new Error("servono dei file: muta tool crop <file...>");
    const outcome = await runTool({
      tool: name as ToolId,
      sources: sources.map((file) => path.resolve(file)),
      outDir: text(args.flags.get("out")),
      width: numberFlag(args.flags, "width"),
      angle: numberFlag(args.flags, "angle"),
      sigma: numberFlag(args.flags, "sigma"),
      tolerance: numberFlag(args.flags, "tolerance"),
      model: text(args.flags.get("model")),
    });
    if (args.flags.has("json")) {
      process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
      return 0;
    }
    for (const output of outcome.outputs) process.stdout.write(`✓ ${output}\n`);
    for (const skipped of outcome.skipped) process.stdout.write(`- saltato ${path.basename(skipped)}\n`);
    return 0;
  }

  if (args.command === "archive") {
    const [op, ...sources] = args.files;
    if (!op || !["zip", "unzip", "tar", "untar"].includes(op)) {
      throw new Error("serve l'operazione: zip, unzip, tar, untar");
    }
    if (sources.length === 0) throw new Error(`servono dei file: muta archive ${op} <file...>`);
    const outcome = await runArchiveOp(
      op as ArchiveOp,
      sources.map((file) => path.resolve(file)),
      text(args.flags.get("out")),
    );
    if (args.flags.has("json")) process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
    else {
      process.stdout.write(`${ARCHIVE_OP_LABELS[op as ArchiveOp]}\n`);
      for (const output of outcome.outputs) process.stdout.write(`✓ ${output}\n`);
      if (outcome.note) process.stdout.write(`- ${outcome.note}\n`);
      for (const skipped of outcome.skipped) process.stdout.write(`- saltato ${path.basename(skipped)}\n`);
    }
    return 0;
  }

  if (args.command === "ocr") {
    if (args.files.length === 0) throw new Error("servono immagini o PDF: muta ocr <file...>");
    const outcome = await runOcr(
      args.files.map((file) => path.resolve(file)),
      text(args.flags.get("out")),
    );
    if (args.flags.has("json")) process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
    else {
      for (const output of outcome.outputs) process.stdout.write(`✓ ${output}\n`);
      if (outcome.note) process.stdout.write(`- ${outcome.note}\n`);
      for (const skipped of outcome.skipped) process.stdout.write(`- saltato ${path.basename(skipped)}\n`);
    }
    return 0;
  }

  if (args.command === "transcribe") {
    if (args.files.length === 0) throw new Error("servono audio o video: muta transcribe <file...>");
    const outcome = await runTranscribe(
      args.files.map((file) => path.resolve(file)),
      text(args.flags.get("out")),
    );
    if (args.flags.has("json")) process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
    else {
      process.stdout.write(`${TRANSCRIBE_LABEL}\n`);
      for (const output of outcome.outputs) process.stdout.write(`✓ ${output}\n`);
      if (outcome.note) process.stdout.write(`- ${outcome.note}\n`);
      for (const skipped of outcome.skipped) process.stdout.write(`- saltato ${path.basename(skipped)}\n`);
    }
    return 0;
  }

  if (args.command === "ai") {
    if (args.files.length === 0) throw new Error("servono dei documenti: muta ai <file...>");
    const outcome = await runAiOp(
      "summarize",
      args.files.map((file) => path.resolve(file)),
      text(args.flags.get("out")),
    );
    if (args.flags.has("json")) process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
    else {
      process.stdout.write(`${AI_LABEL}\n`);
      for (const output of outcome.outputs) process.stdout.write(`✓ ${output}\n`);
      if (outcome.note) process.stdout.write(`- ${outcome.note}\n`);
      for (const skipped of outcome.skipped) process.stdout.write(`- saltato ${path.basename(skipped)}\n`);
    }
    return 0;
  }

  if (args.command === "pdf") {
    const [op, ...sources] = args.files;
    if (!op || !["compress", "text", "pdfa", "merge", "pages"].includes(op)) {
      throw new Error("serve l'operazione: compress, text, pdfa, merge, pages");
    }
    if (sources.length === 0) throw new Error("servono dei PDF: muta pdf text <file...>");
    const outcome = await runPdfOp(
      op as PdfOp,
      sources.map((file) => path.resolve(file)),
      text(args.flags.get("out")),
    );
    if (args.flags.has("json")) process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
    else {
      for (const output of outcome.outputs) process.stdout.write(`✓ ${output}\n`);
      if (outcome.note) process.stdout.write(`- ${outcome.note}\n`);
      for (const skipped of outcome.skipped) process.stdout.write(`- saltato ${path.basename(skipped)}\n`);
    }
    return 0;
  }

  if (args.command === "sheets") {
    if (args.files.length === 0) throw new Error("serve un file .xlsx o .ods");
    const to = text(args.flags.get("to")) ?? "csv";
    if (!["csv", "tsv", "json", "pdf"].includes(to)) {
      throw new Error(`--to accetta csv, tsv, json o pdf (non "${to}")`);
    }
    for (const source of args.files) {
      const output = await exportSheet(
        path.resolve(source),
        to as SheetTarget,
        text(args.flags.get("out")),
      );
      process.stdout.write(`✓ ${path.basename(source)} → ${output}\n`);
    }
    return 0;
  }

  if (args.command === "convert") {
    if (args.files.length === 0) throw new Error("nessun file da convertire");
    const json = args.flags.has("json");
    const policy = (text(args.flags.get("policy")) ?? "suffix") as ConflictPolicy;
    const quality = text(args.flags.get("quality"));
    const intent = text(args.flags.get("intent"));
    const recipes = await recipesFor(args.flags);
    if (intent && !findRecipe(intent, recipes)) throw new Error(`ricetta sconosciuta: ${intent}`);

    const results = await convertAll(
      args.files.map((file) => path.resolve(file)),
      {
        to: text(args.flags.get("to")),
        intent,
        recipes,
        outDir: text(args.flags.get("out")),
        policy,
        options: {
          ...(quality ? { quality: Number(quality) } : {}),
          stripMetadata: !args.flags.has("keep-metadata"),
        },
        onEvent: printer(json),
      },
    );

    if (json) {
      process.stdout.write(`${JSON.stringify(
        results.map((result) => ({
          source: result.source,
          output: result.output,
          bytes: result.bytes,
          warnings: result.warnings,
          steps: result.route.steps.length,
        })),
        null,
        2,
      )}\n`);
    }
    const failed = args.files.length - results.length;
    return failed > 0 ? 1 : 0;
  }

  process.stderr.write(`comando sconosciuto: ${args.command}\n\n${HELP}`);
  return 2;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`errore: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  },
);
