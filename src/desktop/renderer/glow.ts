/**
 * L'overlay non disegna niente da solo: riceve stato, testo e avanzamento dal
 * processo principale, che è l'unico a sapere come sta andando la coda. Così
 * il bordo e l'isola raccontano la stessa cosa anche quando la ruota è chiusa.
 */

interface OverlayPayload {
  state: "loading" | "done" | "error";
  progress: number;
  text?: string;
  /** L'isola compare su un solo schermo: sugli altri basta il bordo. */
  island?: boolean;
  /** Altezza della barra dei menu: il bordo in alto parte da lì. */
  topInset?: number;
}

interface MutaWindow {
  onOverlay(listener: (payload: OverlayPayload) => void): () => void;
  overlayState(): Promise<OverlayPayload>;
}

const bridge = (window as unknown as { muta?: MutaWindow }).muta;
const island = document.getElementById("island") as HTMLElement;
const label = document.getElementById("island-label") as HTMLElement;
const bar = document.getElementById("island-bar") as HTMLElement;

const FALLBACK: Record<OverlayPayload["state"], string> = {
  loading: "Caricamento",
  done: "MUTA completato",
  error: "Qualcosa è andato storto",
};

function render(payload: OverlayPayload): void {
  document.body.dataset.state = payload.state;
  document.documentElement.style.setProperty(
    "--top-inset",
    `${Math.max(0, Math.round(payload.topInset ?? 0))}px`,
  );
  island.hidden = payload.island === false;
  label.textContent = payload.text?.trim() || FALLBACK[payload.state] || FALLBACK.loading;
  const progress = Number.isFinite(payload.progress) ? Math.max(0, Math.min(1, payload.progress)) : 0;
  bar.style.setProperty("--progress", String(progress));
}

bridge?.onOverlay(render);

// La finestra può nascere dopo che il lavoro è già partito: si chiede lo
// stato invece di aspettare il prossimo aggiornamento.
void bridge?.overlayState().then(render).catch(() => {});
