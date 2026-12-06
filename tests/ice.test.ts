import { describe, expect, it, vi } from "vitest";
import {
  defaultIceServers,
  hasRelayServer,
  hostUnreachableMessage,
  parseIceServers,
} from "../src/lib/ice";
import { iceServers, normalizeServers, relayProvider } from "../netlify/ice-servers.mjs";
import handler from "../netlify/functions/ice.mjs";

const turn = {
  urls: ["turn:turn.example.com:3478?transport=udp", "turns:turn.example.com:443?transport=tcp"],
  username: "u",
  credential: "p",
};

describe("ICE config in the app", () => {
  it("reads an object or a bare array, and rejects unusable data", () => {
    expect(parseIceServers({ iceServers: [turn] })).toEqual([turn]);
    expect(parseIceServers([turn])).toEqual([turn]);
    expect(parseIceServers({ iceServers: [{ urls: [] }, { nope: 1 }, turn] })).toEqual([turn]);
    expect(parseIceServers({ iceServers: [] })).toBeNull();
    expect(parseIceServers({ iceServers: { urls: "stun:x" } })).toBeNull();
    expect(parseIceServers(null)).toBeNull();
    expect(parseIceServers("x")).toBeNull();
  });

  it("knows whether a relay is available", () => {
    expect(hasRelayServer(defaultIceServers)).toBe(false);
    expect(hasRelayServer([...defaultIceServers, turn])).toBe(true);
    expect(hasRelayServer([{ urls: "TURNS:relay.example.com:443" }])).toBe(true);
  });

  it("explains a missing relay when the host can't be reached", () => {
    expect(hostUnreachableMessage(false)).toMatch(/no relay server/);
    expect(hostUnreachableMessage(true)).not.toMatch(/relay/);
  });
});

describe("relay credentials function", () => {
  const json = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it("picks the provider from environment variables", () => {
    expect(relayProvider({})).toBeNull();
    expect(relayProvider({ CLOUDFLARE_TURN_KEY_ID: "id" })).toBeNull();
    expect(relayProvider({ CLOUDFLARE_TURN_KEY_ID: "id", CLOUDFLARE_TURN_KEY_API_TOKEN: "t" })).toBe("cloudflare");
    expect(relayProvider({ METERED_APP_NAME: "a", METERED_API_KEY: "k" })).toBe("metered");
  });

  it("returns STUN only without a provider", async () => {
    const fetchImpl = vi.fn();
    const result = await iceServers({}, fetchImpl);
    expect(result.relay).toBe(false);
    expect(result.iceServers.length).toBeGreaterThan(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("asks Cloudflare for credentials that last a day", async () => {
    const stun = { urls: ["stun:stun.cloudflare.com:3478"] };
    const fetchImpl = json({ iceServers: [stun, turn] }, 201);
    const result = await iceServers(
      { CLOUDFLARE_TURN_KEY_ID: "key/id", CLOUDFLARE_TURN_KEY_API_TOKEN: "secret" },
      fetchImpl,
    );
    expect(result).toEqual({ iceServers: [stun, turn], relay: true });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/key%2Fid/credentials/generate-ice-servers");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret");
    expect(JSON.parse(init.body as string)).toEqual({ ttl: 86400 });
  });

  it("accepts Metered's bare array", async () => {
    const fetchImpl = json([{ urls: "stun:stun.relay.metered.ca:80" }, { ...turn, extra: 1 }]);
    const result = await iceServers({ METERED_APP_NAME: "myapp", METERED_API_KEY: "k&1" }, fetchImpl);
    expect(result.relay).toBe(true);
    expect(result.iceServers[1]).toEqual(turn);
    expect(fetchImpl.mock.calls[0][0]).toBe(
      "https://myapp.metered.live/api/v1/turn/credentials?apiKey=k%261",
    );
  });

  it("refuses an empty or failed provider answer", async () => {
    expect(() => normalizeServers({ iceServers: [] })).toThrow();
    const env = { METERED_APP_NAME: "a", METERED_API_KEY: "k" };
    await expect(iceServers(env, json({ error: "bad key" }, 401))).rejects.toThrow(/401/);
  });

  it("serves the list, falls back to STUN, and refuses other sites", async () => {
    const saved = { ...process.env };
    try {
      delete process.env.CLOUDFLARE_TURN_KEY_ID;
      delete process.env.METERED_APP_NAME;
      const ok = await handler(new Request("https://site.test/.netlify/functions/ice"));
      expect(ok.status).toBe(200);
      expect(ok.headers.get("cache-control")).toBe("no-store");
      expect(await ok.json()).toMatchObject({ relay: false });

      // A provider error must not block calls that can connect directly.
      process.env.METERED_APP_NAME = "a";
      process.env.METERED_API_KEY = "k";
      vi.stubGlobal("fetch", json({}, 500));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const fallback = await handler(new Request("https://site.test/.netlify/functions/ice"));
      expect(await fallback.json()).toMatchObject({ relay: false });

      const cross = await handler(
        new Request("https://site.test/.netlify/functions/ice", { headers: { "sec-fetch-site": "cross-site" } }),
      );
      expect(cross.status).toBe(403);
      const post = await handler(new Request("https://site.test/.netlify/functions/ice", { method: "POST" }));
      expect(post.status).toBe(405);
    } finally {
      process.env = saved;
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});
