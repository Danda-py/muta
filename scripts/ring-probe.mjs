// Sonda della ruota: per ogni famiglia riporta quanti settori hanno la seconda
// e la terza corona, e il path del settore. Serve a scoprire le corone vuote o
// disegnate male senza guardare lo schermo.
// Uso: node scripts/ring-probe.mjs <porta-devtools> [indice-famiglia]
const port = process.argv[2] ?? "9344";
const only = process.argv[3] ? Number(process.argv[3]) : null;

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

async function evaluate(expression) {
  const reply = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (reply.result?.exceptionDetails) throw new Error(JSON.stringify(reply.result.exceptionDetails));
  return reply.result?.result?.value;
}

const result = await evaluate(`(async () => {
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
      new DragEvent(type, { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, dataTransfer: dt }),
    );
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const families = document.querySelectorAll('.sector[data-level="0"]').length;
  const report = [];
  for (let index = 0; index < families; index += 1) {
    if (${only === null ? "false" : "true"} && index !== ${only ?? -1}) continue;
    const start = point(0, index, families);
    fire("dragover", start);
    await sleep(500);
    const actions = document.querySelectorAll('.sector[data-level="1"]');
    const formats = document.querySelectorAll('.sector[data-level="2"]');
    const path = actions[0]?.getAttribute("d") ?? "";
    report.push({
      index,
      label: document.querySelector('.slot[data-level="0"]')?.textContent ?? "",
      depth: document.body.dataset.depth,
      actions: actions.length,
      formats: formats.length,
      shortPath: path.split(" ").length,
    });
    window.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
    // Torna al fronte prima della famiglia successiva, altrimenti la corona
    // resta aperta e ogni misurazione descriverebbe la prima.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await sleep(160);
  }
  return report;
})()`);

console.log(JSON.stringify(result, null, 2));
socket.close();
