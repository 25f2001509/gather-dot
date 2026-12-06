// Builds the ICE server list (STUN + TURN relay) for calls. Kept free of the
// Netlify runtime so it can be unit tested.
//
// Browsers can usually connect directly, with STUN helping them find each
// other. When they can't (mobile data, many office, campus and home Wi-Fi
// networks), the call needs a TURN relay. TURN providers issue short-lived
// credentials from a long-term secret, so that secret stays on the server.

const STUN = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
/** Long enough for any meeting; providers allow up to 24-48 hours. */
const TTL_SECONDS = 86_400;

/** Which provider is configured, from environment variables. */
export function relayProvider(env) {
  if (env.CLOUDFLARE_TURN_KEY_ID && env.CLOUDFLARE_TURN_KEY_API_TOKEN) return "cloudflare";
  if (env.METERED_APP_NAME && env.METERED_API_KEY) return "metered";
  return null;
}

const isServer = (s) =>
  s && typeof s === "object" && (typeof s.urls === "string" || (Array.isArray(s.urls) && s.urls.every((u) => typeof u === "string")));

/** Accepts either `[...]` or `{ iceServers: [...] | {...} }` from a provider. */
export function normalizeServers(data) {
  const list = Array.isArray(data) ? data : data?.iceServers;
  const servers = (Array.isArray(list) ? list : list ? [list] : []).filter(isServer);
  if (!servers.length) throw new Error("The relay provider returned no servers.");
  return servers.map(({ urls, username, credential }) => ({
    urls,
    ...(username ? { username } : {}),
    ...(credential ? { credential } : {}),
  }));
}

export const hasRelay = (servers) =>
  servers.some((s) => [].concat(s.urls).some((u) => /^turns?:/.test(u)));

/** Asks the configured provider for short-lived relay credentials. */
export async function iceServers(env, fetchImpl = fetch) {
  const provider = relayProvider(env);
  if (!provider) return { iceServers: STUN, relay: false };
  const response =
    provider === "cloudflare"
      ? await fetchImpl(
          `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.CLOUDFLARE_TURN_KEY_ID)}/credentials/generate-ice-servers`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${env.CLOUDFLARE_TURN_KEY_API_TOKEN}`, "Content-Type": "application/json" },
            body: JSON.stringify({ ttl: TTL_SECONDS }),
            signal: AbortSignal.timeout(8000),
          },
        )
      : await fetchImpl(
          `https://${encodeURIComponent(env.METERED_APP_NAME)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(env.METERED_API_KEY)}`,
          { signal: AbortSignal.timeout(8000) },
        );
  if (!response.ok) throw new Error(`The relay provider returned HTTP ${response.status}.`);
  const servers = normalizeServers(await response.json());
  return { iceServers: hasRelay(servers) ? servers : [...STUN, ...servers], relay: hasRelay(servers) };
}

export const fallbackServers = () => ({ iceServers: STUN, relay: false });
