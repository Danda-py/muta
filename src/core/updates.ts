/**
 * Aggiornamenti: quando ha senso cercarli.
 *
 * Due condizioni, entrambe necessarie. La prima è tecnica: solo un'app
 * installata ha un pacchetto da sostituire — in sviluppo non c'è niente da
 * aggiornare e il controllo finirebbe in un errore. La seconda è una scelta
 * dell'utente: MUTA non fa richieste di rete all'avvio, e un controllo di
 * versione è una richiesta di rete. Chi non lo vuole lo spegne dalle
 * impostazioni e resta completamente offline.
 *
 * Il modulo resta separato dal processo principale perché è l'unica parte
 * dell'aggiornamento che si può provare senza Electron.
 */

export interface UpdateCheckInput {
  /** L'app gira da un pacchetto installato, non da `npm run desktop`. */
  packaged: boolean;
  /** L'utente ha lasciato attivo il controllo nelle impostazioni. */
  enabled: boolean;
}

export function shouldCheckForUpdates(input: UpdateCheckInput): boolean {
  return input.packaged && input.enabled;
}
