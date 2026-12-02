// Preload in CommonJS: è l'unico file non compilato, ed è deliberatamente
// piccolo. Espone un'API stretta (nessun accesso a Node o al filesystem) e
// inoltra gli aggiornamenti della coda al renderer, che è la ruota e nient'altro.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const listeners = new Set();
const endListeners = new Set();
const dragListeners = new Set();
const cursorListeners = new Set();
const overlayListeners = new Set();

ipcRenderer.on("muta:item", (_event, item) => {
  for (const listener of listeners) listener(item);
});

ipcRenderer.on("muta:run-end", () => {
  for (const listener of endListeners) listener();
});

ipcRenderer.on("muta:drag", (_event, active) => {
  for (const listener of dragListeners) listener(Boolean(active));
});

ipcRenderer.on("muta:cursor", (_event, point) => {
  for (const listener of cursorListeners) listener(point);
});

ipcRenderer.on("muta:overlay", (_event, payload) => {
  for (const listener of overlayListeners) listener(payload);
});
contextBridge.exposeInMainWorld("muta", {
  bootstrap: () => ipcRenderer.invoke("muta:bootstrap"),
  startup: () => ipcRenderer.invoke("muta:startup"),
  start: (payload) => ipcRenderer.invoke("muta:start", payload),
  tool: (payload) => ipcRenderer.invoke("muta:tool", payload),
  sheets: (payload) => ipcRenderer.invoke("muta:sheets", payload),
  pdf: (payload) => ipcRenderer.invoke("muta:pdf", payload),
  archive: (payload) => ipcRenderer.invoke("muta:archive", payload),
  preview: (payload) => ipcRenderer.invoke("muta:preview", payload),
  ocr: (payload) => ipcRenderer.invoke("muta:ocr", payload),
  ai: (payload) => ipcRenderer.invoke("muta:ai", payload),
  transcribe: (payload) => ipcRenderer.invoke("muta:transcribe", payload),
  getSettings: () => ipcRenderer.invoke("muta:settings:get"),
  setSettings: (payload) => ipcRenderer.invoke("muta:settings:set", payload),
  // Electron 32+ non espone più File.path: il percorso si chiede qui.
  pathForFile: (file) => webUtils.getPathForFile(file),
  // Il file è caduto dentro la ruota: non è un trascinamento da richiudere.
  dropped: () => ipcRenderer.send("muta:drop"),
  onItem: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  onRunEnd: (listener) => {
    endListeners.add(listener);
    return () => endListeners.delete(listener);
  },
  // Il processo principale segue il cursore durante un trascinamento di
  // sistema: gli eventi ``dragover`` non arrivano abbastanza spesso perché una
  // corona possa aprirsi da sola mentre il file è ancora in mano.
  onDrag: (listener) => {
    dragListeners.add(listener);
    return () => dragListeners.delete(listener);
  },
  onCursor: (listener) => {
    cursorListeners.add(listener);
    return () => cursorListeners.delete(listener);
  },
  // Bordo e isola: chi li disegna riceve solo stato e avanzamento.
  onOverlay: (listener) => {
    overlayListeners.add(listener);
    return () => overlayListeners.delete(listener);
  },
  // Lo stato attuale: la pagina può nascere dopo l'ultimo aggiornamento.
  overlayState: () => ipcRenderer.invoke("muta:overlay:state"),
});
