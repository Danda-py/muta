import { bandAt, bandPath, type WheelBand } from "../wheel.js";

/**
 * La ruota è l'applicazione. Questa pagina non è una vista su una finestra:
 * è la finestra.
 *
 * Le corone sono **concentriche**, come le marce di un cambio: la prima dice
 * che famiglia di file hai davanti (Immagini, PDF, Archivi…), la seconda che
 * azione vuoi (Converti, Ridimensiona, Comprimi…), la terza la scelta precisa
 * (il formato, la misura, l'angolo). Ogni passo **aggiunge un anello** attorno
 * ai precedenti e non li sostituisce: il settore che stavi puntando resta dove
 * era, e `Esc` toglie solo l'anello più esterno.
 *
 * Il retro della ruota (un clic sull'hub) è la faccia degli strumenti rapidi,
 * che non dipendono dalla famiglia: ridimensiona, ritaglia, ruota, sfoca,
 * unisci, OCR.
 *
 * Quattro stati — a riposo, aperta mentre trascini, occupata mentre lavora,
 * fatta per un istante — e niente altro da mostrare. Il renderer resta senza
 * Node e senza filesystem: riceve famiglie, azioni e intenti dal processo
 * principale e manda solo percorsi.
 */

interface Recipe {
  id: string;
  label: string;
  rules: { target: string }[];
}

interface Tool {
  id: string;
  label: string;
}

/** Una scelta di terzo anello: un formato, una misura, un angolo. */
interface RingOption {
  id: string;
  label: string;
}

interface RingAction {
  id: string;
  label: string;
  available: boolean;
  note?: string;
  options?: RingOption[];
}

interface Family {
  id: string;
  label: string;
  actions?: RingAction[];
  note?: string;
}

interface BootPayload {
  recipes: Recipe[];
  tools: Tool[];
  families: Family[];
  settings: BootSettings;
}

interface BootSettings {
  defaultIntent: string;
  always: boolean;
}

interface Reply<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

interface QueueEvent {
  id: string;
  status: "waiting" | "running" | "done" | "skipped" | "failed" | "cancelled";
  fraction: number;
}

interface PreviewData {
  kind: "image" | "document" | "info";
  image?: string;
  text?: string;
  title: string;
  detail: string;
}

interface JobReply {
  outputs: string[];
  skipped?: string[];
  note?: string;
}

interface MutaApi {
  bootstrap(): Promise<Reply<BootPayload>>;
  startup(): Promise<Reply<{ paths: string[] }>>;
  start(payload: {
    items: { id: string; source: string }[];
    settings: Record<string, unknown>;
  }): Promise<Reply<{ started: number }>>;
  tool(payload: {
    tolerance?: number;
    tool: string;
    items: string[];
    width?: number;
    angle?: number;
    sigma?: number;
  }): Promise<Reply<JobReply>>;
  sheets(payload: { items: string[]; to: string }): Promise<Reply<JobReply>>;
  pdf(payload: { op: string; items: string[] }): Promise<Reply<JobReply>>;
  archive(payload: { op: string; items: string[] }): Promise<Reply<JobReply>>;
  ocr(payload: { items: string[] }): Promise<Reply<JobReply>>;
  ai(payload: { items: string[] }): Promise<Reply<JobReply>>;
  transcribe(payload: { items: string[] }): Promise<Reply<JobReply>>;
  onDrag(listener: (active: boolean) => void): () => void;
  onCursor(listener: (point: { x: number; y: number; inside: boolean }) => void): () => void;
  preview(payload: { path: string }): Promise<Reply<PreviewData>>;
  pathForFile(file: File): string;
  dropped(): void;
  onItem(listener: (item: QueueEvent) => void): () => void;
  onRunEnd(listener: () => void): () => void;
}

type State = "idle" | "open" | "busy" | "done" | "pending";

/** Una voce disegnata in una corona: settore, pastiglia, etichetta. */
interface RingNode {
  key: string;
  text: string;
  badge: string;
  tone: string;
  note?: string;
  disabled?: boolean;
  children?: RingNode[];
  run?: (paths: string[]) => Promise<void>;
}

const api = (window as unknown as { muta: MutaApi }).muta;
const STAGE_SIZE = 540;
const STAGE_CENTER = STAGE_SIZE / 2;

/**
 * Le tre corone: fascia, raggio dell'etichetta. La prima parte dal centro.
 *
 * Le fasce sono larghe 52–56 px, non 34: con le vecchie misure un nome come
 * «Documenti» era più largo della fascia che aveva intorno e finiva sopra la
 * corona successiva. Lo stesso spazio serve a caratteri più grandi.
 */
const RINGS: (WheelBand & { label: number })[] = [
  { inner: 82, outer: 142, label: 112 },
  { inner: 146, outer: 206, label: 186 },
  { inner: 210, outer: 266, label: 240 },
];
const ARC_LENGTH = 2 * Math.PI * 261;

const stage = document.getElementById("stage") as HTMLElement;
const bands = [...document.querySelectorAll<SVGGElement>(".band")];
const labels = document.getElementById("labels") as HTMLElement;
const hubTitle = document.getElementById("hub-title") as HTMLElement;
const hubSub = document.getElementById("hub-sub") as HTMLElement;
const arc = document.getElementById("arc") as unknown as SVGCircleElement;
const peekEl = document.getElementById("peek") as HTMLElement;
const peekName = document.getElementById("peek-name") as HTMLElement;
const peekDetail = document.getElementById("peek-detail") as HTMLElement;
const peekBody = document.getElementById("peek-body") as HTMLElement;
const peekCount = document.getElementById("peek-count") as HTMLElement;

let tools: Tool[] = [];
let families: Family[] = [];
let recipes: Recipe[] = [];
let defaultIntent = "web";

/** Le due facce. `stack` è la strada scelta: famiglia, poi azione. */
let face: "front" | "back" = "front";
let stack: RingNode[] = [];
let hovered: { level: number; index: number } | null = null;

let pending: string[] = [];
let busy = false;
let total = 0;
/** Vero finché si sta navigando da tastiera: i settori restano visibili. */
let keyboard = false;
/** Indice del file mostrato nell'anteprima, `null` quando è chiusa. */
let peekAt: number | null = null;
/** Vero mentre un file è in volo: la corona non deve cambiare sotto il file. */
let dragging = false;
/** Dopo un rilascio il feed del cursore non deve riaprire la ruota per un attimo. */
let cursorMuted = 0;

/**
 * Quanto un file deve restare sopra un settore che ha una sotto-corona prima
 * che questa si apra da sola, senza rilasciare. Sotto i 300 ms si apre per
 * sbaglio, sopra i 550 sembra che non succeda niente: 420 è il punto in cui
 * il gesto si sente come un passo e non come un'attesa.
 */
const DWELL_MS = 260;
let dwellTimer: number | null = null;
let dwellKey = "";

interface DrawnSector {
  level: number;
  index: number;
  path: SVGPathElement;
  slot: HTMLElement;
}

const sectors: DrawnSector[] = [];
const live = new Map<string, QueueEvent>();

function layout(): { center: { x: number; y: number } } {
  const box = stage.getBoundingClientRect();
  return { center: { x: box.left + STAGE_CENTER, y: box.top + STAGE_CENTER } };
}

function setState(state: State): void {
  document.body.dataset.state = state;
}

function targetsOf(recipe: Recipe): string {
  const targets = [...new Set(recipe.rules.map((rule) => rule.target))];
  return targets.slice(0, 2).join(" · ").toUpperCase();
}

const SHORT_LABELS: Record<string, string> = {
  web: "Web",
  print: "Stampa",
  archive: "Archivio",
  email: "Email",
  ufficio: "Word",
};

function shortLabel(recipe: Recipe): string {
  const known = SHORT_LABELS[recipe.id];
  if (known) return known;
  return recipe.label.replace(/\s*\([^)]*\)/g, "").split(/\s+/)[0].slice(0, 12);
}

const TOOL_SHORT: Record<string, string> = {
  resize: "Ridimensiona",
  crop: "Ritaglia",
  rotate: "Ruota",
  blur: "Sfoca",
  background: "Sfondo",
  merge: "Unisci PDF",
  ocr: "OCR",
};

const TOOL_HINTS: Record<string, string> = {
  resize: "1600 px",
  crop: "quadrato",
  rotate: "90°",
  blur: "sfocatura",
  background: "esce in PNG",
  merge: "PDF in fila",
  ocr: "testo dalle immagini",
};

const TOOL_BADGE: Record<string, string> = {
  resize: "1600",
  crop: "1:1",
  rotate: "90°",
  blur: "6 px",
  background: "PNG",
  merge: "PDF+",
  ocr: "OCR",
};

const TOOL_TONE = "#cfc2ac";

function toolShort(tool: Tool): string {
  return TOOL_SHORT[tool.id] ?? tool.label.split(/\s+/)[0].slice(0, 12);
}

const FORMAT_LABELS: Record<string, string> = {
  jpeg: "JPG",
  tiff: "TIFF",
  jsonl: "JSONL",
  webp: "WebP",
  avif: "AVIF",
  docx: "DOCX",
  mp4: "MP4",
  bmp: "BMP",
  ico: "ICO",
  flac: "FLAC",
  ogg: "OGG",
  m4a: "M4A",
  aac: "AAC",
  mkv: "MKV",
  avi: "AVI",
  mov: "MOV",
};

function formatLabel(id: string): string {
  return FORMAT_LABELS[id] ?? id.toUpperCase();
}

const ACTION_HINTS: Record<string, string> = {
  convert: "scegli il formato",
  compress: "riduce la struttura",
  text: "in un .txt",
  pdfa: "profilo di stampa",
  merge: "pagine in fila",
  pages: "un PNG per pagina",
  ocr: "testo riconosciuto",
  resize: "scegli la larghezza",
  rotate: "scegli l'angolo",
  blur: "scegli l'intensità",
  crop: "quadrato al centro",
  zip: "in un archivio",
  unzip: "in una cartella",
  tar: "senza compressione",
  untar: "in una cartella",
  create: "scegli il tipo",
  extract: "scegli il tipo",
  gz: "un file solo",
  ungz: "il file originale",
  audio: "solo la traccia audio",
  ai: "modello locale",
  transcribe: "audio → testo",
};

const ACTION_BADGE: Record<string, string> = {
  convert: "→",
  resize: "1600",
  crop: "1:1",
  rotate: "90°",
  blur: "6 px",
  background: "PNG",
  compress: "↓",
  text: "TXT",
  pdfa: "PDF/A",
  merge: "PDF+",
  pages: "PNG",
  ocr: "OCR",
  zip: "ZIP",
  unzip: "ZIP",
  tar: "TAR",
  untar: "TAR",
  create: "ZIP+",
  extract: "ZIP−",
  gz: "GZ",
  ungz: "GZ",
  audio: "♪",
  ai: "AI",
  transcribe: "SRT",
};

/**
 * Ogni famiglia ha un colore e una sigla: la stessa pastiglia si ritrova
 * identica nella corona delle azioni e in quella delle scelte.
 */
const FAMILY_STYLE: Record<string, { tone: string; badge: string }> = {
  image: { tone: "#7fb6d9", badge: "IMG" },
  document: { tone: "#9db4d6", badge: "DOC" },
  pdf: { tone: "#e08a63", badge: "PDF" },
  data: { tone: "#8cc08a", badge: "DATA" },
  sheets: { tone: "#67bb9a", badge: "XLS" },
  archive: { tone: "#d9ab63", badge: "ZIP" },
  media: { tone: "#b291d6", badge: "A/V" },
};

function hint(): string {
  if (pending.length === 1) return "1 file · scegli un formato";
  if (pending.length > 1) return `${pending.length} file · scegli un formato`;
  return "trascina qui";
}

/** «1 file in attesa»: dice che il file è ancora qui, senza doverlo ritrascinare. */
function pendingNote(): string {
  if (pending.length === 0) return "";
  return pending.length === 1 ? "1 file in attesa" : `${pending.length} file in attesa`;
}

/* --------------------------------------------------------------- l'albero */

function actionNode(family: Family, action: RingAction, tone: string): RingNode {
  const base: RingNode = {
    key: action.id,
    text: action.label,
    badge: ACTION_BADGE[action.id] ?? action.label.slice(0, 3).toUpperCase(),
    tone,
    note: action.available ? undefined : action.note,
    disabled: !action.available,
  };

  if (action.options?.length) {
    return {
      ...base,
      children: action.options.map((option) => ({
        key: option.id,
        text: typeLabel(option, action),
        badge: typeLabel(option, action),
        tone,
        run: (paths) => performOption(family, action, option, paths),
      })),
    };
  }

  return {
    ...base,
    run: (paths) => performOption(family, action, { id: action.id, label: action.label }, paths),
  };
}

/** Nei formati la tessera è l'estensione; nelle misure è il valore. */
function typeLabel(option: RingOption, action: RingAction): string {
  if (action.id === "convert") return formatLabel(option.id);
  return option.label;
}

function familyNodes(): RingNode[] {
  return families.map((family) => {
    const style = FAMILY_STYLE[family.id] ?? { tone: TOOL_TONE, badge: "···" };
    const actions = family.actions ?? [];
    return {
      key: family.id,
      text: family.label,
      badge: style.badge,
      tone: style.tone,
      note: family.note,
      children: actions.length === 0 ? undefined : actions.map((a) => actionNode(family, a, style.tone)),
    };
  });
}

function toolNodes(): RingNode[] {
  return tools.map((tool) => ({
    key: tool.id,
    text: toolShort(tool),
    badge: TOOL_BADGE[tool.id] ?? tool.label.slice(0, 3).toUpperCase(),
    tone: TOOL_TONE,
    note: TOOL_HINTS[tool.id],
    run: (paths) =>
      tool.id === "ocr"
        ? execute("OCR", () => api.ocr({ items: paths }))
        : execute(toolShort(tool), () => api.tool({ tool: tool.id, items: paths })),
  }));
}

function roots(): RingNode[] {
  return face === "back" ? toolNodes() : familyNodes();
}

function levelNodes(level: number): RingNode[] {
  if (level === 0) return roots();
  return stack[level - 1]?.children ?? [];
}

/* ---------------------------------------------------------------- disegno */

function pointFor(level: number, index: number, count: number): { x: number; y: number } {
  // Con una sola voce l'etichetta va in alto: in basso sembrerebbe fuori
  // dalla corona, e non c'è nessuno spicchio che la contenga.
  const degrees = count === 1 ? 0 : (index + 0.5) * (360 / count);
  const angle = (degrees * Math.PI) / 180;
  const radius = RINGS[level].label;
  return { x: Math.sin(angle) * radius, y: -Math.cos(angle) * radius };
}

function render(): void {
  document.body.dataset.mode = face === "back" ? "tools" : stack.length ? "family" : "front";
  document.body.dataset.depth = String(stack.length);

  sectors.length = 0;
  labels.replaceChildren();
  bands.forEach((bandGroup, level) => {
    bandGroup.replaceChildren();
    if (level > stack.length) return;

    const nodes = levelNodes(level);
    const band = RINGS[level];

    nodes.forEach((node, index) => {
      const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
      shape.setAttribute("d", bandPath(index, nodes.length, band));
      shape.setAttribute("class", node.disabled ? "sector off" : "sector");
      shape.dataset.level = String(level);
      shape.style.setProperty("--tone", node.tone);
      shape.style.animationDelay = `${level * 40 + index * 12}ms`;
      shape.addEventListener("click", () => choose(level, index));
      shape.addEventListener("pointerenter", () => focusOn(level, index));
      shape.addEventListener("pointerleave", () => {
        if (keyboard) return;
        if (hovered?.level === level && hovered.index === index) {
          hovered = null;
          paint();
        }
      });
      bandGroup.append(shape);

      const point = pointFor(level, index, nodes.length);
      const slot = document.createElement("div");
      slot.className = "slot";
      slot.dataset.level = String(level);
      slot.style.setProperty("--tone", node.tone);
      slot.style.animationDelay = `${level * 40 + index * 12}ms`;

      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = node.badge;

      if (node.badge === node.text) {
        slot.classList.add("solo");
        slot.append(badge);
      } else {
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = node.text;
        slot.append(badge, name);
      }

      labels.append(slot);
      // La misura viene dall'elemento, non da una costante: una tessera larga
      // veniva spinta verso il centro e la corona esterna perdeva il cerchio.
      const halfWidth = (slot.offsetWidth || (level === 0 ? 60 : 88)) / 2;
      const halfHeight = (slot.offsetHeight || 30) / 2;
      const clampX = Math.min(
        Math.max(STAGE_CENTER + point.x, halfWidth + 2),
        STAGE_SIZE - halfWidth - 2,
      );
      const clampY = Math.min(
        Math.max(STAGE_CENTER + point.y, halfHeight + 2),
        STAGE_SIZE - halfHeight - 2,
      );
      slot.style.left = `${clampX}px`;
      slot.style.top = `${clampY}px`;

      sectors.push({ level, index, path: shape, slot });
    });
  });

  paint();
}

function hubTextFor(node: RingNode | undefined): { title: string; sub: string } {
  if (!node) {
    const current = stack[stack.length - 1];
    if (current) {
      return {
        title: current.text,
        sub: pending.length > 0 ? `${pendingNote()} · Spazio` : "Esc per tornare",
      };
    }
    if (face === "back") {
      return {
        title: "Strumenti",
        sub: pending.length > 0 ? `${pendingNote()} · clic` : "clic per il fronte",
      };
    }
    return {
      title: "MUTA",
      sub: pending.length > 0 ? `${pendingNote()} · Spazio` : hint(),
    };
  }

  if (node.disabled) return { title: node.text, sub: node.note ?? "non disponibile" };
  if (node.children?.length) {
    const count = node.children.length;
    return { title: node.text, sub: `${count} ${count === 1 ? "scelta" : "scelte"}` };
  }
  return {
    title: node.text,
    sub: pending.length > 0 ? "clic per applicare" : (node.note ?? "trascina i file"),
  };
}

function paint(): void {
  sectors.forEach((sector) => {
    const on = hovered?.level === sector.level && hovered.index === sector.index;
    sector.path.classList.toggle("on", on);
    sector.slot.classList.toggle("on", on);
  });
  if (busy) return;

  const node = hovered ? levelNodes(hovered.level)[hovered.index] : undefined;
  const text = hubTextFor(node);
  hubTitle.textContent = text.title;
  hubSub.textContent = text.sub;
}

function focusOn(level: number, index: number): void {
  hovered = { level, index };
  paint();
}

/* ------------------------------------------------ aprire senza rilasciare */

/** Accende il settore su cui il file sta sostando mentre si aspetta. */
function markHold(key: string | null): void {
  for (const sector of sectors) {
    sector.path.classList.toggle("hold", key === `${sector.level}:${sector.index}`);
  }
}

function clearDwell(): void {
  if (dwellTimer !== null) {
    window.clearTimeout(dwellTimer);
    dwellTimer = null;
  }
  dwellKey = "";
  markHold(null);
}

/**
 * Sostare su un settore che ha figli apre la corona successiva: è il gesto
 * «scendo di marcia», e funziona solo sull'anello più esterno, quello che stai
 * scegliendo adesso. Il file resta in mano per tutta la durata del gesto: non
 * si rilascia niente finché non si è arrivati al formato.
 */
function holdToOpen(level: number, index: number): void {
  if (busy || level !== stack.length) return;
  const node = levelNodes(level)[index];
  if (!node || node.disabled || !node.children?.length) return;

  const key = `${level}:${index}`;
  if (key === dwellKey) return;

  clearDwell();
  dwellKey = key;
  markHold(key);

  dwellTimer = window.setTimeout(() => {
    dwellTimer = null;
    dwellKey = "";
    markHold(null);
    if (busy) return;
    // Il settore va riletto: nel frattempo la ruota può essere cambiata.
    const waiting = levelNodes(stack.length)[index];
    if (!waiting || waiting.disabled || !waiting.children?.length) return;
    stack.push(waiting);
    hovered = null;
    render();
  }, DWELL_MS);
}

/* ------------------------------------------------------------- le scelte */

function choose(level: number, index: number): void {
  if (busy) return;
  const node = levelNodes(level)[index];
  if (!node) return;

  if (node.disabled) {
    hubTitle.textContent = node.text;
    hubSub.textContent = node.note ?? "non disponibile";
    return;
  }

  // Scegliere una corona interna chiude quelle più esterne: è un cambio,
  // non una sostituzione, ma la strada oltre il punto scelto non vale più.
  stack = stack.slice(0, level);

  if (node.children?.length) {
    stack.push(node);
    hovered = null;
    render();
    return;
  }

  const paths = pending;
  if (paths.length === 0) {
    hubTitle.textContent = node.text;
    hubSub.textContent = "prima trascina i file";
    return;
  }
  void node.run?.(paths);
}

async function performOption(
  family: Family,
  action: RingAction,
  option: RingOption,
  paths: string[],
): Promise<void> {
  if (action.id === "convert" || action.id === "audio") {
    if (family.id === "sheets") return convertSheet(option.id, paths);
    return convertTo(option.id, paths);
  }
  if (action.id === "ai") {
    return execute("Riassumi", () => api.ai({ items: paths }));
  }
  if (action.id === "transcribe") {
    return execute("Trascrivi", () => api.transcribe({ items: paths }));
  }
  if (action.id === "create" || action.id === "extract") {
    return execute(`${action.label} ${option.label}`, () =>
      api.archive({ op: option.id, items: paths }),
    );
  }
  if (action.id === "resize") {
    return execute(`Ridimensiona ${option.label}`, () =>
      api.tool({ tool: "resize", items: paths, width: Number(option.id) }),
    );
  }
  if (action.id === "rotate") {
    return execute(`Ruota ${option.label}`, () =>
      api.tool({ tool: "rotate", items: paths, angle: Number(option.id) }),
    );
  }
  if (action.id === "blur") {
    return execute(`Sfoca ${option.label}`, () =>
      api.tool({ tool: "blur", items: paths, sigma: Number(option.id) }),
    );
  }
  if (action.id === "crop") {
    return execute("Ritaglia", () => api.tool({ tool: "crop", items: paths }));
  }
  if (action.id === "background") {
    return execute("Togli lo sfondo", () => api.tool({ tool: "background", items: paths }));
  }
  if (action.id === "ocr") {
    return execute("OCR", () => api.ocr({ items: paths }));
  }
  if (family.id === "archive") {
    return execute(action.label, () => api.archive({ op: action.id, items: paths }));
  }
  if (family.id === "pdf") {
    return execute(action.label, () => api.pdf({ op: action.id, items: paths }));
  }
  return Promise.resolve();
}

/** Un lavoro che risponde con dei file: strumenti, PDF, archivi, OCR. */
async function execute(label: string, job: () => Promise<Reply<JobReply>>): Promise<void> {
  if (busy) return;
  busy = true;
  total = 1;
  live.clear();
  pending = [];
  setState("busy");
  setProgress(0);
  hubTitle.textContent = "…";
  hubSub.textContent = label;

  const response = await job();
  busy = false;

  if (!response.ok) {
    hubTitle.textContent = "!";
    hubSub.textContent = response.error ?? "il lavoro non è partito";
    // Un errore va letto: due secondi e mezzo non bastavano nemmeno per
    // arrivare con gli occhi al testo.
    setTimeout(reset, 9000);
    return;
  }

  const count = response.data?.outputs.length ?? 0;
  if (count === 0) {
    setState("done");
    hubTitle.textContent = "–";
    hubSub.textContent = response.data?.note ?? "niente da fare";
    setTimeout(reset, 2400);
    return;
  }

  setProgress(1);
  setState("done");
  hubTitle.textContent = "✓";
  hubSub.textContent = count === 1 ? "1 file" : `${count} file`;
  setTimeout(reset, 1800);
}

function setProgress(fraction: number): void {
  const clamped = Math.max(0, Math.min(1, fraction));
  hubTitle.textContent = `${Math.round(clamped * 100)}%`;
  arc.setAttribute("stroke-dasharray", `${ARC_LENGTH}`);
  arc.setAttribute("stroke-dashoffset", `${ARC_LENGTH * (1 - clamped)}`);
}

/* --------------------------------------------------- conversioni con coda */

async function convertTo(target: string, paths: string[]): Promise<void> {
  if (busy || paths.length === 0 || !target) return;
  busy = true;
  total = paths.length;
  live.clear();
  pending = [];
  setState("busy");
  setProgress(0);
  hubSub.textContent = formatLabel(target);

  const started = await api.start({
    items: paths.map((file) => ({ id: file, source: file })),
    settings: { to: target, policy: "suffix" },
  });

  if (!started.ok) {
    busy = false;
    hubTitle.textContent = "!";
    hubSub.textContent = started.error ?? "la conversione non è partita";
    setTimeout(reset, 2600);
  }
}

async function convertSheet(target: string, paths: string[]): Promise<void> {
  if (busy || paths.length === 0) return;
  busy = true;
  total = paths.length;
  live.clear();
  pending = [];
  setState("busy");
  setProgress(0);
  hubSub.textContent = formatLabel(target);

  const response = await api.sheets({ items: paths, to: target });
  busy = false;
  if (!response.ok) {
    hubTitle.textContent = "!";
    hubSub.textContent = response.error ?? "il foglio non è partito";
    setTimeout(reset, 2800);
    return;
  }
  const count = response.data?.outputs.length ?? 0;
  setProgress(1);
  setState("done");
  hubTitle.textContent = "✓";
  hubSub.textContent = count === 1 ? "1 file" : `${count} file`;
  setTimeout(reset, 1800);
}

async function convertWithIntent(recipe: Recipe, paths: string[]): Promise<void> {
  if (busy || paths.length === 0) return;
  busy = true;
  total = paths.length;
  live.clear();
  setState("busy");
  setProgress(0);
  hubSub.textContent = recipe.label;

  const started = await api.start({
    items: paths.map((file) => ({ id: file, source: file })),
    settings: { intent: recipe.id, policy: "suffix" },
  });

  if (!started.ok) {
    busy = false;
    hubTitle.textContent = "!";
    hubSub.textContent = started.error ?? "la conversione non è partita";
    setTimeout(reset, 2600);
  }
}

function finish(done: number, failed: number): void {
  busy = false;
  setProgress(1);
  setState("done");
  hubTitle.textContent = failed > 0 ? `${done}/${done + failed}` : "✓";
  hubSub.textContent =
    failed > 0 ? `${failed} non riusciti` : `${done} convertit${done === 1 ? "o" : "i"}`;
  setTimeout(reset, 1800);
}

/* ------------------------------------------------------------- anteprima */

function closePeek(): void {
  if (peekAt === null) return;
  peekAt = null;
  peekEl.hidden = true;
  delete document.body.dataset.peek;
  peekBody.replaceChildren();
  peekName.textContent = "anteprima";
  peekDetail.textContent = "";
  peekCount.textContent = "";
}

async function showPeek(index: number): Promise<void> {
  if (pending.length === 0) return;
  const at = Math.max(0, Math.min(index, pending.length - 1));
  peekAt = at;
  peekEl.hidden = false;
  document.body.dataset.peek = "on";
  peekBody.replaceChildren();
  peekName.textContent = pending[at].split(/[\\/]/).pop() ?? "anteprima";
  peekDetail.textContent = "carico…";
  peekCount.textContent = pending.length > 1 ? `${at + 1} di ${pending.length}` : "";

  const response = await api.preview({ path: pending[at] });
  if (peekAt !== at) return;

  if (!response.ok || !response.data) {
    peekDetail.textContent = response.error ?? "anteprima non disponibile";
    return;
  }

  const data = response.data;
  peekName.textContent = data.title;
  peekDetail.textContent = data.detail;

  if (data.image) {
    const image = document.createElement("img");
    image.src = data.image;
    image.alt = data.title;
    peekBody.append(image);
  } else if (data.text) {
    const text = document.createElement("pre");
    text.textContent = data.text;
    peekBody.append(text);
  } else {
    const badge = document.createElement("div");
    badge.className = "peek-badge";
    badge.textContent = data.title.split(".").pop()?.toUpperCase() ?? "FILE";
    peekBody.append(badge);
  }
}

/* --------------------------------------------------------------- trascina */

function carriesFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

function relax(): void {
  hovered = null;
  paint();
  if (!busy) setState(pending.length > 0 ? "pending" : "idle");
}

/** Quale settore, di quale corona, sta sotto il punto. */
function hitTest(point: { x: number; y: number }): { level: number; index: number } | null {
  const center = layout().center;
  for (let level = Math.min(stack.length, RINGS.length - 1); level >= 0; level -= 1) {
    const nodes = levelNodes(level);
    if (nodes.length === 0) continue;
    const index = bandAt(point, center, RINGS[level], nodes.length);
    if (index !== null) return { level, index };
  }
  return null;
}

function onDrag(event: DragEvent): void {
  event.preventDefault();
  if (busy || !carriesFiles(event)) return;
  dragging = true;
  if (document.body.dataset.state === "idle" || document.body.dataset.state === "pending") {
    setState("open");
  }
  const hit = hitTest({ x: event.clientX, y: event.clientY });
  if (hit) {
    focusOn(hit.level, hit.index);
    holdToOpen(hit.level, hit.index);
  } else {
    clearDwell();
    hovered = null;
    paint();
  }
}

async function onDrop(event: DragEvent): Promise<void> {
  event.preventDefault();
  dragging = false;
  cursorMuted = Date.now() + 400;
  clearDwell();
  const paths = Array.from(event.dataTransfer?.files ?? [])
    .map((file) => api.pathForFile(file))
    .filter((path) => path.length > 0);
  const hit = hitTest({ x: event.clientX, y: event.clientY });
  closePeek();
  hovered = null;
  setState("idle");

  if (paths.length === 0) return;
  api.dropped();

  if (!hit) {
    // Al centro del fronte vale l'intento predefinito delle impostazioni.
    const fallback = recipes.find((recipe) => recipe.id === defaultIntent);
    if (face === "front" && stack.length === 0 && fallback) {
      await convertWithIntent(fallback, paths);
      return;
    }
    pending = paths;
    setState("pending");
    hubSub.textContent = face === "back" ? "scegli uno strumento" : "scegli una famiglia";
    paint();
    return;
  }

  pending = paths;
  choose(hit.level, hit.index);
  paint();
}

/* ------------------------------------------------------------------ stati */

function reset(): void {
  live.clear();
  clearDwell();
  hovered = null;
  arc.setAttribute("stroke-dashoffset", `${ARC_LENGTH}`);
  setState(pending.length > 0 ? "pending" : "idle");
  paint();
}

function showOtherFace(): void {
  if (busy) return;
  if (peekAt !== null) {
    closePeek();
    return;
  }
  face = face === "front" ? "back" : "front";
  stack = [];
  clearDwell();
  hovered = null;
  render();
  reset();
}

/* ------------------------------------------------------------ navigazione */

function deepest(): number {
  return stack.length;
}

function moveFocus(delta: number): void {
  const level = deepest();
  const nodes = levelNodes(level);
  if (nodes.length === 0) return;
  keyboard = true;
  document.body.dataset.keyboard = "on";
  const current = hovered?.level === level ? hovered.index : null;
  const next =
    current === null
      ? delta > 0
        ? 0
        : nodes.length - 1
      : (current + delta + nodes.length) % nodes.length;
  hovered = { level, index: next };
  paint();
}

function focusEdge(edge: "first" | "last"): void {
  const level = deepest();
  const nodes = levelNodes(level);
  if (nodes.length === 0) return;
  keyboard = true;
  document.body.dataset.keyboard = "on";
  hovered = { level, index: edge === "first" ? 0 : nodes.length - 1 };
  paint();
}

function focusIndex(index: number): void {
  const level = deepest();
  if (index < 0 || index >= levelNodes(level).length) return;
  keyboard = true;
  document.body.dataset.keyboard = "on";
  hovered = { level, index };
  paint();
}

function stepBack(): void {
  clearDwell();
  if (peekAt !== null) {
    closePeek();
    return;
  }
  if (stack.length > 0) {
    stack.pop();
    hovered = null;
    render();
    return;
  }
  reset();
}

async function init(): Promise<void> {
  if (!api) {
    hubSub.textContent = "ponte assente";
    return;
  }

  const boot = await api.bootstrap();
  if (boot.ok && boot.data) {
    tools = boot.data.tools ?? [];
    families = boot.data.families ?? [];
    recipes = boot.data.recipes ?? [];
    defaultIntent = boot.data.settings?.defaultIntent ?? "web";
    render();
  }

  const startup = await api.startup();
  if (startup.ok && startup.data) pending = startup.data.paths;

  reset();

  api.onItem((item) => {
    live.set(item.id, item);
    let progress = 0;
    for (const entry of live.values()) {
      progress += entry.status === "running" ? Math.min(0.99, entry.fraction) : 1;
    }
    setProgress(progress / Math.max(1, total));
  });

  api.onRunEnd(() => {
    if (!busy) return;
    const done = [...live.values()].filter((entry) => entry.status === "done").length;
    const failed = [...live.values()].filter(
      (entry) => entry.status === "failed" || entry.status === "cancelled",
    ).length;
    finish(done, failed);
  });

  // Il gesto che conta: il processo principale segue il cursore durante il
  // trascinamento di sistema e manda la posizione relativa alla finestra.
  // Ogni tick riapre la corona sotto il file, senza rilasciarlo.
  api.onDrag((active) => {
    dragging = active;
    if (active) return;
    clearDwell();
    relax();
  });

  api.onCursor((point) => {
    if (busy || Date.now() < cursorMuted) return;
    if (!dragging) {
      dragging = true;
      const state = document.body.dataset.state;
      if (state === "idle" || state === "pending") setState("open");
    }
    const hit = point.inside ? hitTest({ x: point.x, y: point.y }) : null;
    if (hit) {
      focusOn(hit.level, hit.index);
      holdToOpen(hit.level, hit.index);
    } else {
      clearDwell();
      hovered = null;
      paint();
    }
  });

  document.getElementById("hub")?.addEventListener("click", showOtherFace);
  peekEl.addEventListener("click", closePeek);

  // Rotellina: gira la corona più profonda, come le frecce ma senza muovere
  // il cursore. Sopra il centro non fa niente, così non ruba lo scroll a nessuno.
  window.addEventListener(
    "wheel",
    (event) => {
      if (busy) return;
      const level = deepest();
      const nodes = levelNodes(level);
      if (nodes.length < 2) return;
      event.preventDefault();
      const current = hovered?.level === level ? hovered.index : 0;
      const delta = event.deltaY > 0 ? 1 : -1;
      focusOn(level, (current + delta + nodes.length) % nodes.length);
    },
    { passive: false },
  );

  window.addEventListener("keydown", (event) => {
    switch (event.key) {
      case "ArrowRight":
      case "ArrowLeft":
        if (peekAt !== null) {
          event.preventDefault();
          void showPeek(peekAt + (event.key === "ArrowRight" ? 1 : -1));
          return;
        }
        event.preventDefault();
        moveFocus(event.key === "ArrowRight" ? 1 : -1);
        return;
      case "Tab":
        event.preventDefault();
        moveFocus(event.shiftKey ? -1 : 1);
        return;
      case "ArrowDown":
        // Entra nella scelta puntata: scende di una marcia.
        event.preventDefault();
        choose(hovered?.level ?? deepest(), hovered?.index ?? 0);
        return;
      case "ArrowUp":
        // Torna di una corona, senza perdere i file.
        event.preventDefault();
        if (peekAt !== null) closePeek();
        else stepBack();
        return;
      case "Home":
        event.preventDefault();
        focusEdge("first");
        return;
      case "End":
        event.preventDefault();
        focusEdge("last");
        return;
      case "Enter":
        event.preventDefault();
        choose(hovered?.level ?? deepest(), hovered?.index ?? 0);
        return;
      case " ":
        event.preventDefault();
        if (peekAt !== null) closePeek();
        else void showPeek(0);
        return;
      case "Escape":
        event.preventDefault();
        stepBack();
        return;
      default:
        break;
    }

    if (/^[1-9]$/.test(event.key)) {
      event.preventDefault();
      focusIndex(Number(event.key) - 1);
    }
  });

  window.addEventListener("pointermove", () => {
    if (!keyboard) return;
    keyboard = false;
    document.body.dataset.keyboard = "off";
  });

  window.addEventListener("dragenter", onDrag);
  window.addEventListener("dragover", onDrag);
  window.addEventListener("dragleave", (event) => {
    if ((event as DragEvent).relatedTarget === null) {
      dragging = false;
      clearDwell();
      relax();
    }
  });
  window.addEventListener("drop", (event) => void onDrop(event as DragEvent));
  window.addEventListener("dragend", () => {
    dragging = false;
    clearDwell();
    relax();
  });
}

void init();
