import zlib from "node:zlib";

/**
 * Lettore ZIP minimale, senza dipendenze. Serve a XLSX e ODS, che sono archivi
 * ZIP con dentro XML: una libreria intera per leggere due file sarebbe peso
 * inutile, e `unzip` di sistema non c'è su tutte le piattaforme.
 *
 * Legge l'indice centrale (l'unico modo affidabile: il local header può avere
 * dimensioni non dichiarate) e supporta i due metodi che i formati usano:
 * `0` (stored) e `8` (deflate). ZIP64 non è supportato: i fogli di calcolo
 * normali non lo richiedono, e meglio un errore chiaro che un file letto male.
 */

const SIGNATURE_LOCAL = 0x04034b50;
const SIGNATURE_CENTRAL = 0x02014b50;
const SIGNATURE_END = 0x06054b50;

export function readZip(buffer: Buffer): Map<string, Buffer> {
  const end = findEnd(buffer);
  if (end < 0) throw new Error("archivio ZIP non valido: indice finale non trovato");

  const total = buffer.readUInt16LE(end + 10);
  if (total === 0xffff) throw new Error("archivio ZIP64 non supportato");
  let offset = buffer.readUInt32LE(end + 16);
  if (offset === 0xffffffff) throw new Error("archivio ZIP64 non supportato");

  const entries = new Map<string, Buffer>();

  for (let index = 0; index < total; index += 1) {
    if (buffer.readUInt32LE(offset) !== SIGNATURE_CENTRAL) {
      throw new Error("archivio ZIP non valido: voce dell'indice centrale corrotta");
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    offset += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith("/")) continue;

    if (buffer.readUInt32LE(localOffset) !== SIGNATURE_LOCAL) {
      throw new Error(`archivio ZIP non valido: intestazione di ${name} corrotta`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(start, start + compressedSize);

    if (method === 0) entries.set(name, Buffer.from(raw));
    else if (method === 8) entries.set(name, zlib.inflateRawSync(raw));
    else throw new Error(`archivio ZIP: compressione ${method} non gestita (${name})`);
  }

  return entries;
}

function findEnd(buffer: Buffer): number {
  const stop = Math.max(0, buffer.length - 22 - 0xffff);
  for (let index = buffer.length - 22; index >= stop; index -= 1) {
    if (buffer.readUInt32LE(index) === SIGNATURE_END) return index;
  }
  return -1;
}
