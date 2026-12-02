import { createServer, type Server } from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { aiAvailable, localSummary, runAiOp } from "../src/core/ai.js";

/**
 * Un modello locale vero non è installabile in CI: qui il runtime è un server
 * HTTP che risponde come Ollama. Conta il contratto — quali richieste partono,
 * cosa viene scritto, cosa succede quando il runtime non c'è.
 */

let dir: string;
let server: Server | null = null;

async function serve(reply: (url: string) => Record<string, unknown>): Promise<string> {
  server = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(reply(request.url ?? "")));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("porta non assegnata");
  return `http://127.0.0.1:${address.port}`;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "muta-ai-"));
});

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
  try {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Un handle di Windows può restare aperto: non è motivo di fallimento.
  }
});

describe("modelli locali", () => {
  it("riassume un testo e scrive il file accanto all'originale", async () => {
    const url = await serve((request) =>
      request === "/api/tags"
        ? { models: [{ name: "llama3.2:3b" }] }
        : { response: "- primo punto\n- secondo punto" },
    );
    const file = path.join(dir, "verbale.md");
    await fs.writeFile(file, "# Verbale\n\nSi è parlato del bilancio.\n", "utf8");

    const outcome = await runAiOp("summarize", [file], undefined, { url });

    expect(outcome.outputs).toHaveLength(1);
    expect(outcome.outputs[0]).toBe(path.join(dir, "verbale.riassunto.md"));
    const written = await fs.readFile(outcome.outputs[0], "utf8");
    expect(written).toContain("- primo punto");
    expect(written).toContain("llama3.2:3b");
    expect(written).toContain("verbale.md");
  });

  it("un modello scelto che non c'è non viene sostituito di nascosto", async () => {
    const url = await serve(() => ({ models: [{ name: "llama3.2:3b" }] }));
    expect(await aiAvailable({ url, model: "modello-sparito" })).toBe(false);
    const file = path.join(dir, "nota.md");
    await fs.writeFile(file, "Il bilancio chiude in avanzo. Le spese restano stabili nel trimestre.", "utf8");

    const outcome = await runAiOp("summarize", [file], undefined, { url, model: "modello-sparito" });

    // Non usa un altro modello del server: lo dice e passa al motore incluso.
    expect(outcome.engine).toBe("incluso");
    const written = await fs.readFile(outcome.outputs[0], "utf8");
    expect(written).toContain("riassunto modello incluso");
  });

  it("senza Ollama riassume lo stesso con il motore incluso", async () => {
    const file = path.join(dir, "relazione.md");
    await fs.writeFile(
      file,
      [
        "# Relazione trimestrale",
        "",
        "Il bilancio del primo trimestre chiude con un avanzo di cassa.",
        "Le spese per il personale sono rimaste stabili rispetto all'anno scorso.",
        "Il bilancio prevede un avanzo anche nel secondo trimestre.",
        "La segreteria ha spostato la riunione del consiglio a giovedì.",
        "Il bilancio annuale dipende dal bilancio trimestrale.",
      ].join("\n"),
      "utf8",
    );

    const outcome = await runAiOp("summarize", [file], undefined, { url: "http://127.0.0.1:9" });

    expect(outcome.engine).toBe("incluso");
    expect(outcome.outputs).toHaveLength(1);
    const written = await fs.readFile(outcome.outputs[0], "utf8");
    expect(written).toContain("riassunto modello incluso");
    expect(written.toLowerCase()).toContain("bilancio");
  });

  it("il riassunto incluso sceglie le frasi pertinenti e le lascia in ordine", () => {
    const text = [
      "Il bilancio chiude in avanzo di cassa.",
      "La segreteria ha spostato la riunione del consiglio a giovedì.",
      "Il bilancio del trimestre conferma l'avanzo di cassa previsto.",
    ].join(" ");

    const lines = localSummary(text, 2).split("\n");

    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.startsWith("- "))).toBe(true);
    // Le due frasi sul bilancio, nell'ordine in cui compaiono.
    expect(lines[0]).toContain("Il bilancio chiude");
    expect(lines[1]).toContain("Il bilancio del trimestre");
  });

  it("i file senza testo sono saltati, non fatali", async () => {
    const url = await serve((request) =>
      request === "/api/tags" ? { models: [{ name: "llama3.2:3b" }] } : { response: "- punto" },
    );
    const image = path.join(dir, "foto.png");
    await fs.writeFile(image, "non è un png vero", "utf8");

    const outcome = await runAiOp("summarize", [image], undefined, { url });

    expect(outcome.outputs).toHaveLength(0);
    expect(outcome.skipped).toEqual([image]);
    expect(outcome.note).toBe("niente testo da riassumere");
  });

  it("senza runtime la voce non è disponibile", async () => {
    expect(await aiAvailable({ url: "http://127.0.0.1:9" })).toBe(false);
  });
});
