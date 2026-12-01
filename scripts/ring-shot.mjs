// Cattura la ruota con una famiglia aperta e la appiattisce su un fondo
// neutro, tanto per guardarla.
// Uso: node scripts/ring-shot.mjs <porta> <indice-famiglia> <file.png> [livello-azione]
import fs from "node:fs/promises";
import sharp from "sharp";

const port = process.argv[2] ?? "9422";
const family = Number(process.argv[3] ?? 3);
const output = process.argv[4] ?? "/tmp/ring.png";
const action = process.argv[5] ? Number(process.argv[5]) : null;

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((target) => target.type === "page" && target.url.includes("ring.html"));
if (!page) throw new Error("nessuna pagina della ruota");

const socket = new WebSocket(page.webSocketDebuggerUrl);
const waiting = new Map();
let next = 0;
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && waiting.has(message.id)) {
    waiting.get(message.id)(message);
    waiting.delete(message.id);
  }
});
await new Promise((resolve) => socket.addEventListener("open", resolve));

function send(method, params) {
  const id = ++next;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
}

await send("Runtime.evaluate", {
  expression: `(async () => {
    const dt = new DataTransfer();
    dt.items.add(new File(["x"], "dato.csv", { type: "text/csv" }));
    const stage = document.getElementById("stage").getBoundingClientRect();
    const cx = stage.left + 190, cy = stage.top + 190;
    const radii = [86, 120, 158];
    const point = (level, index, count) => {
      const angle = ((index + 0.5) * (360 / count) * Math.PI) / 180;
      return { x: cx + Math.sin(angle) * radii[level], y: cy - Math.cos(angle) * radii[level] };
    };
    const fire = (type, p) => window.dispatchEvent(new DragEvent(type, {
      bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, dataTransfer: dt,
    }));
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const families = document.querySelectorAll('.sector[data-level="0"]').length;
    fire("dragenter", point(0, ${family}, families));
    fire("dragover", point(0, ${family}, families));
    await sleep(1100);
    ${action === null ? "" : `
    const actions = document.querySelectorAll('.sector[data-level="1"]').length;
    fire("dragover", point(1, ${action}, actions));
    await sleep(1100);
    `}
    return document.body.dataset.depth;
  })()`,
  awaitPromise: true,
  returnByValue: true,
});

const shot = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
const png = Buffer.from(shot.result.data, "base64");
await sharp(png)
  .flatten({ background: { r: 34, g: 34, b: 38 } })
  .png()
  .toFile(output);
await fs.access(output);
console.log(`scritto ${output}`);
socket.close();
