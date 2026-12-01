// Controllo funzionale della ruota: simula un trascinamento dentro la pagina e
// legge gli attributi che il renderer aggiorna, senza guardare lo schermo.
// Uso: node scripts/hover-check.mjs <porta-devtools>
const port = process.argv[2] ?? "9344";
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((target) => target.type === "page");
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

async function evaluate(expression) {
  const reply = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (reply.result?.exceptionDetails) throw new Error(JSON.stringify(reply.result.exceptionDetails));
  return reply.result?.result?.value;
}

const script = `(async () => {
  const dt = new DataTransfer();
  dt.items.add(new File(["x"], "foto.png", { type: "image/png" }));
  const stage = document.getElementById("stage").getBoundingClientRect();
  const cx = stage.left + 190;
  const cy = stage.top + 190;
  const radii = [86, 120, 158];
  const point = (level, index, count) => {
    const angle = ((index + 0.5) * (360 / count) * Math.PI) / 180;
    return { x: cx + Math.sin(angle) * radii[level], y: cy - Math.cos(angle) * radii[level] };
  };
  const fire = (type, p) =>
    window.dispatchEvent(
      new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: p.x,
        clientY: p.y,
        dataTransfer: dt,
      }),
    );
  const depth = () => document.body.dataset.depth;

  const families = document.querySelectorAll('.sector[data-level="0"]').length;
  const start = point(0, 4, families);
  fire("dragenter", start);
  fire("dragover", start);
  const before = depth();
  await new Promise((r) => setTimeout(r, 900));
  const afterFamily = depth();
  const actions = document.querySelectorAll('.sector[data-level="1"]').length;
  let afterAction = afterFamily;
  let formats = 0;
  if (actions > 0) {
    const next = point(1, 0, actions);
    fire("dragover", next);
    await new Promise((r) => setTimeout(r, 900));
    afterAction = depth();
    formats = document.querySelectorAll('.sector[data-level="2"]').length;
  }
  return { families, before, afterFamily, actions, afterAction, formats, state: document.body.dataset.state };
})()`;

const result = await evaluate(script);
console.log(JSON.stringify(result, null, 2));
socket.close();
