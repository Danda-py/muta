import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  screen,
  Tray,
  type MenuItemConstructorOptions,
} from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Engine } from "../core/types.js";
import { ENGINE_CATALOG, availableTargets } from "../core/engines/catalog.js";
import { findBinary } from "../core/engines/binary.js";
import { ARCHIVE_OP_LABELS, runArchiveOp, type ArchiveOp } from "../core/archives.js";
import { PDF_OP_LABELS, pdfOpAvailable, runPdfOp, type PdfOp } from "../core/pdf.js";
import { AI_HINT, AI_LABEL, FALLBACK_LABEL, localModel, runAiOp } from "../core/ai.js";
import { shouldCheckForUpdates } from "../core/updates.js";
import type { AppUpdater } from "electron-updater";
import {
  TRANSCRIBE_HINT,
  TRANSCRIBE_LABEL,
  runTranscribe,
  whisperSetup,
} from "../core/transcribe.js";
import { OCR_LABEL, ocrEngine, runOcr } from "../core/ocr.js";
import { previewFile } from "../core/preview.js";
import { exportSheet, type SheetTarget } from "../core/sheets.js";
import { listRecipes, loadRecipes, type Recipe } from "../core/recipes.js";
import { runTool, TOOL_LABELS, type ToolId } from "../core/tools.js";
import { watchFileDrags, type DragWatcher } from "./dragwatch.js";
import { collectPaths, planSources } from "./plan.js";
import { QueueRunner, type QueueItem, type RunEntry, type RunSettings } from "./queue.js";

/**
 * Processo principale: tiene la ruota, espone il core al renderer via IPC e
 * possiede la coda. Il renderer non vede né il filesystem né Node: riceve
 * solo dati serializzabili, e questo è ciò che rende la ruota una vista del
 * core e non una seconda implementazione delle conversioni.
 *
 * Non c'è nessuna finestra dell'applicazione: la ruota **è** la finestra.
 * Un anello trasparente, senza cornice, sempre in primo piano, su cui si
 * trascinano i file; gli intenti compaiono attorno mentre trascini e la
 * conversione parte al rilascio. Quando la nascondi non resta nessun processo
 * di rendering: solo l'icona nella barra di sistema e le scorciatoie.
 *
 * `CommandOrControl+Shift+M` mostra o nasconde la ruota, `CommandOrControl+
 * Alt+1..9` convertono con un intento senza aprire niente.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
/** Combinazione di partenza, se né l'ambiente né le impostazioni dicono altro. */
const SHORTCUT = "CommandOrControl+Shift+M";

/** La combinazione preferita: ambiente (per le prove) → impostazioni → default. */
function preferredShortcut(): string {
  return process.env.MUTA_SHORTCUT?.trim() || stored.shortcut || SHORTCUT;
}

/** Lato della finestra della ruota: il disegno (540 px) più 10 px per lato. */
const RING_SIZE = 560;

/**
 * Accelerazione hardware. Con la ruota nascosta MUTA non disegna niente, ma il
 * processo GPU di Chromium esiste lo stesso; senza accelerazione non nasce.
 * La ruota è DOM e SVG, non canvas né 3D: la fluidità è misurata, non
 * supposta, e i numeri stanno nel README. `MUTA_GPU=1` riaccende tutto per
 * chi ha una ragione per farlo.
 *
 * Tenere il processo GPU dentro il principale (`in-process-gpu`) toglie un
 * processo intero — ~28 MB a riposo, ~32 MB con la ruota aperta — e non cambia
 * la cadenza dei frame misurata sulla ruota, nemmeno durante una conversione.
 */
if (process.env.MUTA_GPU !== "1") {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("in-process-gpu");
}

/** La ruota: l'unica finestra dell'app. */
let ring: BrowserWindow | null = null;
/** Vero mentre la ruota sta sparendo in dissolvenza. */
let ringClosing = false;
/** La combinazione presa davvero, che può non essere quella preferita. */
let activeShortcut: string | null = null;
let shortcutWarned = false;
/** Dove il programma ha appena spostato la ruota: quel "moved" non è dell'utente. */
let expectedPosition: { x: number; y: number } | null = null;

/**
 * Un intento per tasto: la ricetta numero n della lista prende il tasto n.
 * Le cifre partono da 1 e si fermano a 9; i numeri sono ⌥⌘ e non ⇧⌘ perché
 * su macOS ⇧⌘3, ⇧⌘4 e ⇧⌘5 sono già gli screenshot di sistema e non si
 * potrebbero registrare.
 */
const INTENT_SHORTCUT_PREFIX = "CommandOrControl+Alt+";
const MAX_INTENT_SHORTCUTS = 9;
/** Ricette numerate, nell'ordine in cui la ruota le mostra. */
let intentRecipes: Recipe[] = [];
/** ricetta → combinazione presa davvero (solo se era libera). */
const intentShortcuts = new Map<string, string>();

let tray: Tray | null = null;
let runner: QueueRunner | null = null;
let running = false;
let quitRequested = false;
let startupPaths: string[] = [];

/**
 * L'aggancio ai trascinamenti di sistema e il segnale del rilascio. La ruota
 * può comparire da sola, ma solo se nessuno la sta già usando: il tasto e il
 * menu restano la strada esplicita, questa è la cortesia.
 */
let dragWatcher: DragWatcher | null = null;
/** Quando è partito il trascinamento che ha aperto la ruota (0: non l'ha aperta lei). */
let dragOpenedAt = 0;
/** L'ultimo rilascio ricevuto dalla ruota: se il file è caduto qui, non si nasconde. */
let dropReceivedAt = 0;
let dragHideTimer: NodeJS.Timeout | null = null;

/**
 * Preferenze in `<userData>/settings.json`: posizione della ruota, se resta
 * sempre visibile, la combinazione scelta e l'intento usato quando si rilascia
 * al centro dell'anello.
 */
interface StoredSettings {
  x?: number;
  y?: number;
  always?: boolean;
  shortcut?: string;
  position?: "corner" | "center" | "current";
  defaultIntent?: string;
  /** Bordo di conferma dopo un lavoro riuscito. */
  glow?: boolean;
  /** Controllo degli aggiornamenti all'avvio (solo app installata). */
  updates?: boolean;
}
let stored: StoredSettings = {};
let placeTimer: NodeJS.Timeout | null = null;
let settingsWindow: BrowserWindow | null = null;

/**
 * Motori caricati su richiesta. `sharp`, `pdfkit`, `docx` e `mammoth` sono la
 * parte pesante dell'app: finché non si converte qualcosa non servono, e per
 * disegnare gli intenti basta il catalogo.
 */
let enginesPromise: Promise<Engine[]> | null = null;

function enginesNow(): Promise<Engine[]> {
  enginesPromise ??= import("../core/engines/index.js").then((module) => module.loadEngines());
  return enginesPromise;
}

interface Settings {
  to?: string;
  intent?: string;
  outDir?: string;
  policy?: "suffix" | "overwrite" | "skip" | "fail";
  quality?: number;
  keepMetadata?: boolean;
}

type Reply<T> = { ok: true; data: T } | { ok: false; error: string };

function reply<T>(data: T): Reply<T> {
  return { ok: true, data };
}

function failure(error: unknown): Reply<never> {
  return { ok: false, error: error instanceof Error ? error.message : String(error) };
}

/**
 * Le famiglie del fronte della ruota: ogni settore apre la sua sotto-corona
 * di formati. Solo quelli che un motore disponibile sa produrre — se FFmpeg
 * non c'è, "Audio e video" resta visibile ma vuota e lo dice, invece di
 * sparire come se il formato non esistesse.
 */
interface RingOption {
  id: string;
  label: string;
}

interface RingAction {
  id: string;
  label: string;
  available: boolean;
  note?: string;
  /** Terzo anello: il formato, la misura, l'angolo. Senza, l'azione agisce subito. */
  options?: RingOption[];
}

/** «Converti» è sempre un'azione con i formati come terzo anello. */
function convertAction(targets: string[], note?: string): RingAction {
  return {
    id: "convert",
    label: "Converti",
    available: targets.length > 0,
    note: targets.length > 0 ? note : (note ?? "nessun motore"),
    options: targets.map((target) => ({ id: target, label: target })),
  };
}

async function ringFamilies(): Promise<
  { id: string; label: string; actions: RingAction[]; note?: string }[]
> {
  const ffmpeg = await findBinary("ffmpeg");
  const ghostscript = await findBinary("gs");
  const pages = await pdfOpAvailable("pages");
  const ocr = Boolean(await ocrEngine());
  // Un modello locale è opzionale come FFmpeg: se non c'è, la voce resta
  // visibile e dice cosa avviare, invece di sparire senza spiegazione.
  const model = await localModel();
  // Whisper è opzionale allo stesso modo: binario + modello, altrimenti la
  // voce spiega cosa manca invece di sparire.
  const whisper = await whisperSetup();

  return [
    {
      id: "image",
      label: "Immagini",
      actions: [
        convertAction(ENGINE_CATALOG.image.output),
        {
          id: "resize",
          label: "Ridimensiona",
          available: true,
          options: [
            { id: "1600", label: "1600 px" },
            { id: "800", label: "800 px" },
            { id: "400", label: "400 px" },
          ],
        },
        { id: "crop", label: "Ritaglia", available: true },
        {
          id: "rotate",
          label: "Ruota",
          available: true,
          options: [
            { id: "90", label: "90°" },
            { id: "180", label: "180°" },
            { id: "270", label: "270°" },
          ],
        },
        {
          id: "blur",
          label: "Sfoca",
          available: true,
          options: [
            { id: "3", label: "lieve" },
            { id: "6", label: "media" },
            { id: "12", label: "forte" },
          ],
        },
        // Senza modelli da scaricare: toglie un fondo pieno e lascia un PNG
        // trasparente. Su uno sfondo non uniforme dice che non può, invece
        // di restituire un ritaglio approssimativo.
        { id: "background", label: "Sfondo", available: true, note: "fondo pieno → PNG trasparente" },
      ],
    },
    {
      id: "document",
      label: "Documenti",
      actions: [
        convertAction(ENGINE_CATALOG.document.output),
        {
          id: "ai",
          label: AI_LABEL,
          // Sempre disponibile: senza Ollama riassume il motore incluso.
          available: true,
          note: model ? `${AI_HINT} · ${model}` : FALLBACK_LABEL,
        },
      ],
    },
    {
      id: "pdf",
      label: "PDF",
      actions: [
        { id: "compress", label: "Comprimi", available: true },
        { id: "text", label: "Testo", available: true },
        {
          id: "pdfa",
          label: "PDF/A",
          available: Boolean(ghostscript),
          note: ghostscript ? undefined : "serve Ghostscript",
        },
        { id: "merge", label: "Unisci", available: true },
        { id: "pages", label: "Pagine", available: pages, note: pages ? undefined : "serve il canvas" },
        { id: "ocr", label: "OCR", available: ocr, note: ocr ? undefined : "serve Tesseract" },
      ],
    },
    {
      id: "data",
      label: "Dati",
      actions: [convertAction(ENGINE_CATALOG.data.output)],
    },
    {
      id: "sheets",
      label: "Fogli",
      actions: [convertAction(["csv", "tsv", "json", "pdf"])],
    },
    {
      id: "archive",
      label: "Archivi",
      actions: [
        {
          id: "create",
          label: "Crea",
          available: true,
          options: [
            { id: "zip", label: "ZIP" },
            { id: "tar", label: "TAR" },
            { id: "tgz", label: "TGZ" },
            { id: "cbz", label: "CBZ" },
          ],
        },
        {
          id: "extract",
          label: "Estrai",
          available: true,
          options: [
            { id: "unzip", label: "ZIP" },
            { id: "untar", label: "TAR" },
            { id: "untgz", label: "TGZ" },
            { id: "uncbz", label: "CBZ" },
          ],
        },
        { id: "gz", label: "Comprimi GZ", available: true },
        { id: "ungz", label: "Apri GZ", available: true },
      ],
    },
    {
      id: "media",
      label: "Audio e video",
      note: ffmpeg ? undefined : "serve FFmpeg",
      actions: [
        convertAction(ffmpeg ? ENGINE_CATALOG.ffmpeg.output : [], ffmpeg ? undefined : "serve FFmpeg"),
        {
          id: "audio",
          label: "Estrai audio",
          available: Boolean(ffmpeg),
          note: ffmpeg ? undefined : "serve FFmpeg",
          options: ["mp3", "wav", "flac", "m4a", "ogg"].map((id) => ({
            id,
            label: id.toUpperCase(),
          })),
        },
        {
          id: "transcribe",
          label: TRANSCRIBE_LABEL,
          available: Boolean(whisper),
          note: whisper ? TRANSCRIBE_HINT : "serve whisper.cpp (whisper-cli + modello)",
        },
      ],
    },
  ];
}

function sendItem(item: QueueItem): void {
  if (ring && !ring.isDestroyed()) ring.webContents.send("muta:item", item);
}

function registerIpc(): void {
  ipcMain.handle("muta:bootstrap", async () => {
    // Solo i formati che un motore disponibile sa davvero produrre: la ruota
    // non deve poter promettere qualcosa che poi non ha una rotta. Il calcolo
    // usa il catalogo, quindi non carica nessuna libreria di conversione.
    return reply({
      platform: process.platform,
      version: app.getVersion(),
      targets: await availableTargets(),
      // Incorporate e importate: la ruota mostra tutti gli intenti che
      // `--intent` accetterebbe.
      recipes: (await listRecipes()).filter((recipe) => recipe.rules.length > 0),
      // Il secondo giro della ruota: gli strumenti rapidi, con le etichette
      // che usa anche il menu, così non ci sono due nomi per la stessa cosa.
      // L'OCR compare solo se un motore c'è davvero (Vision su macOS,
      // Tesseract altrove): niente voce che poi non sa fare niente.
      tools: [
        ...(Object.keys(TOOL_LABELS) as ToolId[]).map((id) => ({ id: id as string, label: TOOL_LABELS[id] })),
        ...((await ocrEngine()) ? [{ id: "ocr", label: OCR_LABEL }] : []),
      ],
      families: await ringFamilies(),
      settings: settingsState(),
    });
  });

  ipcMain.handle(
    "muta:tool",
    async (
      _event,
      payload: {
        tool: ToolId;
        items: string[];
        width?: number;
        angle?: number;
        sigma?: number;
        tolerance?: number;
      },
    ) => {
    try {
      flashLoading();
      const outcome = await runTool({
        tool: payload.tool,
        sources: payload.items,
        width: payload.width,
        angle: payload.angle,
        sigma: payload.sigma,
        tolerance: payload.tolerance,
      });
      flashOutcome(outcome.outputs.length > 0);
      const name = TOOL_LABELS[payload.tool] ?? "Strumento";
      const first = outcome.outputs[0] ? path.basename(outcome.outputs[0]) : "";
      notify(
        name,
        outcome.outputs.length === 1
          ? first
          : `${outcome.outputs.length} file · ${first}…`,
      );
      return reply(outcome);
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle("muta:archive", async (_event, payload: { op: ArchiveOp; items: string[] }) => {
    try {
      flashLoading();
      const outcome = await runArchiveOp(payload.op, payload.items);
      flashOutcome(outcome.outputs.length > 0);
      const label = ARCHIVE_OP_LABELS[payload.op] ?? payload.op;
      notify(
        label,
        outcome.outputs.length > 0
          ? outcome.outputs.map((file) => path.basename(file)).join(", ")
          : (outcome.note ?? "niente da fare"),
      );
      return reply(outcome);
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle("muta:pdf", async (_event, payload: { op: PdfOp; items: string[] }) => {
    try {
      flashLoading();
      const outcome = await runPdfOp(payload.op, payload.items);
      flashOutcome(outcome.outputs.length > 0);
      notify(
        `PDF — ${PDF_OP_LABELS[payload.op] ?? payload.op}`,
        outcome.outputs.length > 0
          ? outcome.outputs.map((file) => path.basename(file)).join(", ")
          : (outcome.note ?? "niente da fare"),
      );
      return reply(outcome);
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle("muta:sheets", async (_event, payload: { items: string[]; to: SheetTarget }) => {
    try {
      const outputs: string[] = [];
      for (const item of payload.items) outputs.push(await exportSheet(item, payload.to));
      notify(
        "Fogli di calcolo",
        outputs.length === 1 ? path.basename(outputs[0]) : `${outputs.length} file`,
      );
      return reply({ outputs });
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle("muta:transcribe", async (_event, payload: { items: string[]; outDir?: string }) => {
    try {
      flashLoading();
      const outcome = await runTranscribe(payload.items, payload.outDir);
      flashOutcome(outcome.outputs.length > 0);
      notify(
        TRANSCRIBE_LABEL,
        outcome.outputs.length > 0
          ? outcome.outputs.map((file) => path.basename(file)).join(", ")
          : (outcome.note ?? "niente da fare"),
      );
      return reply(outcome);
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle("muta:ai", async (_event, payload: { items: string[]; outDir?: string }) => {
    try {
      flashLoading();
      const outcome = await runAiOp("summarize", payload.items, payload.outDir);
      flashOutcome(outcome.outputs.length > 0);
      notify(
        AI_LABEL,
        outcome.outputs.length > 0
          ? outcome.outputs.map((file) => path.basename(file)).join(", ")
          : (outcome.note ?? "niente da fare"),
      );
      return reply(outcome);
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle("muta:ocr", async (_event, payload: { items: string[] }) => {
    try {
      flashLoading();
      const outcome = await runOcr(payload.items);
      flashOutcome(outcome.outputs.length > 0);
      notify(
        `OCR — ${outcome.outputs.length ? `${outcome.outputs.length} test${outcome.outputs.length === 1 ? "o" : "i"}` : "niente"}`,
        outcome.outputs[0] ? `${path.basename(outcome.outputs[0])}` : (outcome.note ?? ""),
      );
      return reply(outcome);
    } catch (error) {
      return failure(error);
    }
  });

  // Anteprima: ritorna dati, non file. Il renderer non tocca il disco.
  ipcMain.handle("muta:preview", async (_event, payload: { path: string }) => {
    try {
      return reply(await previewFile(payload.path));
    } catch (error) {
      return failure(error);
    }
  });

  ipcMain.handle("muta:settings:get", () => reply(settingsState()));

  ipcMain.handle("muta:settings:set", (_event, next: Partial<StoredSettings>) => {
    try {
      const problem = applySettings(next);
      return problem ? failure(new Error(problem)) : reply(settingsState());
    } catch (error) {
      return failure(error);
    }
  });

  // Il rilascio è arrivato nella ruota: il trascinamento era per noi, non un
  // drag da annullare. Il renderer lo dice prima di scegliere cosa fare.
  ipcMain.on("muta:drop", () => {
    dropReceivedAt = Date.now();
  });

  // L'overlay chiede lo stato appena è pronto: la pagina può caricarsi dopo
  // l'ultimo invio, e un bordo che aspetta il prossimo evento resterebbe vuoto.
  ipcMain.handle("muta:overlay:state", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const display = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
    return overlayPayload(
      display.id === screen.getPrimaryDisplay().id,
      topInsetOf(display),
    );
  });

  ipcMain.handle("muta:startup", () => {
    // I file passati all'avvio restano in attesa una volta sola: se la ruota
    // viene riaperta più tardi non devono ricomparire.
    const paths = startupPaths;
    startupPaths = [];
    return reply({ paths });
  });

  ipcMain.handle("muta:start", async (_event, payload: { items: RunEntry[]; settings: Settings }) => {
    try {
      runner?.cancelAll();
      const settings: RunSettings = {
        to: payload.settings.to,
        intent: payload.settings.intent,
        outDir: payload.settings.outDir,
        policy: payload.settings.policy ?? "suffix",
        options: {
          ...(payload.settings.quality ? { quality: payload.settings.quality } : {}),
          stripMetadata: !payload.settings.keepMetadata,
        },
        recipes: await loadRecipes(),
      };

      // L'esito si conta qui e non nel renderer: la ruota può essere nascosta
      // mentre la coda lavora, e la notifica deve arrivare comunque.
      const counts = { done: 0, skipped: 0, failed: 0 };
      const current = new QueueRunner(payload.items, settings, (item) => {
        if (item.status === "done") counts.done += 1;
        else if (item.status === "skipped") counts.skipped += 1;
        else if (item.status === "failed" || item.status === "cancelled") counts.failed += 1;
        const settled = counts.done + counts.skipped + counts.failed;
        flashLoading(Math.min(0.99, settled / Math.max(1, payload.items.length)));
        sendItem(item);
      });

      runner = current;
      running = payload.items.length > 0;
      // Il bordo si accende subito: il lavoro parte adesso, non quando la
      // prima conversione ha già finito.
      if (running) flashLoading();

      void current.start().then(() => {
        if (runner !== current) return;
        running = false;

        if (ring && !ring.isDestroyed()) ring.webContents.send("muta:run-end");

        const parts = [`${counts.done} convertiti`];
        if (counts.skipped > 0) parts.push(`${counts.skipped} già presenti`);
        if (counts.failed > 0) parts.push(`${counts.failed} falliti`);
        notify(intentRecipes.find((recipe) => recipe.id === settings.intent)?.label ?? "Conversione finita", parts.join(" · "));
        if (counts.failed > 0) {
          flashFailure(
            `${counts.failed} ${counts.failed === 1 ? "file non convertito" : "file non convertiti"}`,
          );
        } else if (counts.done > 0) {
          flashSuccess();
        } else {
          hideOverlay();
        }
      });

      return reply({ started: payload.items.length });
    } catch (error) {
      return failure(error);
    }
  });
}

/* ------------------------------------------------------------------ la ruota */

function placeFile(): string {
  return path.join(app.getPath("userData"), "settings.json");
}

function readPlace(): void {
  try {
    stored = JSON.parse(fs.readFileSync(placeFile(), "utf8")) as StoredSettings;
  } catch {
    stored = {};
  }
}

function remember(next: Partial<StoredSettings>): void {
  stored = { ...stored, ...next };
  try {
    fs.mkdirSync(path.dirname(placeFile()), { recursive: true });
    fs.writeFileSync(placeFile(), JSON.stringify(stored), "utf8");
  } catch {
    // Una preferenza non ricordata non è un motivo per disturbare nessuno.
  }
}

/** Posizione per nome: l'angolo è il default, il centro è a metà schermo. */
function targetPosition(preset: StoredSettings["position"]): { x: number; y: number } {
  const { workArea } = screen.getPrimaryDisplay();
  if (preset === "center") {
    return {
      x: Math.round(workArea.x + (workArea.width - RING_SIZE) / 2),
      y: Math.round(workArea.y + (workArea.height - RING_SIZE) / 2),
    };
  }
  return {
    x: workArea.x + workArea.width - RING_SIZE - 28,
    y: workArea.y + workArea.height - RING_SIZE - 28,
  };
}

function initialPosition(): { x: number; y: number } {
  if (typeof stored.x === "number" && typeof stored.y === "number") return { x: stored.x, y: stored.y };
  return targetPosition(stored.position ?? "corner");
}

interface SettingsState {
  /** La combinazione preferita, che può non essere quella attiva. */
  shortcut: string;
  /** Quella presa davvero: se cambia, la preferita era occupata. */
  activeShortcut: string;
  always: boolean;
  position: StoredSettings["position"];
  defaultIntent: string;
  glow: boolean;
  updates: boolean;
}

function settingsState(): SettingsState {
  return {
    shortcut: preferredShortcut(),
    activeShortcut: activeShortcut ?? "",
    always: stored.always === true,
    position: stored.position ?? "corner",
    defaultIntent: stored.defaultIntent ?? "web",
    glow: stored.glow !== false,
    // Spento di default: un controllo di versione è una richiesta di rete, e
    // MUTA non ne fa all'avvio se non glielo si chiede.
    updates: stored.updates === true,
  };
}

/**
 * Applica le modifiche e dice cosa non è andato: la finestra mostra il motivo
 * invece di far credere che la combinazione sia stata presa. Se la nuova non
 * è libera si riprende la precedente, così non si resta senza tasto.
 */
function applySettings(next: Partial<StoredSettings>): string | null {
  if (typeof next.shortcut === "string" && next.shortcut.trim()) {
    const accelerator = next.shortcut.trim();
    if (accelerator !== activeShortcut) {
      const previous = activeShortcut;
      if (previous) {
        globalShortcut.unregister(previous);
        activeShortcut = null;
      }
      let registered = false;
      try {
        registered = globalShortcut.register(accelerator, () => toggleRing(false, true));
      } catch {
        registered = false;
      }
      if (!registered) {
        if (previous) {
          try {
            if (globalShortcut.register(previous, () => toggleRing(false, true))) {
              activeShortcut = previous;
            }
          } catch {
            // Se anche la precedente è occupata, resta l'icona nella barra.
          }
        }
        refreshTrayMenu();
        return `${accelerator} non è libera: resta ${activeShortcut ? shortcutLabel(activeShortcut) : "nessuna scorciatoia"}`;
      }
      activeShortcut = accelerator;
      remember({ shortcut: accelerator });
    }
  }

  if (next.position === "corner" || next.position === "center") {
    const point = targetPosition(next.position);
    remember({ position: next.position, x: point.x, y: point.y });
    if (ring && !ring.isDestroyed()) ring.setPosition(point.x, point.y);
  }

  if (typeof next.always === "boolean") {
    remember({ always: next.always });
    if (next.always) showRing();
    else hideRing();
  }

  if (typeof next.defaultIntent === "string") remember({ defaultIntent: next.defaultIntent });

  if (typeof next.glow === "boolean") remember({ glow: next.glow });

  if (typeof next.updates === "boolean") {
    remember({ updates: next.updates });
    if (next.updates) void checkForUpdates(true);
  }

  refreshTrayMenu();
  return null;
}

function createRing(): BrowserWindow {
  const created = new BrowserWindow({
    ...initialPosition(),
    width: RING_SIZE,
    height: RING_SIZE,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    // Il primo clic conta anche quando la finestra non è attiva: chi arriva
    // col mouse non deve cliccare due volte (solo macOS).
    acceptFirstMouse: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      // La ruota è un bersaglio di rilascio: non deve rallentare solo perché
      // un'altra app è davanti.
      backgroundThrottling: false,
    },
  });

  created.setAlwaysOnTop(true, "floating");
  created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // La prima pagina visibile non deve lampeggiare: si entra in dissolvenza.
  if (process.platform !== "linux") created.setOpacity(0);
  // La ruota può essere chiusa prima che la pagina sia pronta — un drag molto
  // breve la apre e la richiude — e una finestra distrutta non si mostra.
  created.once("ready-to-show", () => {
    if (created.isDestroyed()) return;
    created.showInactive();
    fadeTo(created, 1);
  });

  created.on("moved", () => {
    // Spostarla sotto il cursore non è una scelta dell'utente: non va ricordata.
    const bounds = created.getBounds();
    if (expectedPosition && bounds.x === expectedPosition.x && bounds.y === expectedPosition.y) {
      expectedPosition = null;
      return;
    }
    if (placeTimer) clearTimeout(placeTimer);
    placeTimer = setTimeout(() => {
      const bounds = created.getBounds();
      remember({ x: bounds.x, y: bounds.y, position: "current" });
    }, 400);
  });
  created.on("closed", () => {
    if (ring === created) ring = null;
  });

  void created.loadFile(path.join(here, "renderer", "ring.html"));
  ring = created;
  return created;
}

/** Mostra la ruota, creandola se non c'è: è la sola cosa che l'app ha da mostrare. */
/**
 * Dove cade la ruota quando la si chiede col tasto: centrata sul cursore,
 * dentro lo schermo in cui si trova. È il gesto del trascinamento — dal Finder,
 * premi il tasto, la ruota si apre sotto il file — senza spostare il cursore.
 */
function ringPositionAtCursor(): { x: number; y: number } {
  const cursor = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(cursor).workArea;
  const clamp = (value: number, min: number, max: number) =>
    Math.min(Math.max(Math.round(value), min), Math.max(min, max));
  return {
    x: clamp(cursor.x - RING_SIZE / 2, area.x, area.x + area.width - RING_SIZE),
    y: clamp(cursor.y - RING_SIZE / 2, area.y, area.y + area.height - RING_SIZE),
  };
}

/**
 * Ogni quanto il processo principale racconta al renderer dov'è il cursore.
 *
 * Durante un trascinamento di sistema il renderer non riceve `dragover`
 * abbastanza spesso (e su alcune configurazioni non lo riceve affatto), quindi
 * le corone non potrebbero aprirsi da sole. Il cursore invece si può leggere
 * sempre, e il processo principale sa dove sta la ruota: il renderer riceve una
 * posizione relativa alla finestra e fa quello che farebbe col mouse.
 */
const CURSOR_TICK_MS = 60;
let cursorFeed: NodeJS.Timeout | null = null;

function sendToRing(channel: string, payload: unknown): void {
  if (ring && !ring.isDestroyed()) ring.webContents.send(channel, payload);
}

/**
 * `MUTA_CURSOR_FEED=1` avvia il feed senza un trascinamento: serve a provare
 * il percorso cursore → ruota senza doverne generare uno vero.
 */
function startCursorFeed(): void {
  if (cursorFeed) return;
  cursorFeed = setInterval(() => {
    if (!ring || ring.isDestroyed()) return;
    const bounds = ring.getBounds();
    const cursor = screen.getCursorScreenPoint();
    const inside = cursorInsideBounds(cursor, bounds);
    ring.webContents.send("muta:cursor", {
      x: cursor.x - bounds.x,
      y: cursor.y - bounds.y,
      inside,
    });
  }, CURSOR_TICK_MS);
}

function stopCursorFeed(): void {
  if (cursorFeed) {
    clearInterval(cursorFeed);
    cursorFeed = null;
  }
  sendToRing("muta:drag", false);
}

function cursorInsideBounds(
  cursor: { x: number; y: number },
  bounds: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    cursor.x >= bounds.x &&
    cursor.x <= bounds.x + bounds.width &&
    cursor.y >= bounds.y &&
    cursor.y <= bounds.y + bounds.height
  );
}

/* -------------------------------------------------------- bordo e isola */

/**
 * Due segnali che vivono fuori dalla ruota, perché il lavoro continua anche
 * quando la ruota è chiusa: un bordo attorno a ogni schermo — rosso mentre si
 * lavora, arancione quando è finito, rosso scuro se qualcosa è fallito — e
 * un'isola nera in alto al centro con stato e avanzamento.
 */
type OverlayState = "loading" | "done" | "error";

let overlayState: OverlayState = "loading";
let overlayProgress = 0;
let overlayText = "";
let overlayWindows = new Map<number, BrowserWindow>();
let overlayTimer: NodeJS.Timeout | null = null;

function overlayAllowed(): boolean {
  return process.env.MUTA_GLOW !== "0" && stored.glow !== false;
}

function overlayPayload(island: boolean, topInset = 0) {
  const text =
    overlayText ||
    (overlayState === "done"
      ? "MUTA completato"
      : overlayState === "error"
        ? "Qualcosa è andato storto"
        : "Caricamento");
  // La barra dei menu sta sopra qualunque finestra: il lato in alto del bordo
  // si disegna appena sotto, altrimenti resta invisibile.
  return { state: overlayState, progress: overlayProgress, text, island, topInset };
}

function hideOverlay(): void {
  if (overlayTimer) {
    clearTimeout(overlayTimer);
    overlayTimer = null;
  }
  for (const win of overlayWindows.values()) {
    if (!win.isDestroyed()) win.destroy();
  }
  overlayWindows = new Map();
}

function topInsetOf(display: Electron.Display): number {
  return Math.max(0, Math.round(display.workArea.y - display.bounds.y));
}

function pushOverlay(): void {
  const all = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay().id;
  for (const [displayId, win] of overlayWindows) {
    if (win.isDestroyed()) continue;
    const display = all.find((entry) => entry.id === displayId) ?? screen.getPrimaryDisplay();
    win.webContents.send(
      "muta:overlay",
      overlayPayload(displayId === primary, topInsetOf(display)),
    );
  }
}

/**
 * Una finestra trasparente per schermo, sopra la barra dei menu. L'isola la
 * disegna solo lo schermo principale: gli altri tengono il bordo, che è già
 * un'informazione.
 */
function openOverlay(): void {
  if (overlayWindows.size > 0) return;
  const debug = process.env.MUTA_GLOW_DEBUG === "1";

  for (const display of screen.getAllDisplays()) {
    const { x, y, width, height } = display.bounds;
    const created = new BrowserWindow({
      x,
      y,
      width,
      height,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      show: false,
      // macOS altrimenti sposta la finestra sotto la barra dei menu: il bordo
      // lasciava scoperti i primi 30 px in alto (e sforava in basso).
      enableLargerThanScreen: true,
      webPreferences: {
        preload: path.join(here, "preload.cjs"),
        nodeIntegration: false,
        contextIsolation: true,
        backgroundThrottling: false,
      },
    });

    created.setIgnoreMouseEvents(true);
    created.setAlwaysOnTop(true, "screen-saver");
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // La forzatura va rifatta dopo la creazione: su macOS la posizione viene
    // corretta al confine dell'area di lavoro.
    created.setBounds({ x, y, width, height });
    created.once("ready-to-show", () => {
      if (created.isDestroyed()) return;
      created.showInactive();
      // macOS sposta la finestra sotto la barra dei menu: qui la si riporta ai
      // bordi veri. Il fullscreen «semplice» coprirebbe anche la barra, ma
      // cambia spazio e nasconde il desktop: non vale il prezzo.
      if (process.platform === "darwin" && !created.isDestroyed()) {
        created.setBounds({ x, y, width, height });
      }
    });
    // La pagina può finire di caricare prima o dopo: lo stato arriva appena c'è.
    created.webContents.on("did-finish-load", () => pushOverlay());
    created.webContents.on("did-fail-load", (_event, code, description) => {
      if (debug) console.log(`MUTA: overlay non caricato (${code} ${description})`);
    });
    void created.loadFile(path.join(here, "renderer", "glow.html"));
    overlayWindows.set(display.id, created);
  }

  if (debug) console.log(`MUTA: overlay su ${overlayWindows.size} schermi`);
}

/**
 * `loading` resta finché c'è lavoro; `done` ed `error` si spengono da soli
 * dopo qualche secondo — abbastanza per leggere anche di sfuggita.
 */
function showOverlay(state: OverlayState, progress = 0, text = ""): void {
  overlayState = state;
  overlayProgress = progress;
  overlayText = text;
  if (!overlayAllowed()) return;
  if (overlayTimer) {
    clearTimeout(overlayTimer);
    overlayTimer = null;
  }
  openOverlay();
  pushOverlay();
  if (state !== "loading") {
    overlayTimer = setTimeout(hideOverlay, 3400);
  }
}

function flashLoading(progress = 0): void {
  showOverlay("loading", progress);
}

function flashSuccess(): void {
  showOverlay("done", 1);
}

function flashFailure(text = "Qualcosa è andato storto"): void {
  showOverlay("error", 1, text);
}

/** Un lavoro breve: rosso mentre gira, arancione se ha prodotto qualcosa. */
function flashOutcome(ok: boolean, text = ""): void {
  if (ok) flashSuccess();
  else flashFailure(text || "Niente da fare");
}

/** Durata di una dissolvenza: abbastanza per non lampeggiare, non per aspettare. */
const FADE_MS = 140;
let fadeTimer: NodeJS.Timeout | null = null;

function stopFades(): void {
  if (fadeTimer) {
    clearInterval(fadeTimer);
    fadeTimer = null;
  }
}

/**
 * Opacità della finestra in dissolvenza. Le finestre trasparenti di Linux non
 * supportano `setOpacity`: lì la ruota compare e sparisce di colpo, come
 * prima, invece di non comparire affatto.
 */
function fadeTo(win: BrowserWindow, target: number, done?: () => void): void {
  if (win.isDestroyed()) return;
  if (process.platform === "linux") {
    done?.();
    return;
  }

  stopFades();
  const from = win.getOpacity();
  if (from === target) {
    done?.();
    return;
  }

  const began = Date.now();
  fadeTimer = setInterval(() => {
    if (win.isDestroyed()) {
      stopFades();
      return;
    }
    const t = Math.min(1, (Date.now() - began) / FADE_MS);
    // Curva in uscita: arriva piano, come una finestra che si posa.
    const eased = 1 - (1 - t) ** 3;
    try {
      win.setOpacity(from + (target - from) * eased);
    } catch {
      // Piattaforma senza opacità: la finestra resta com'è.
    }
    if (t >= 1) {
      stopFades();
      done?.();
    }
  }, 12);
}

function showRing(focus = false, atCursor = false): void {
  const existing = ring && !ring.isDestroyed() ? ring : null;
  // Una ruota che stava sparendo torna: la dissolvenza in uscita si annulla e
  // la finestra non viene distrutta sotto il nuovo trascinamento.
  stopFades();
  ringClosing = false;
  const created = existing ?? createRing();

  if (atCursor) {
    const point = ringPositionAtCursor();
    expectedPosition = point;
    created.setPosition(point.x, point.y);
  }

  // Senza fuoco la ruota non riceve i tasti: la si mostra senza attivarla,
  // così un trascinamento non porta in primo piano una finestra vuota.
  if (!focus) {
    if (existing) {
      created.showInactive();
      fadeTo(created, 1);
    }
    return; // una finestra nuova si mostra da sola su `ready-to-show`
  }

  // Chiesta dall'icona: qui il fuoco si prende davvero, perché la navigazione
  // da tastiera esiste solo se la finestra è attiva.
  if (process.platform === "darwin") app.focus({ steal: true });
  const activate = (): void => {
    if (created.isDestroyed()) return;
    created.show();
    created.focus();
    fadeTo(created, 1);
  };
  if (existing) activate();
  else created.once("ready-to-show", activate);
}

/**
 * Nasconde la ruota distruggendola: un renderer fermo costa decine di MB e
 * riaprirla è questione di un istante. Una conversione in corso continua nel
 * processo principale e finisce con la sua notifica.
 */
function hideRing(): void {
  if (!ring || ring.isDestroyed()) return;
  const target = ring;
  stopFades();
  if (process.platform === "linux") {
    target.destroy();
    ring = null;
    return;
  }
  ringClosing = true;
  fadeTo(target, 0, () => {
    if (ring === target) ring = null;
    ringClosing = false;
    if (!target.isDestroyed()) target.destroy();
  });
}

/**
 * La ruota che compare da sola: il trascinamento è cominciato altrove, la
 * ruota si apre **dove sta**, non sotto il cursore. Sotto il cursore
 * riceverebbe il rilascio al posto dell'app che lo aspetta — trascinare un
 * file dentro un'altra finestra diventerebbe un lancio nella ruota. Chi la
 * vuole sotto il file ha il tasto, che continua a centrarla sul cursore.
 *
 * A fine trascinamento, se nessun file è caduto nella ruota, si richiude: era
 * solo un passaggio. Se invece il rilascio è arrivato, resta con i file in
 * attesa.
 */
function startDragWatch(): void {
  if (dragWatcher || process.env.MUTA_DRAG_WATCH === "0") return;

  const debug = process.env.MUTA_DRAG_WATCH_DEBUG === "1";

  dragWatcher = watchFileDrags({
    onStart() {
      if (debug) console.log("MUTA: trascinamento iniziato");
      if (dragHideTimer) {
        clearTimeout(dragHideTimer);
        dragHideTimer = null;
      }
      // Una ruota che si sta chiudendo non conta come aperta: il nuovo
      // trascinamento la riprende invece di restare senza ruota.
      // Il feed del cursore comanda le corone: parte con il trascinamento,
      // anche quando la ruota era già visibile.
      startCursorFeed();
      sendToRing("muta:drag", true);
      if (running || (ringVisible() && !ringClosing) || stored.always === true) return;
      dragOpenedAt = Date.now();
      showRing();
    },
    onEnd() {
      if (debug) console.log("MUTA: trascinamento finito");
      stopCursorFeed();
      const startedAt = dragOpenedAt;
      if (startedAt === 0) return;
      dragOpenedAt = 0;
      if (running || stored.always === true || dropReceivedAt >= startedAt) return;
      if (dragHideTimer) clearTimeout(dragHideTimer);
      // Un margine: il rilascio arriva prima della fine del trascinamento, ma
      // su alcune piattaforme i due ordini non sono garantiti.
      dragHideTimer = setTimeout(() => {
        dragHideTimer = null;
        if (!running && dropReceivedAt < startedAt) hideRing();
      }, 400);
    },
  });
}

function stopDragWatch(): void {
  dragWatcher?.stop();
  dragWatcher = null;
  stopCursorFeed();
  if (dragHideTimer) clearTimeout(dragHideTimer);
  dragHideTimer = null;
}

function ringVisible(): boolean {
  return !!ring && !ring.isDestroyed() && ring.isVisible();
}

/** Il cursore è sopra la ruota? Serve a distinguere «portamela qui» da «chiudi». */
function cursorInsideRing(): boolean {
  if (!ring || ring.isDestroyed()) return false;
  const cursor = screen.getCursorScreenPoint();
  const bounds = ring.getBounds();
  return (
    cursor.x >= bounds.x &&
    cursor.x <= bounds.x + bounds.width &&
    cursor.y >= bounds.y &&
    cursor.y <= bounds.y + bounds.height
  );
}

function toggleRing(focus = false, atCursor = false): void {
  if (!ringVisible()) {
    showRing(focus, atCursor);
    return;
  }
  // Con la ruota aperta il tasto non la spegne se sei lontano: te la porta
  // sotto il cursore. La spegne solo se ce l'hai già sotto, così durante un
  // trascinamento il tasto non fa sparire il bersaglio.
  if (!atCursor || cursorInsideRing()) hideRing();
  else showRing(focus, true);
}

/* ------------------------------------------------- scorciatoie, icona, avvisi */

function shortcutLabel(accelerator = activeShortcut ?? preferredShortcut()): string {
  return accelerator.replace("CommandOrControl", process.platform === "darwin" ? "⌘" : "Ctrl");
}

/**
 * Combinazioni da provare, in ordine: vince la prima libera. Se l'utente ha
 * scelto `MUTA_SHORTCUT` non si indovina niente: la sua o nessuna.
 */
function shortcutCandidates(): string[] {
  if (process.env.MUTA_SHORTCUT?.trim()) return [preferredShortcut()];
  return [preferredShortcut(), "CommandOrControl+Alt+M", "CommandOrControl+Shift+U"];
}

/**
 * Solo con l'app installata ha senso accendersi al login: e serve proprio alla
 * scorciatoia, che esiste solo mentre MUTA è in esecuzione. Linux non ha
 * un'API per questo e la voce non compare.
 */
function loginItemOptions(): MenuItemConstructorOptions[] {
  if (!app.isPackaged || process.platform === "linux") return [];
  return [
    {
      label: "Avvia al login",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
  ];
}

function intentMenu(): MenuItemConstructorOptions {
  if (intentRecipes.length === 0) return { label: "Convertisci", enabled: false };
  return {
    label: "Convertisci",
    submenu: intentRecipes.map((recipe) => {
      const accelerator = intentShortcuts.get(recipe.id);
      return {
        label: accelerator ? `${recipe.label}   ${shortcutLabel(accelerator)}` : recipe.label,
        click: () => void convertWithRecipe(recipe.id),
      };
    }),
  };
}

/* ------------------------------------------------------------ aggiornamenti */

let updater: AppUpdater | null = null;
let pendingUpdate: string | null = null;

/**
 * electron-updater è un modulo CommonJS e serve solo da un'app installata:
 * si carica qui, non all'avvio, così la ruota compare subito.
 */
async function loadUpdater(): Promise<AppUpdater | null> {
  if (updater) return updater;
  try {
    const module = await import("electron-updater");
    const found =
      (module as unknown as { autoUpdater?: AppUpdater }).autoUpdater ??
      (module as unknown as { default?: { autoUpdater?: AppUpdater } }).default?.autoUpdater ??
      null;
    if (!found) return null;
    found.autoDownload = true;
    found.autoInstallOnAppQuit = true;
    found.on("update-downloaded", (info) => {
      pendingUpdate = info.version;
      notify("Aggiornamento pronto", `${info.version} · riavvia MUTA per installarlo`);
      refreshTrayMenu();
    });
    // Un errore qui non merita una notifica: senza certificato Apple macOS
    // rifiuta l'aggiornamento e lo farebbe a ogni avvio.
    found.on("error", () => {});
    updater = found;
    return found;
  } catch {
    return null;
  }
}

/**
 * Il controllo gira solo su un'app installata e solo se l'utente lo vuole.
 * `manual` distingue il clic nel menu (che deve dire com'è andata) dal
 * controllo silenzioso all'avvio.
 */
async function checkForUpdates(manual = false): Promise<void> {
  if (!shouldCheckForUpdates({ packaged: app.isPackaged, enabled: stored.updates === true })) {
    if (manual) {
      notify(
        "Aggiornamenti",
        app.isPackaged ? "disattivati nelle impostazioni" : "solo nell'app installata",
      );
    }
    return;
  }

  const auto = await loadUpdater();
  if (!auto) {
    if (manual) notify("Aggiornamenti", "modulo non disponibile in questa build");
    return;
  }

  try {
    if (manual) notify("Aggiornamenti", "controllo in corso…");
    const result = await auto.checkForUpdates();
    if (manual && (!result || !result.updateInfo)) notify("Aggiornamenti", "nessuna versione nuova");
  } catch (error) {
    if (manual) {
      notify("Aggiornamenti", error instanceof Error ? error.message : "controllo non riuscito");
    }
  }
}

function trayMenu(): Menu {
  const login = loginItemOptions();
  return Menu.buildFromTemplate([
    // Dall'icona la ruota prende il fuoco: è così che si usa da tastiera.
    { label: `Mostra la ruota   ${shortcutLabel()}`, click: () => showRing(true) },
    {
      label: "Ruota sempre visibile",
      type: "checkbox",
      checked: stored.always === true,
      click: (item) => {
        remember({ always: item.checked });
        if (item.checked) showRing();
        else hideRing();
      },
    },
    intentMenu(),
    { type: "separator" },
    ...(pendingUpdate
      ? [
          {
            label: `Riavvia per aggiornare a ${pendingUpdate}`,
            click: () => updater?.quitAndInstall(),
          } as const,
        ]
      : []),
    { label: "Cerca aggiornamenti…", click: () => void checkForUpdates(true) },
    { label: "Impostazioni…", click: () => openSettings() },
    ...login,
    ...(login.length > 0 ? [{ type: "separator" as const }] : []),
    {
      label: "Esci",
      click: () => {
        quitRequested = true;
        app.quit();
      },
    },
  ]);
}

/**
 * Impostazioni: una finestrella normale, non un'altra ruota. Serve quando la
 * combinazione scelta non funziona, quando la ruota finisce fuori schermo o
 * quando si vuole dire qual è l'intento del rilascio al centro.
 */
function openSettings(): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  const created = new BrowserWindow({
    width: 440,
    height: 604,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: "Impostazioni MUTA",
    backgroundColor: "#141210",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  created.on("closed", () => {
    settingsWindow = null;
  });
  void created.loadFile(path.join(here, "renderer", "settings.html"));
  settingsWindow = created;
}

function refreshTrayMenu(): void {
  if (!tray) return;
  tray.setToolTip(`MUTA — ${shortcutLabel()}`);
  tray.setContextMenu(trayMenu());
}

/**
 * L'icona nella barra di sistema: quando la ruota è nascosta è l'unico modo
 * per farla tornare con il mouse e per uscire davvero dall'app.
 */
function createTray(): void {
  // macOS vuole un'immagine template (monocroma, 16pt): la barra la colora
  // da sola, chiaro o scuro. Windows e Linux preferiscono un'icona colorata.
  const darwin = process.platform === "darwin";
  const image = nativeImage.createFromPath(
    path.join(here, "assets", darwin ? "trayTemplate.png" : "tray.png"),
  );
  if (image.isEmpty()) return;
  if (darwin) image.setTemplateImage(true);

  tray = new Tray(image);
  tray.setToolTip(`MUTA — ${shortcutLabel()}`);
  tray.setContextMenu(trayMenu());
  // Dall'icona la ruota prende il fuoco: è così che si usa da tastiera.
  tray.on("click", () => toggleRing(true));
}

/**
 * Registra la prima combinazione libera e, se non ce n'è nessuna, lo dice
 * all'utente invece di scriverlo in un terminale che in un'app installata non
 * esiste. Ripetibile: serve anche a riprendersi il tasto dopo una sospensione.
 */
function registerShortcut(): boolean {
  if (activeShortcut) return true;

  const tried: string[] = [];
  for (const accelerator of shortcutCandidates()) {
    tried.push(accelerator);
    try {
      // `register` è l'unica prova che conta: su macOS può rispondere `true`
      // anche se il tasto è di un altro processo, ma qui siamo noi a nostro
      // carico e se restituisce `true` la combinazione risponde.
      if (!globalShortcut.register(accelerator, () => toggleRing(false, true))) continue;
      activeShortcut = accelerator;
      if (accelerator !== preferredShortcut()) {
        console.warn(`MUTA: ${preferredShortcut()} è già occupata, uso ${accelerator}`);
      }
      refreshTrayMenu();
      return true;
    } catch (error) {
      console.warn(`MUTA: scorciatoia non valida (${accelerator}):`, error);
    }
  }

  if (!shortcutWarned) {
    shortcutWarned = true;
    console.warn(`MUTA: nessuna scorciatoia registrata (${tried.join(", ")})`);
    void dialog.showMessageBox({
      type: "warning",
      message: "La scorciatoia non è disponibile",
      detail: `Nessuna di queste combinazioni è libera: ${tried
        .map((accelerator) => shortcutLabel(accelerator))
        .join(", ")}.\nUn'altra app le sta usando. MUTA resta raggiungibile dall'icona nella barra di sistema; per scegliere un'altra combinazione avviala con MUTA_SHORTCUT=CommandOrControl+Alt+K.`,
      buttons: ["Ok"],
    });
  }
  return false;
}

function notify(title: string, body: string): void {
  // Con la ruota nascosta l'unico segnale è questo: se il sistema non
  // permette le notifiche si resta con il menu dell'icona, mai con un errore.
  if (!Notification.isSupported()) return;
  new Notification({ title, body }).show();
}

/**
 * Le ricette diventano tasti: la prima libera di `⌥⌘1..9` va alla prima
 * ricetta dell'elenco. Se un tasto è occupato quella ricetta resta senza
 * scorciatoia — l'etichetta nel menu lo dice, invece di fingere.
 */
async function registerIntentShortcuts(): Promise<void> {
  const recipes = (await listRecipes()).filter((recipe) => recipe.rules.length > 0);
  intentRecipes = recipes.slice(0, MAX_INTENT_SHORTCUTS);

  intentRecipes.forEach((recipe, index) => {
    const accelerator = `${INTENT_SHORTCUT_PREFIX}${index + 1}`;
    if (intentShortcuts.get(recipe.id) === accelerator) return;
    try {
      if (!globalShortcut.register(accelerator, () => void convertWithRecipe(recipe.id))) {
        console.warn(`MUTA: ${accelerator} è occupata, "${recipe.label}" resta senza scorciatoia`);
        return;
      }
      intentShortcuts.set(recipe.id, accelerator);
    } catch (error) {
      console.warn(`MUTA: scorciatoia non valida (${accelerator}):`, error);
    }
  });

  refreshTrayMenu();
}

/**
 * Converte con un intento senza toccare la ruota: stesso piano e stessa coda,
 * un dialogo per dire quali file. Non si legge la selezione del Finder perché
 * non esiste un equivalente su Windows e Linux.
 */
async function convertWithRecipe(id: string): Promise<void> {
  const recipe = intentRecipes.find((candidate) => candidate.id === id);
  if (!recipe) return;

  if (running) {
    notify("MUTA sta già convertendo", `Una volta finita, riprova con "${recipe.label}".`);
    return;
  }

  // Premuto da un'altra app, il pannello nascerebbe dietro di essa e chi ha
  // premuto il tasto non vedrebbe nulla: prima si porta MUTA davanti.
  if (process.platform === "darwin") app.focus({ steal: true });

  const picked = await dialog.showOpenDialog({
    title: `${recipe.label} — scegli i file da convertire`,
    buttonLabel: "Converti",
    properties: ["openFile", "multiSelections"],
  });
  if (picked.canceled) return;

  const sources = await collectPaths(picked.filePaths);
  if (sources.length === 0) {
    notify("Niente da convertire", "Nessuno dei file scelti ha un'estensione che MUTA conosce.");
    return;
  }

  const recipes = await loadRecipes();
  const planned = await planSources(await enginesNow(), recipes, { sources, intent: recipe.id });
  const usable = planned.filter((item) => !item.error);
  const rejected = planned.length - usable.length;
  if (usable.length === 0) {
    notify(recipe.label, planned[0]?.error ?? `La ricetta "${recipe.label}" non copre questi file.`);
    return;
  }

  // I metadati li decide la ricetta ("archivio" e "stampa" li conservano),
  // non un'impostazione dell'interfaccia che qui non c'è.
  const stripMetadata = !recipe.rules.every((rule) => rule.stripMetadata === false);
  const counts = { done: 0, skipped: 0, failed: 0 };

  const current = new QueueRunner(
    usable.map((item) => ({ id: item.source, source: item.source })),
    { intent: recipe.id, policy: "suffix", options: { stripMetadata }, recipes },
    (item) => {
      if (item.status === "done") counts.done += 1;
      else if (item.status === "skipped") counts.skipped += 1;
      else if (item.status === "failed" || item.status === "cancelled") counts.failed += 1;
    },
  );

  runner = current;
  running = true;
  void current.start().then(() => {
    if (runner === current) running = false;

    const parts = [`${counts.done} convertiti`];
    if (counts.skipped > 0) parts.push(`${counts.skipped} già presenti`);
    if (counts.failed > 0) parts.push(`${counts.failed} falliti`);
    if (rejected > 0) parts.push(`${rejected} non coperti dalla ricetta`);
    notify(recipe.label, parts.join(" · "));
    if (counts.failed === 0 && counts.done > 0) flashSuccess();
  });
}

/** File passati sulla riga di comando: restano in attesa nella ruota. */
function argvPaths(): string[] {
  const args = process.argv.slice(app.isPackaged ? 1 : 2);
  return args.filter((arg) => !arg.startsWith("-"));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showRing());

  void app.whenReady().then(() => {
    readPlace();
    startupPaths = argvPaths();
    registerIpc();

    const wanted =
      startupPaths.length > 0 || process.argv.includes("--show") || stored.always === true;
    // Prima la scorciatoia, poi l'icona: così il menu del tray mostra la
    // combinazione che è stata presa davvero, non quella desiderata.
    const shortcut = registerShortcut();
    createTray();
    startDragWatch();
    void registerIntentShortcuts();

    if (wanted || (!tray && !shortcut)) showRing();

    // Prova del percorso cursore → corone senza generare un trascinamento
    // vero, che il sistema non permette di simulare.
    if (process.env.MUTA_CURSOR_FEED === "1") {
      showRing();
      startCursorFeed();
    }

    // Prova del bordo di conferma senza dover convertire niente.
    if (process.env.MUTA_GLOW_TEST === "1") flashSuccess();
    // Prova del bordo di caricamento, che dura quanto lo si vuole.
    if (process.env.MUTA_GLOW_HOLD === "1") flashLoading(0.62);

    // Apre le impostazioni all'avvio: serve alle prove automatiche.
    if (process.env.MUTA_SETTINGS_TEST === "1") openSettings();

    // Un controllo silenzioso, quando la ruota ha già finito di comparire.
    setTimeout(() => void checkForUpdates(), 15_000);

    app.on("activate", () => {
      if (!activeShortcut) registerShortcut();
      showRing();
    });

    // Una scorciatoia globale può cadere dopo una sospensione o un blocco
    // schermo, e da fuori sembra che l'app ignori il tasto: la si riprende
    // appena il sistema torna disponibile.
    const rearm = (): void => {
      if (activeShortcut) globalShortcut.unregister(activeShortcut);
      activeShortcut = null;
      for (const accelerator of intentShortcuts.values()) globalShortcut.unregister(accelerator);
      intentShortcuts.clear();
      registerShortcut();
      void registerIntentShortcuts();
    };
    powerMonitor.on("resume", rearm);
    powerMonitor.on("unlock-screen", rearm);
  });

  app.on("window-all-closed", () => {
    if (quitRequested) app.quit();
  });

  app.on("will-quit", () => {
    stopDragWatch();
    globalShortcut.unregisterAll();
    tray?.destroy();
    tray = null;
  });
}
