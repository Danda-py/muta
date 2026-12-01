/**
 * Geometria della ruota. Funzioni pure, senza DOM: dicono dove cadono i
 * settori e quale settore sta sotto un punto. Le usa il renderer per
 * disegnare, e i test per verificare che il rilascio scelga davvero quello
 * che l'occhio vede.
 */

export interface WheelPoint {
  x: number;
  y: number;
}

export interface WheelLayout {
  /** Raggio esterno, in pixel. */
  outer: number;
  /** Raggio del buco centrale: dentro non si sceglie nulla. */
  inner: number;
  /** Centro della ruota, in coordinate della finestra. */
  center: WheelPoint;
}

export interface SectorBounds {
  /** Inizio del settore, in gradi: 0 = ore 12, si cresce in senso orario. */
  start: number;
  end: number;
  mid: number;
}

export function distanceFrom(point: WheelPoint, center: WheelPoint): number {
  return Math.hypot(point.x - center.x, point.y - center.y);
}

/** Angolo in gradi dal centro: 0 alle ore 12, positivo in senso orario. */
export function angleFromTop(point: WheelPoint, center: WheelPoint): number {
  const degrees = (Math.atan2(point.x - center.x, center.y - point.y) * 180) / Math.PI;
  return (degrees + 360) % 360;
}

export function sectorBounds(index: number, count: number): SectorBounds {
  const step = 360 / count;
  const start = index * step;
  return { start, end: start + step, mid: start + step / 2 };
}

/**
 * Il settore sotto il punto, o `null` se il punto è nel buco, fuori
 * dall'anello o non ci sono settori.
 */
export function sectorAt(point: WheelPoint, layout: WheelLayout, count: number): number | null {
  if (count <= 0) return null;
  const radius = distanceFrom(point, layout.center);
  if (radius < layout.inner || radius > layout.outer) return null;
  const index = Math.floor(angleFromTop(point, layout.center) / (360 / count));
  return index >= 0 && index < count ? index : null;
}

/**
 * Dove sta l'etichetta di un settore: sul punto medio del raggio, rispetto
 * al centro (il renderer ci somma la posizione della ruota).
 */
export function labelPoint(index: number, count: number, radius: number): WheelPoint {
  const angle = (sectorBounds(index, count).mid * Math.PI) / 180;
  return { x: radius * Math.sin(angle), y: -radius * Math.cos(angle) };
}

/** Path SVG di un settore d'anello, con coordinate relative al centro. */
export function sectorPath(index: number, count: number, layout: WheelLayout): string {
  const n = (value: number) => value.toFixed(2);

  // Un settore solo occupa tutto l'anello. Un arco che parte e finisce nello
  // stesso punto non disegna niente — e la corona sembrava vuota — quindi lo
  // si costruisce con due semicirchi: uno esterno in senso orario e uno
  // interno in senso antiorario, che lasciano il buco al centro.
  if (count === 1) {
    return [
      `M 0 ${n(-layout.outer)}`,
      `A ${n(layout.outer)} ${n(layout.outer)} 0 1 1 0 ${n(layout.outer)}`,
      `A ${n(layout.outer)} ${n(layout.outer)} 0 1 1 0 ${n(-layout.outer)}`,
      `M 0 ${n(-layout.inner)}`,
      `A ${n(layout.inner)} ${n(layout.inner)} 0 1 0 0 ${n(layout.inner)}`,
      `A ${n(layout.inner)} ${n(layout.inner)} 0 1 0 0 ${n(-layout.inner)}`,
      "Z",
    ].join(" ");
  }

  const { start, end } = sectorBounds(index, count);
  const large = end - start > 180 ? 1 : 0;
  const at = (radius: number, degrees: number): WheelPoint => {
    const angle = (degrees * Math.PI) / 180;
    return { x: radius * Math.sin(angle), y: -radius * Math.cos(angle) };
  };
  const outerStart = at(layout.outer, start);
  const outerEnd = at(layout.outer, end);
  const innerEnd = at(layout.inner, end);
  const innerStart = at(layout.inner, start);
  return [
    `M ${n(outerStart.x)} ${n(outerStart.y)}`,
    `A ${layout.outer} ${layout.outer} 0 ${large} 1 ${n(outerEnd.x)} ${n(outerEnd.y)}`,
    `L ${n(innerEnd.x)} ${n(innerEnd.y)}`,
    `A ${layout.inner} ${layout.inner} 0 ${large} 0 ${n(innerStart.x)} ${n(innerStart.y)}`,
    "Z",
  ].join(" ");
}

/** Un anello: la fascia tra due raggi. Le corone concentriche sono bande. */
export interface WheelBand {
  inner: number;
  outer: number;
}

/** Path SVG di un settore dentro una banda, con coordinate relative al centro. */
export function bandPath(index: number, count: number, band: WheelBand): string {
  return sectorPath(index, count, {
    inner: band.inner,
    outer: band.outer,
    center: { x: 0, y: 0 },
  });
}

/** Il settore di una banda sotto il punto, o `null` se il punto è fuori. */
export function bandAt(
  point: WheelPoint,
  center: WheelPoint,
  band: WheelBand,
  count: number,
): number | null {
  return sectorAt(point, { inner: band.inner, outer: band.outer, center }, count);
}

/**
 * Tiene la ruota intera dentro la finestra: se il file viene rilasciato su un
 * bordo, la ruota si sposta di quel tanto. Se la finestra è più piccola della
 * ruota, vince il margine.
 */
export function fitCenter(
  point: WheelPoint,
  radius: number,
  width: number,
  height: number,
): WheelPoint {
  const margin = radius + 4;
  const clamp = (value: number, size: number) =>
    Math.min(Math.max(value, margin), Math.max(margin, size - margin));
  return { x: clamp(point.x, width), y: clamp(point.y, height) };
}
