import { describe, expect, it } from "vitest";
import { shouldCheckForUpdates } from "../src/core/updates.js";

describe("aggiornamenti", () => {
  it("si cercano solo da un'app installata", () => {
    expect(shouldCheckForUpdates({ packaged: false, enabled: true })).toBe(false);
    expect(shouldCheckForUpdates({ packaged: true, enabled: true })).toBe(true);
  });

  it("e solo se l'utente non li ha spenti", () => {
    expect(shouldCheckForUpdates({ packaged: true, enabled: false })).toBe(false);
    expect(shouldCheckForUpdates({ packaged: false, enabled: false })).toBe(false);
  });
});
