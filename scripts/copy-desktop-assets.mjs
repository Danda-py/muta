import { cp, mkdir } from "node:fs/promises";
import path from "node:path";

/**
 * tsc compila solo i .ts: HTML, CSS e il preload in CommonJS sono copiati
 * accanto al codice compilato, così `main.js` li trova sempre nello stesso
 * posto, in sviluppo e in un pacchetto.
 */
const source = path.resolve("src/desktop");
const target = path.resolve("dist/src/desktop");

await mkdir(path.join(target, "renderer"), { recursive: true });
for (const file of ["preload.cjs"]) {
  await cp(path.join(source, file), path.join(target, file));
}
for (const file of ["ring.html", "ring.css", "settings.html", "settings.css", "glow.html", "glow.css"]) {
  await cp(path.join(source, "renderer", file), path.join(target, "renderer", file));
}
// Icona della barra di sistema: viaggia accanto al codice compilato, così in
// sviluppo e nel pacchetto `main.js` la trova sempre allo stesso modo.
await cp(path.join(source, "assets"), path.join(target, "assets"), { recursive: true });
process.stdout.write(`desktop: asset copiati in ${path.relative(process.cwd(), target)}\n`);
