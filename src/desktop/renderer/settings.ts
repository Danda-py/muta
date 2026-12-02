/**
 * Impostazioni: quattro cose che nella ruota non ci stanno — la combinazione,
 * se restare sempre visibile, dove comparire, e l'intento del rilascio al
 * centro. Ogni modifica si applica subito e, se non è possibile, si vede
 * perché; nessun pulsante "Salva" che finge di aver fatto qualcosa.
 */

interface Reply<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

interface Recipe {
  id: string;
  label: string;
}

interface SettingsState {
  shortcut: string;
  activeShortcut: string;
  always: boolean;
  position: "corner" | "center" | "current";
  defaultIntent: string;
  glow: boolean;
  updates: boolean;
}

interface MutaApi {
  bootstrap(): Promise<Reply<{ recipes: Recipe[]; version?: string }>>;
  getSettings(): Promise<Reply<SettingsState>>;
  setSettings(next: Partial<SettingsState>): Promise<Reply<SettingsState>>;
}

const api = (window as unknown as { muta: MutaApi }).muta;

const shortcut = document.getElementById("shortcut") as HTMLInputElement;
const always = document.getElementById("always") as HTMLInputElement;
const glow = document.getElementById("glow") as HTMLInputElement;
const updates = document.getElementById("updates") as HTMLInputElement;
const intent = document.getElementById("intent") as HTMLSelectElement;
const statusLine = document.getElementById("status") as HTMLElement;
const radios = Array.from(
  document.querySelectorAll<HTMLInputElement>('input[name="position"]'),
);

function say(message: string, tone: "" | "good" | "bad" = ""): void {
  statusLine.textContent = message;
  statusLine.dataset.tone = tone;
}

function fill(state: SettingsState): void {
  shortcut.value = state.shortcut;
  always.checked = state.always;
  glow.checked = state.glow;
  updates.checked = state.updates;
  // "current" non è una scelta del menù (la posizione la muovi trascinando):
  // se è quella salvata, la radio la mostra senza poterla selezionare.
  const preset = radios.some((radio) => radio.value === state.position) ? state.position : "current";
  for (const radio of radios) radio.checked = radio.value === preset;
  intent.value = state.defaultIntent;
  if (state.activeShortcut && state.activeShortcut !== state.shortcut) {
    say(`In uso: ${state.activeShortcut}`, "bad");
  }
}

async function save(next: Partial<SettingsState>): Promise<void> {
  const response = await api.setSettings(next);
  if (!response.ok || !response.data) {
    say(response.error ?? "non salvato", "bad");
    const current = await api.getSettings();
    if (current.ok && current.data) fill(current.data);
    return;
  }
  fill(response.data);
  say("Salvato", "good");
}

async function init(): Promise<void> {
  if (!api) {
    say("ponte assente", "bad");
    return;
  }

  const [boot, current] = await Promise.all([api.bootstrap(), api.getSettings()]);

  if (boot.ok && boot.data) {
    // La versione serve a capire quale build si sta guardando: senza, si
    // finisce a discutere di una ruota che nel frattempo è già cambiata.
    const version = document.getElementById("version");
    if (version) version.textContent = boot.data.version ? `MUTA ${boot.data.version}` : "";
    intent.replaceChildren();
    for (const recipe of boot.data.recipes) {
      const option = document.createElement("option");
      option.value = recipe.id;
      option.textContent = recipe.label;
      intent.append(option);
    }
  }

  if (!current.ok || !current.data) {
    say(current.error ?? "impostazioni non leggibili", "bad");
    return;
  }
  fill(current.data);

  shortcut.addEventListener("change", () => {
    const value = shortcut.value.trim();
    if (!value) {
      say("una combinazione serve", "bad");
      return;
    }
    void save({ shortcut: value });
  });

  shortcut.addEventListener("keydown", (event) => {
    if (event.key === "Enter") shortcut.blur();
  });

  always.addEventListener("change", () => void save({ always: always.checked }));

  glow.addEventListener("change", () => void save({ glow: glow.checked }));

  updates.addEventListener("change", () => void save({ updates: updates.checked }));

  for (const radio of radios) {
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      void save({ position: radio.value as SettingsState["position"] });
    });
  }

  intent.addEventListener("change", () => void save({ defaultIntent: intent.value }));

  document.getElementById("close")?.addEventListener("click", () => window.close());
}

void init();
