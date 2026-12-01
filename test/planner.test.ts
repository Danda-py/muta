import { describe, expect, it } from "vitest";
import { planRoute, routeSummary } from "../src/core/planner.js";
import type { Engine } from "../src/core/types.js";

function engine(partial: Partial<Engine> & Pick<Engine, "id" | "input" | "output">): Engine {
  return {
    label: partial.id,
    cost: 0,
    available: () => true,
    run: async () => ({ bytes: 0, warnings: [] }),
    ...partial,
  };
}

const imageLike = engine({
  id: "image",
  input: ["png", "jpeg", "webp"],
  output: ["png", "jpeg", "webp"],
  costOf: (from, to) => (to === "jpeg" || to === "webp" ? (from === "png" ? 1 : 0.5) : 0),
});

describe("planRoute", () => {
  it("usa un solo passo quando esiste diretto", async () => {
    const route = await planRoute([imageLike], "png", "webp");
    expect(route?.steps).toHaveLength(1);
    expect(route?.steps[0].engine).toBe("image");
  });

  it("preferisce la rotta che perde meno anche se ha un passo in più", async () => {
    const engines = [
      engine({ id: "lossy", input: ["png"], output: ["webp"], cost: 3 }),
      engine({ id: "hop", input: ["png"], output: ["tiff"], cost: 0 }),
      engine({ id: "cheap", input: ["tiff"], output: ["webp"], cost: 0.5 }),
    ];
    const route = await planRoute(engines, "png", "webp");
    expect(route?.steps.map((step) => step.engine)).toEqual(["hop", "cheap"]);
  });

  it("scarta le rotte oltre il numero massimo di passi", async () => {
    const engines = [
      engine({ id: "a", input: ["png"], output: ["tiff"] }),
      engine({ id: "b", input: ["tiff"], output: ["gif"] }),
      engine({ id: "c", input: ["gif"], output: ["webp"] }),
    ];
    expect(await planRoute(engines, "png", "webp", { maxSteps: 2 })).toBeNull();
    expect(await planRoute(engines, "png", "webp", { maxSteps: 3 })).not.toBeNull();
  });

  it("ignora i motori non disponibili", async () => {
    const unavailable = engine({
      id: "ffmpeg",
      input: ["mp3"],
      output: ["wav"],
      requires: "ffmpeg",
      available: () => false,
    });
    expect(await planRoute([unavailable], "mp3", "wav")).toBeNull();
  });

  it("non produce rotte quando il formato non esiste nel grafo", async () => {
    expect(await planRoute([imageLike], "png", "docx")).toBeNull();
  });

  it("riassume la rotta per la UI", async () => {
    const route = await planRoute([imageLike], "png", "webp");
    expect(routeSummary(route!, "png", "webp")).toBe("PNG → WEBP (1 passo)");
  });
});
