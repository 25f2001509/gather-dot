import { afterEach, describe, expect, it, vi } from "vitest";

// The built-in client ID is read when the module loads, so each case stubs the
// build-time variable first and then imports a fresh copy of the module.
async function loadStorage(clientId: string) {
  vi.stubEnv("VITE_GOOGLE_CLIENT_ID", clientId);
  vi.resetModules();
  return import("../src/lib/storage");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("built-in Google client ID", () => {
  it("wins over an empty or older saved client ID", async () => {
    const storage = await loadStorage(" owner.apps.googleusercontent.com ");
    expect(storage.builtInClientId).toBe("owner.apps.googleusercontent.com");
    expect(storage.migrateSettings({ clientId: "" }).clientId).toBe(
      "owner.apps.googleusercontent.com",
    );
    expect(
      storage.migrateSettings({ clientId: "old.apps.googleusercontent.com" })
        .clientId,
    ).toBe("owner.apps.googleusercontent.com");
    expect(storage.migrateSettings({}).clientId).toBe(
      "owner.apps.googleusercontent.com",
    );
  });

  it("keeps the user's saved client ID when none is built in", async () => {
    const storage = await loadStorage("");
    expect(storage.builtInClientId).toBe("");
    expect(
      storage.migrateSettings({ clientId: "mine.apps.googleusercontent.com" })
        .clientId,
    ).toBe("mine.apps.googleusercontent.com");
    expect(storage.migrateSettings({}).clientId).toBe("");
  });
});

describe("glass effects setting", () => {
  it("is on by default and keeps a saved choice", async () => {
    const storage = await loadStorage("");
    expect(storage.migrateSettings({}).glass).toBe(true);
    expect(storage.migrateSettings({ glass: false }).glass).toBe(false);
    expect(storage.migrateSettings({ glass: true }).glass).toBe(true);
  });
});
