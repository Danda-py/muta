import sharp from "sharp";

/**
 * Segmentazione opzionale: la maschera di un modello ONNX scelto dall'utente.
 *
 * Il ritaglio su fondo pieno (`tools.ts`) non ha bisogno di niente: guarda il
 * bordo e toglie il colore connesso. Una fotografia con persone, capelli e
 * sfondo sfocato no — lì serve una rete che dica, pixel per pixel, cosa è
 * soggetto.
 *
 * MUTA non scarica pesi e non ne include: se c'è un modello sul disco e la
 * variabile `MUTA_BG_MODEL` (o `--model`) lo indica, si usa; altrimenti la
 * rimozione resta quella estrattiva. Il runtime `onnxruntime-node` è a sua
 * volta opzionale e viene caricato solo qui: se manca, l'errore dice cosa
 * installare invece di far fallire l'operazione senza spiegazione.
 */

/** U²-Net e i modelli che ne derivano lavorano a 320×320. */
const MODEL_SIZE = 320;
const MEAN = [0.485, 0.456, 0.406] as const;
const STD = [0.229, 0.224, 0.225] as const;

export interface Mask {
  width: number;
  height: number;
  /** Un byte per pixel: 0 sfondo, 255 soggetto. */
  data: Uint8Array;
}

/**
 * I punteggi di una rete non sono già 0–255: si riportano sul minimo e sul
 * massimo della mappa. Senza questo passaggio una maschera con valori
 * 0.02–0.31 diventa quasi tutta trasparente.
 */
export function normalizeScores(values: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(values.length);
  let min = Infinity;
  let max = -Infinity;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index] ?? 0;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const span = max - min;
  for (let index = 0; index < values.length; index += 1) {
    out[index] = span > 1e-6 ? Math.round((((values[index] ?? 0) - min) / span) * 255) : 0;
  }
  return out;
}

/** Applica la maschera: l'alfa esistente si moltiplica, non si sostituisce. */
export function applyMask(rgba: Buffer, width: number, height: number, mask: Mask): void {
  const total = width * height;
  for (let index = 0; index < total; index += 1) {
    const sourceX = Math.min(mask.width - 1, Math.floor((index % width) * (mask.width / width)));
    const sourceY = Math.min(mask.height - 1, Math.floor(Math.floor(index / width) * (mask.height / height)));
    const value = mask.data[sourceY * mask.width + sourceX] ?? 0;
    const offset = index * 4 + 3;
    rgba[offset] = Math.round(((rgba[offset] ?? 255) * value) / 255);
  }
}

export async function segment(source: string, modelPath: string): Promise<Mask> {
  let ort: {
    InferenceSession: { create(path: string): Promise<Session> };
    Tensor: new (type: "float32", data: Float32Array, dims: number[]) => unknown;
  };

  try {
    // Il nome passa da una variabile: il pacchetto è opzionale, e TypeScript
    // non deve pretendere che sia installato per compilare il progetto.
    const specifier = "onnxruntime-node";
    ort = (await import(specifier)) as unknown as typeof ort;
  } catch {
    throw new Error(
      "per usare un modello ONNX serve onnxruntime-node: installalo (npm install onnxruntime-node) e riprova",
    );
  }

  const { data, info } = await sharp(source, { failOn: "none" })
    .removeAlpha()
    .resize(MODEL_SIZE, MODEL_SIZE, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels = MODEL_SIZE * MODEL_SIZE;
  const input = new Float32Array(pixels * 3);
  for (let index = 0; index < pixels; index += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      const value = (data[index * 3 + channel] ?? 0) / 255;
      input[channel * pixels + index] = (value - MEAN[channel]!) / STD[channel]!;
    }
  }

  const session = await ort.InferenceSession.create(modelPath);
  const tensor = new ort.Tensor("float32", input, [1, 3, MODEL_SIZE, MODEL_SIZE]);
  const output = await session.run({
    [session.inputNames[0] ?? "input"]: tensor,
  } as Record<string, unknown>);
  const first = output[session.outputNames[0] ?? "output"] as
    | { data: Float32Array; dims: number[] }
    | undefined;
  if (!first) throw new Error("il modello non ha restituito una maschera");

  const dims = first.dims ?? [1, 1, MODEL_SIZE, MODEL_SIZE];
  const maskWidth = dims[dims.length - 1] ?? MODEL_SIZE;
  const maskHeight = dims[dims.length - 2] ?? MODEL_SIZE;
  const mask = normalizeScores(first.data);

  const resized = await sharp(Buffer.from(mask), {
    raw: { width: maskWidth, height: maskHeight, channels: 1 },
  })
    .resize(info.width, info.height, { fit: "fill" })
    .raw()
    .toBuffer();

  return { width: info.width, height: info.height, data: new Uint8Array(resized) };
}

interface Session {
  inputNames: string[];
  outputNames: string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array; dims: number[] }>>;
}
