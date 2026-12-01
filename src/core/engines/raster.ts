/**
 * Lettori per i raster che libvips non legge: BMP e ICO.
 *
 * sharp conosce PNG, JPEG, WebP, AVIF, TIFF, GIF e SVG; BMP e ICO sono
 * scrivibili ma non leggibili. Senza questi due decodificatori la tabella dei
 * formati direbbe una cosa falsa — «BMP, ICO» sulla stessa riga dell'ingresso —
 * quindi li leggiamo qui, in JavaScript puro, e passiamo i pixel a sharp.
 *
 * Solo il sottoinsieme che si incontra davvero: bitmap RGB/RGBA non compressi
 * (24 e 32 bit) e le icone con dentro un PNG o un DIB. Formati esotici (RLE,
 * palette, 16 bit) restituiscono `null`: meglio un errore chiaro che pixel
 * sbagliati.
 */

export interface RawImage {
  data: Buffer;
  width: number;
  height: number;
}

/** BMP non compresso (BI_RGB / BI_BITFIELDS) a 24 o 32 bit. */
export function decodeBmp(bytes: Buffer): RawImage | null {
  if (bytes.length < 54 || bytes.toString("ascii", 0, 2) !== "BM") return null;

  const offset = bytes.readUInt32LE(10);
  const headerSize = bytes.readUInt32LE(14);
  if (headerSize < 40 || offset >= bytes.length) return null;

  const width = bytes.readInt32LE(18);
  const rawHeight = bytes.readInt32LE(22);
  const planes = bytes.readUInt16LE(26);
  const depth = bytes.readUInt16LE(28);
  const compression = bytes.readUInt32LE(30);

  if (planes !== 1 || width <= 0 || rawHeight === 0) return null;
  if (compression !== 0 && compression !== 3) return null;
  if (depth !== 24 && depth !== 32) return null;

  // Altezza negativa: righe dall'alto. Positiva: dal basso, il caso normale.
  const topDown = rawHeight < 0;
  return readPixels(bytes, {
    width,
    height: Math.abs(rawHeight),
    depth,
    offset,
    bottomUp: !topDown,
  });
}

/**
 * ICO: il payload più grande, che è quello che si vuole convertire. Se è un
 * PNG lo si usa così com'è; se è un DIB (formato pre-Vista) si decodifica.
 */
export function decodeIco(bytes: Buffer): { png?: Buffer; raw?: RawImage } | null {
  if (bytes.length < 22) return null;
  if (bytes.readUInt16LE(0) !== 0 || bytes.readUInt16LE(2) !== 1) return null;

  const count = bytes.readUInt16LE(4);
  if (count === 0 || 6 + count * 16 > bytes.length) return null;

  let best = -1;
  let area = -1;
  for (let index = 0; index < count; index += 1) {
    const at = 6 + index * 16;
    const width = bytes[at] || 256;
    const height = bytes[at + 1] || 256;
    if (width * height > area) {
      area = width * height;
      best = index;
    }
  }

  const at = 6 + best * 16;
  const size = bytes.readUInt32LE(at + 8);
  const start = bytes.readUInt32LE(at + 12);
  if (size === 0 || start + size > bytes.length) return null;
  const payload = bytes.subarray(start, start + size);

  if (payload.length >= 8 && payload.readUInt32BE(0) === 0x89504e47) {
    return { png: Buffer.from(payload) };
  }
  const raw = decodeDib(payload);
  return raw ? { raw } : null;
}

/**
 * Il DIB dentro un ICO: stesso BITMAPINFOHEADER di un BMP, ma l'altezza
 * dichiarata copre anche la maschera AND, quindi vale la metà.
 */
function decodeDib(bytes: Buffer): RawImage | null {
  if (bytes.length < 40) return null;

  const headerSize = bytes.readUInt32LE(0);
  if (headerSize < 40) return null;

  const width = bytes.readInt32LE(4);
  const doubled = bytes.readInt32LE(8);
  const depth = bytes.readUInt16LE(14);
  const compression = bytes.readUInt32LE(16);

  if (compression !== 0 || (depth !== 24 && depth !== 32)) return null;
  const height = Math.abs(doubled) / 2;
  if (width <= 0 || height <= 0 || !Number.isInteger(height)) return null;

  return readPixels(bytes, { width, height, depth, offset: headerSize, bottomUp: doubled > 0 });
}

function readPixels(
  bytes: Buffer,
  layout: { width: number; height: number; depth: number; offset: number; bottomUp: boolean },
): RawImage | null {
  const { width, height, depth, offset, bottomUp } = layout;
  const step = depth / 8;
  const stride = Math.ceil((width * depth) / 32) * 4;
  if (offset + stride * height > bytes.length) return null;

  const data = Buffer.alloc(width * height * 4);
  let opaque = false;

  for (let y = 0; y < height; y += 1) {
    const row = offset + (bottomUp ? height - 1 - y : y) * stride;
    for (let x = 0; x < width; x += 1) {
      const from = row + x * step;
      const to = (y * width + x) * 4;
      data[to] = bytes[from + 2] ?? 0;
      data[to + 1] = bytes[from + 1] ?? 0;
      data[to + 2] = bytes[from] ?? 0;
      const alpha = depth === 32 ? bytes[from + 3] ?? 0 : 255;
      if (alpha !== 0) opaque = true;
      data[to + 3] = alpha;
    }
  }

  // Molti BMP a 32 bit lasciano il canale alpha a zero: sono opachi, non
  // invisibili. Se nessun pixel è opaco, il file non voleva la trasparenza.
  if (!opaque && depth === 32) {
    for (let index = 3; index < data.length; index += 4) data[index] = 255;
  }

  return { data, width, height };
}
