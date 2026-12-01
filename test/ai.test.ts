import { createServer, type Server } from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { aiAvailable, runAiOp } from "../src/core/ai.js";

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
    await expect(runAiOp("summarize", [path.join(dir, "x.md")], undefined, { url, model: "modello-sparito" }))
      .rejects.toThrow(/nessun modello locale/);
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
