export type Category =
  | "image"
  | "document"
  | "data"
  | "spreadsheet"
  | "media"
  | "archive"
  | "model3d"
  | "vector";

export interface Format {
  id: string;
  category: Category;
  /** Estensioni riconosciute, in minuscolo e senza punto. */
  ext: string[];
  /** Il formato memorizza pixel/campioni in modo lossy per natura. */
  lossy: boolean;
  /** Cosa si perde inevitabilmente uscendo in questo formato. */
  caveat?: string;
}

export interface EngineOption {
  quality?: number;
  stripMetadata?: boolean;
  [key: string]: unknown;
}

export interface RunInput {
  source: string;
  target: string;
  from: string;
  to: string;
  options: EngineOption;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

export interface RunResult {
  bytes: number;
  warnings: string[];
}

export interface Engine {
  id: string;
  label: string;
  /** Formati accettati in ingresso. */
  input: string[];
  /** Formati prodotti in uscita. */
  output: string[];
  /** Costo di default della conversione: 0 = nessuna perdita. */
  cost: number;
  /** Costo specifico della coppia, quando dipende dai formati. */
  costOf?(from: string, to: string): number;
  /** Messaggio per l'utente su ciò che questa rotta perde. */
  note?: string;
  noteOf?(from: string, to: string): string | undefined;
  /** Binario di sistema richiesto, se il motore è esterno. */
  requires?: string;
  available(): boolean | Promise<boolean>;
  run(input: RunInput): Promise<RunResult>;
}

export interface Step {
  engine: string;
  from: string;
  to: string;
  cost: number;
  note?: string;
}

export interface Route {
  steps: Step[];
  cost: number;
  /** Tutti i passi sono dichiarati senza perdita. */
  lossless: boolean;
  /** Cosa l'utente perde davvero, in italiano, deduplicato. */
  warnings: string[];
}

export interface PlanOptions {
  maxSteps?: number;
  /** Formati che l'utente non accetta; default: nessun limite. */
  blockedFormats?: string[];
}
